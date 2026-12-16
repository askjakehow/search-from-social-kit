import type { DB } from "../db/index.js";
import { tx } from "../db/index.js";
import { addMs, now, nowIso, json } from "../util/index.js";

export type JobStatus = "queued" | "running" | "succeeded" | "failed" | "dead" | "deferred";
export interface Job { id: number; client_id: string; type: string; payload: any; idempotency_key: string; status: JobStatus; attempts: number; max_attempts: number; schedule_run_id: string | null }

/** Thrown by a handler to park a job without burning an attempt (e.g. budget exhausted). */
export class DeferJob extends Error { constructor(msg: string, public untilMs = 6 * 3_600_000) { super(msg); } }
/** Thrown for errors that will never succeed on retry. */
export class PermanentError extends Error {}

/**
 * Durable SQLite job queue. Idempotency keys are UNIQUE, so enqueueing the same
 * work twice (same content hash, same opportunity) is a no-op: a video is never
 * processed twice, even across crashed runs.
 */
export class JobQueue {
  constructor(private db: DB, private opts: { leaseMs?: number; backoffBaseMs?: number } = {}) {}

  enqueue(clientId: string, type: string, payload: unknown, idempotencyKey: string, o: { maxAttempts?: number; runAfter?: Date; scheduleRunId?: string } = {}): { id: number; created: boolean } {
    const ts = nowIso();
    const r = this.db.prepare(`INSERT OR IGNORE INTO jobs (client_id, type, payload_json, idempotency_key, max_attempts, run_after, schedule_run_id, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(clientId, type, JSON.stringify(payload), idempotencyKey, o.maxAttempts ?? 3, (o.runAfter ?? now()).toISOString(), o.scheduleRunId ?? null, ts, ts);
    if (r.changes) return { id: Number(r.lastInsertRowid), created: true };
    const ex = this.db.prepare("SELECT id FROM jobs WHERE idempotency_key = ?").get(idempotencyKey) as { id: number };
    return { id: ex.id, created: false };
  }

  /** Atomically lease the next ready job. Expired leases (crashed workers) are reclaimed. */
  claim(clientId: string, types?: string[]): Job | null {
    return tx(this.db, () => {
      const t = nowIso();
      this.db.prepare("UPDATE jobs SET status='queued', updated_at=? WHERE status='running' AND locked_until < ?").run(t, t);
      const typeFilter = types?.length ? `AND type IN (${types.map(() => "?").join(",")})` : "";
      const row = this.db.prepare(`SELECT * FROM jobs WHERE client_id=? AND status IN ('queued','deferred') AND run_after <= ? ${typeFilter} ORDER BY run_after, id LIMIT 1`)
        .get(clientId, t, ...(types ?? [])) as any;
      if (!row) return null;
      const lease = addMs(now(), this.opts.leaseMs ?? 10 * 60_000).toISOString();
      this.db.prepare("UPDATE jobs SET status='running', attempts=attempts+1, locked_until=?, updated_at=? WHERE id=?").run(lease, t, row.id);
      return { ...row, payload: json(row.payload_json, {}), status: "running", attempts: row.attempts + 1 } as Job;
    });
  }

  complete(id: number, result?: unknown) {
    this.db.prepare("UPDATE jobs SET status='succeeded', locked_until=NULL, result_json=?, last_error=NULL, updated_at=? WHERE id=?").run(JSON.stringify(result ?? null), nowIso(), id);
  }

  /** Bounded retries with exponential backoff; dead-letters after max_attempts. */
  fail(job: Job, err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (err instanceof DeferJob) {
      this.db.prepare("UPDATE jobs SET status='deferred', attempts=attempts-1, locked_until=NULL, last_error=?, run_after=?, updated_at=? WHERE id=?")
        .run(msg, addMs(now(), err.untilMs).toISOString(), nowIso(), job.id);
      return "deferred" as const;
    }
    const permanent = err instanceof PermanentError;
    if (permanent || job.attempts >= job.max_attempts) {
      this.db.prepare("UPDATE jobs SET status='dead', locked_until=NULL, last_error=?, updated_at=? WHERE id=?").run(msg, nowIso(), job.id);
      return "dead" as const;
    }
    const delay = (this.opts.backoffBaseMs ?? 30_000) * 2 ** (job.attempts - 1);
    this.db.prepare("UPDATE jobs SET status='queued', locked_until=NULL, last_error=?, run_after=?, updated_at=? WHERE id=?")
      .run(msg, addMs(now(), delay).toISOString(), nowIso(), job.id);
    return "retry" as const;
  }

  counts(clientId: string): Record<string, number> {
    const rows = this.db.prepare("SELECT status, COUNT(*) n FROM jobs WHERE client_id=? GROUP BY status").all(clientId) as { status: string; n: number }[];
    return Object.fromEntries(rows.map((r) => [r.status, r.n]));
  }
}

export type Handler = (job: Job) => Promise<unknown>;

/** Drain ready jobs. Returns when nothing is ready (deferred/backoff jobs wait for the next run). */
export async function runWorker(q: JobQueue, clientId: string, handlers: Record<string, Handler>, o: { maxJobs?: number; onEvent?: (e: string, job: Job, info?: unknown) => void } = {}) {
  let processed = 0;
  const outcomes: Record<string, number> = {};
  while (processed < (o.maxJobs ?? 10_000)) {
    const job = q.claim(clientId, Object.keys(handlers));
    if (!job) break;
    processed++;
    try {
      const res = await handlers[job.type](job);
      q.complete(job.id, res);
      outcomes.succeeded = (outcomes.succeeded ?? 0) + 1;
      o.onEvent?.("succeeded", job, res);
    } catch (e) {
      const out = q.fail(job, e);
      outcomes[out] = (outcomes[out] ?? 0) + 1;
      o.onEvent?.(out, job, e instanceof Error ? e.message : e);
    }
  }
  return { processed, outcomes };
}
