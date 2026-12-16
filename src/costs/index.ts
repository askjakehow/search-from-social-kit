import type { DB } from "../db/index.js";
import { now, nowIso, round } from "../util/index.js";

/** USD per 1M tokens. Keep in sync with provider pricing; overridable per deployment via PRICE_TABLE_JSON. */
export const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
  "mock": { input: 0, output: 0, cacheRead: 0 },
  "whisper-1": { input: 0, output: 0, cacheRead: 0 },
};
const PER_MINUTE: Record<string, number> = { "whisper-1": 0.006 };
if (process.env.PRICE_TABLE_JSON) Object.assign(PRICES, JSON.parse(process.env.PRICE_TABLE_JSON));

export interface Usage { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number }

export function tokenCost(model: string, u: Usage): number {
  const p = PRICES[model];
  if (!p) throw new Error(`no price for model ${model}; add it to PRICES or PRICE_TABLE_JSON`);
  return round((u.inputTokens * p.input + (u.cacheWriteTokens ?? 0) * p.input * 1.25 + u.outputTokens * p.output + (u.cacheReadTokens ?? 0) * p.cacheRead) / 1e6, 6);
}
export const minuteCost = (model: string, minutes: number) => round((PER_MINUTE[model] ?? 0) * minutes, 6);

export class BudgetExceeded extends Error {}

export class CostLedger {
  constructor(private db: DB, private clientId: string, private budget: { monthlyUsd: number; perArticleUsd: number; hardStop: boolean }) {}

  monthStart(d = now()) { return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString(); }

  /** Live spend only: replayed/mock calls are recorded for reporting but don't consume budget. */
  monthToDate(): number {
    const r = this.db.prepare("SELECT COALESCE(SUM(cost_usd),0) s FROM cost_ledger WHERE client_id=? AND created_at >= ? AND mode='live'").get(this.clientId, this.monthStart()) as { s: number };
    return round(r.s, 6);
  }
  subjectTotal(subjectId: string): number {
    const r = this.db.prepare("SELECT COALESCE(SUM(cost_usd),0) s FROM cost_ledger WHERE client_id=? AND subject_id=? AND mode='live'").get(this.clientId, subjectId) as { s: number };
    return round(r.s, 6);
  }

  /** Called BEFORE every paid call with a worst-case estimate. Never allows unlimited autonomous spend. */
  assertCanSpend(estimateUsd: number, subjectId?: string) {
    const mtd = this.monthToDate();
    if (this.budget.hardStop && mtd + estimateUsd > this.budget.monthlyUsd)
      throw new BudgetExceeded(`monthly budget $${this.budget.monthlyUsd} would be exceeded (spent $${mtd.toFixed(4)}, next call up to $${estimateUsd.toFixed(4)})`);
    if (subjectId && this.subjectTotal(subjectId) + estimateUsd > this.budget.perArticleUsd)
      throw new BudgetExceeded(`per-article cap $${this.budget.perArticleUsd} would be exceeded for ${subjectId}`);
  }

  record(e: { task: string; provider: string; model: string; subjectId?: string | null; usage?: Usage; units?: number; costUsd: number; mode: "live" | "replay" | "mock" }) {
    this.db.prepare(`INSERT INTO cost_ledger (client_id, task, provider, model, subject_id, input_tokens, output_tokens, cache_read_tokens, units, cost_usd, mode, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(this.clientId, e.task, e.provider, e.model, e.subjectId ?? null, e.usage?.inputTokens ?? 0, e.usage?.outputTokens ?? 0, e.usage?.cacheReadTokens ?? 0, e.units ?? 0, e.costUsd, e.mode, nowIso());
  }

  summary() {
    const rows = this.db.prepare(`SELECT task, mode, COUNT(*) calls, SUM(input_tokens) inp, SUM(output_tokens) outp, SUM(cost_usd) cost FROM cost_ledger WHERE client_id=? AND created_at >= ? GROUP BY task, mode`).all(this.clientId, this.monthStart()) as any[];
    return { monthToDateLiveUsd: this.monthToDate(), monthlyLimitUsd: this.budget.monthlyUsd, byTask: rows.map((r) => ({ ...r, cost: round(r.cost, 6) })) };
  }
}
