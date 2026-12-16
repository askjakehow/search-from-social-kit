import type { DB } from "../db/index.js";
import type { Client } from "../config/index.js";
/** Pending article proposals, including local drafts. No hosted approvals service. */
export function buildProposals(db: DB, client: Client) {
  return db.prepare(`SELECT a.id, a.slug, a.title, a.status, a.risk, p.status AS publication_status, p.ref
    FROM articles a LEFT JOIN publications p ON p.id=(SELECT MAX(id) FROM publications WHERE article_id=a.id)
    WHERE a.client_id=? AND a.status IN ('pending_approval','qa_failed') ORDER BY a.created_at`).all(client.config.id);
}
