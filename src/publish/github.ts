import type { Client } from "../config/index.js";
import { env, safePath } from "../config/index.js";
import { commitIdentity, type PublishResult } from "./index.js";
import { OpenPrGate } from "./prCap.js";

/** REST Git objects keep the website working tree untouched. Existing branches are never overwritten. */
export class GitHubPublisher {
  readonly gate: OpenPrGate;
  constructor(private client: Client, private fetcher: typeof fetch = fetch) { this.gate = OpenPrGate.forClient(client, fetcher); }
  async publish(slug: string, title: string, files: Record<string, string | Buffer>): Promise<PublishResult> {
    const cfg = this.client.config, repo = cfg.repo, token = env("SFS_GITHUB_TOKEN") ?? env("GITHUB_TOKEN");
    if (cfg.publisher !== "pull_request") throw new Error("PR publishing must be explicitly enabled");
    if (!repo || !token) throw new Error("Set repo and SFS_GITHUB_TOKEN (or Actions GITHUB_TOKEN) for PR mode");
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new Error("Unsafe branch slug");
    for (const path of Object.keys(files)) safePath.parse(path);
    const branch = `sfs/${slug}`;
    const req = async <T>(path: string, body?: unknown): Promise<T> => {
      const res = await this.fetcher(`https://api.github.com/repos/${repo}/${path}`, {
        method: body === undefined ? "GET" : "POST", headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "content-type": "application/json" },
        signal: AbortSignal.timeout(30_000), ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!res.ok) throw new Error(`GitHub ${body === undefined ? "GET" : "POST"} ${path.split("?")[0]} failed (HTTP ${res.status})`);
      return await res.json() as T;
    };
    type Pr = { html_url: string; number: number; state: string };
    const prior = await req<Pr[]>(`pulls?state=all&head=${encodeURIComponent(repo.split("/")[0] + ":" + branch)}&per_page=100`);
    if (prior[0]?.state === "closed") throw new Error(`A previous PR for ${branch} is closed; inspect it before proposing this source again`);
    const result = (pr: Pr): PublishResult => ({ status: "draft_pr", url: null, ref: pr.html_url, detail: { branch, pr: pr.number, draft: cfg.draft } });
    if (prior[0]) return result(prior[0]);
    await this.gate.check(branch);
    const base = await req<{ object: { sha: string } }>(`git/ref/heads/${encodeURIComponent(cfg.baseBranch)}`);
    const commit = await req<{ tree: { sha: string } }>(`git/commits/${base.object.sha}`);
    const tree: { path: string; mode: string; type: string; sha: string }[] = [];
    for (const [path, content] of Object.entries(files)) {
      const blob = await req<{ sha: string }>("git/blobs", { content: Buffer.isBuffer(content) ? content.toString("base64") : content, encoding: Buffer.isBuffer(content) ? "base64" : "utf-8" });
      tree.push({ path, mode: "100644", type: "blob", sha: blob.sha });
    }
    const createdTree = await req<{ sha: string }>("git/trees", { base_tree: commit.tree.sha, tree });
    const created = await req<{ sha: string }>("git/commits", { message: title, tree: createdTree.sha, parents: [base.object.sha], author: commitIdentity() });
    try { await req("git/refs", { ref: `refs/heads/${branch}`, sha: created.sha }); }
    catch (error) {
      const ref = await req<{ object: { sha: string } }>(`git/ref/heads/${encodeURIComponent(branch)}`);
      const existing = await req<{ tree: { sha: string } }>(`git/commits/${ref.object.sha}`);
      if (existing.tree.sha !== createdTree.sha) throw error;
    }
    const pr = await req<Pr>("pulls", { head: branch, base: cfg.baseBranch, title, draft: cfg.draft,
      body: "Generated from your own source post by Search From Social. Review the article, clip, source facts and preview before merging. Nothing merges automatically." });
    await this.gate.opened(branch);
    return result(pr);
  }
}
