import type { DB } from "../db/index.js";
import type { Client } from "../config/index.js";
import { json, nowIso } from "../util/index.js";

/**
 * What happened to the site PRs the engine opened: merged ones become
 * published (so Search Console tracking and the client's page list count
 * them), closed-unmerged ones are recorded as withdrawn.
 */
export async function syncPullRequests(db: DB, client: Client, token: string, f: typeof fetch = fetch): Promise<{ merged: number; closed: number; open: number }> {
  const repo = client.config.repo;
  const out = { merged: 0, closed: 0, open: 0 };
  if (!repo) return out;
  for (const p of latestPublications(db, client.config.id).filter((x) => x.status === "draft_pr")) {
    const detail = json<any>(p.detail_json, {});
    if (!detail.pr) continue;
    const res = await f(`https://api.github.com/repos/${repo}/pulls/${detail.pr}`, { headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" } });
    if (!res.ok) throw new Error(`GitHub pull ${detail.pr} ${res.status}: request failed`);
    const pr = (await res.json()) as { state: string; merged_at: string | null; closed_at: string | null };
    if (pr.merged_at) {
      db.prepare("INSERT INTO publications (article_id, adapter, status, url, ref, detail_json, created_at) VALUES (?,?,?,?,?,?,?)")
        .run(p.article_id, p.adapter, "published", p.url, p.ref, JSON.stringify({ ...detail, mergedAt: pr.merged_at }), pr.merged_at);
      db.prepare("UPDATE articles SET status='published', updated_at=? WHERE id=?").run(nowIso(), p.article_id);
      out.merged++;
    } else if (pr.state === "closed") {
      db.prepare("INSERT INTO publications (article_id, adapter, status, url, ref, detail_json, created_at) VALUES (?,?,?,?,?,?,?)")
        .run(p.article_id, p.adapter, "rolled_back", p.url, p.ref, JSON.stringify({ ...detail, closedAt: pr.closed_at, note: "PR closed without merging" }), pr.closed_at ?? nowIso());
      db.prepare("UPDATE articles SET status='rejected', updated_at=? WHERE id=?").run(nowIso(), p.article_id);
      out.closed++;
    } else out.open++;
  }
  return out;
}

/** The PR number in a clip placement's ref (the PR's web address). */
export const clipPr = (ref: unknown) => { const m = /\/pull\/(\d+)$/.exec(String(ref ?? "")); return m ? Number(m[1]) : null; };

function latestPublications(db: DB, clientId: string) {
  return db.prepare(`SELECT p.* FROM publications p JOIN articles a ON a.id = p.article_id
    WHERE a.client_id = ? AND p.id = (SELECT MAX(id) FROM publications WHERE article_id = p.article_id)`).all(clientId) as {
    id: number; article_id: string; adapter: string; status: string; url: string | null; ref: string | null; detail_json: string; created_at: string;
  }[];
}

