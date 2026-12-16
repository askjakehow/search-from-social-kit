import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DeferJob, JobQueue, PermanentError, runWorker } from "../src/queue/index.js";
import { setClock } from "../src/util/index.js";
import type { DB } from "../src/db/index.js";
import { NOW, freshDb, pinClock } from "./helpers.js";

const at = (ms: number) => setClock(() => new Date(NOW.getTime() + ms));
const jobRow = (db: DB, id: number) => db.prepare("SELECT * FROM jobs WHERE id=?").get(id) as any;

describe("JobQueue", () => {
  let db: DB; let q: JobQueue;
  beforeEach(() => { pinClock(); db = freshDb().db; q = new JobQueue(db, { backoffBaseMs: 1000, leaseMs: 60_000 }); });

  afterEach(() => db.close());

  it("is idempotent: the same key enqueued twice is one job", () => {
    const a = q.enqueue("example", "process_content", { contentId: "c1" }, "process:abc");
    const b = q.enqueue("example", "process_content", { contentId: "DIFFERENT" }, "process:abc");
    expect(a.created).toBe(true);
    expect(b).toEqual({ id: a.id, created: false });
    expect((db.prepare("SELECT COUNT(*) n FROM jobs").get() as any).n).toBe(1);
    expect(q.claim("example")!.payload).toEqual({ contentId: "c1" });
  });

  it("idempotency survives completion: a finished job is not re-run", async () => {
    q.enqueue("example", "t", {}, "k1");
    let runs = 0;
    await runWorker(q, "example", { t: async () => { runs++; } });
    q.enqueue("example", "t", {}, "k1");
    await runWorker(q, "example", { t: async () => { runs++; } });
    expect(runs).toBe(1);
  });

  it("claims respect client, type filter and run_after", () => {
    q.enqueue("other", "t", {}, "o1");
    q.enqueue("example", "later", {}, "l1", { runAfter: new Date(NOW.getTime() + 5000) });
    q.enqueue("example", "t2", {}, "t2");
    expect(q.claim("example", ["t"])).toBeNull();
    expect(q.claim("example")!.type).toBe("t2");
    expect(q.claim("example")).toBeNull();
    at(5000);
    expect(q.claim("example")!.type).toBe("later");
  });

  it("retries with exponential backoff, then dead-letters after max_attempts", () => {
    const { id } = q.enqueue("example", "t", {}, "k", { maxAttempts: 3 });
    let job = q.claim("example")!;
    expect(job.attempts).toBe(1);
    expect(q.fail(job, new Error("boom 1"))).toBe("retry");
    expect(jobRow(db, id).run_after).toBe(new Date(NOW.getTime() + 1000).toISOString());
    expect(q.claim("example")).toBeNull(); // backing off

    at(1000);
    job = q.claim("example")!;
    expect(job.attempts).toBe(2);
    expect(q.fail(job, new Error("boom 2"))).toBe("retry");
    expect(jobRow(db, id).run_after).toBe(new Date(NOW.getTime() + 1000 + 2000).toISOString());

    at(3000);
    job = q.claim("example")!;
    expect(job.attempts).toBe(3);
    expect(q.fail(job, new Error("boom 3"))).toBe("dead");
    expect(jobRow(db, id)).toMatchObject({ status: "dead", last_error: "boom 3", attempts: 3 });
    at(1e9);
    expect(q.claim("example")).toBeNull();
  });

  it("PermanentError goes straight to dead on the first attempt", () => {
    const { id } = q.enqueue("example", "t", {}, "k", { maxAttempts: 5 });
    expect(q.fail(q.claim("example")!, new PermanentError("never works"))).toBe("dead");
    expect(jobRow(db, id)).toMatchObject({ status: "dead", attempts: 1, last_error: "never works" });
  });

  it("DeferJob parks the job without burning an attempt", () => {
    const { id } = q.enqueue("example", "t", {}, "k", { maxAttempts: 1 });
    expect(q.fail(q.claim("example")!, new DeferJob("budget exhausted", 3_600_000))).toBe("deferred");
    expect(jobRow(db, id)).toMatchObject({ status: "deferred", attempts: 0, run_after: new Date(NOW.getTime() + 3_600_000).toISOString() });
    at(3_599_999);
    expect(q.claim("example")).toBeNull();
    at(3_600_000);
    const job = q.claim("example")!;
    expect(job.attempts).toBe(1); // still has its single attempt
    q.complete(job.id, { ok: true });
    expect(jobRow(db, id)).toMatchObject({ status: "succeeded", result_json: '{"ok":true}' });
  });

  it("DeferJob defaults to a 6 hour wait", () => {
    expect(new DeferJob("x").untilMs).toBe(6 * 3_600_000);
  });

  it("reclaims a stale lease from a crashed worker", () => {
    const { id } = q.enqueue("example", "t", {}, "k");
    const first = q.claim("example")!;
    expect(first.attempts).toBe(1);
    at(30_000);
    expect(q.claim("example")).toBeNull(); // lease still held
    at(60_001);
    const again = q.claim("example")!;
    expect(again.id).toBe(id);
    expect(again.attempts).toBe(2);
  });

  it("runWorker drains ready jobs and reports outcomes", async () => {
    q.enqueue("example", "ok", {}, "a");
    q.enqueue("example", "bad", {}, "b", { maxAttempts: 1 });
    q.enqueue("example", "perm", {}, "c");
    q.enqueue("example", "defer", {}, "d");
    q.enqueue("example", "retry", {}, "e");
    const events: string[] = [];
    const res = await runWorker(q, "example", {
      ok: async () => 1,
      bad: async () => { throw new Error("x"); },
      perm: async () => { throw new PermanentError("x"); },
      defer: async () => { throw new DeferJob("x"); },
      retry: async () => { throw new Error("transient"); },
    }, { onEvent: (e, j) => events.push(`${j.type}:${e}`) });
    expect(res.processed).toBe(5);
    expect(res.outcomes).toEqual({ succeeded: 1, dead: 2, deferred: 1, retry: 1 });
    expect(events).toContain("retry:retry");
    expect(q.counts("example")).toEqual({ succeeded: 1, dead: 2, deferred: 1, queued: 1 });
  });
});
