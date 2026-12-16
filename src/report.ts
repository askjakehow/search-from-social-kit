import type { DB } from "./db/index.js";
/** A portable report of local drafts, draft PRs, QA holds and live spend. */
export function runReport(db: DB, clientId: string, since: string): string {
  const drafts = db.prepare("SELECT title, status, risk FROM articles WHERE client_id=? AND updated_at>=?").all(clientId, since);
  const publications = db.prepare("SELECT p.status, p.ref FROM publications p JOIN articles a ON a.id=p.article_id WHERE a.client_id=? AND p.created_at>=?").all(clientId, since);
  const spend = db.prepare("SELECT COALESCE(SUM(cost_usd),0) usd FROM cost_ledger WHERE client_id=? AND mode='live' AND created_at>=?").get(clientId, since) as { usd: number };
  return [`# Search From Social: ${clientId}`, "", `Live API spend: $${spend.usd.toFixed(4)}`, "", ...drafts.map(a => `- ${a.title}: ${a.status} (${a.risk})`), "", ...publications.map(p => `- ${p.status}: ${p.ref}`), "", "Nothing merges automatically.", ""].join("\n");
}
