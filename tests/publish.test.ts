import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DraftAdapter, JsonFilesAdapter, MarkdownAdapter, adapterFor, registerAdapter, assertPublishable, type PublishableArticle } from "../src/publish/index.js";
import { GitHubPublisher } from "../src/publish/github.js";
import { OpenPrCapReached } from "../src/publish/prCap.js";
import { loadClient, ROOT } from "../src/config/index.js";
import { tmpDir } from "./helpers.js";
import { syncPullRequests } from "../src/publish/sync.js";
import { freshDb } from "./helpers.js";
import { Engine } from "../src/orchestrator/index.js";
const article = (): PublishableArticle => ({ ...JSON.parse(readFileSync(join(ROOT, "skills/search-from-social/files/sample-article.json"), "utf8")), id: "fictional", action: "create", collection: null, status: "pending_approval", risk: "low", claims: [], internalLinks: [], sourceRefs: [], clip: JSON.parse(readFileSync(join(ROOT, "skills/search-from-social/files/sample-clip.json"), "utf8")) });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe("local and PR publication", () => {
  it("publisher none writes both contract files even with a GitHub token present", async () => {
    vi.stubEnv("SFS_GITHUB_TOKEN", "your-token-here"); const f = vi.fn(() => { throw new Error("No network"); }); vi.stubGlobal("fetch", f);
    const c = loadClient("example"); c.config.outDir = tmpDir();
    const adapter = adapterFor(c); const result = await adapter.publish(article());
    expect(result).toMatchObject({ status: "staged", url: null }); expect(existsSync(result.ref)).toBe(true);
    expect(JSON.parse(readFileSync(join(result.ref, "../clip.json"), "utf8")).src).toBeNull(); expect(f).not.toHaveBeenCalled();
  });
  it("opens one draft PR containing the article and clip and uses a generic identity", async () => {
    vi.stubEnv("SFS_GITHUB_TOKEN", "your-token-here"); const c = loadClient("example"); c.config.publisher = "pull_request"; c.config.repo = "fictional/site";
    const calls: { url: string; body?: any }[] = [];
    const f = vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input), body = init?.body ? JSON.parse(init.body as string) : undefined; calls.push({ url, body });
      const response = url.includes("/pulls?") ? [] : url.endsWith("/git/ref/heads/main") ? { object: { sha: "base" } } : url.endsWith("/git/commits/base") ? { tree: { sha: "base-tree" } } : url.endsWith("/pulls") ? { html_url: "https://github.com/fictional/site/pull/1", number: 1, state: "open" } : { sha: "fictional-sha" };
      return new Response(JSON.stringify(response));
    });
    const adapter = adapterFor(c, f as typeof fetch); const result = await adapter.publish(article());
    expect(result.status).toBe("draft_pr"); expect(calls.find(x => x.url.endsWith("/pulls"))?.body).toMatchObject({ draft: true, head: "sfs/fictional-coffee-sample" });
    const tree = calls.find(x => x.url.endsWith("/git/trees"))?.body.tree;
    expect(tree.map((x: any) => x.path)).toEqual(expect.arrayContaining(["content/sfs/articles/fictional-coffee-sample.json", "content/sfs/clips/fictional-coffee-sample.json"]));
    expect(calls.find(x => x.url.endsWith("/git/commits"))?.body.author).toEqual({ name: "Search From Social", email: "sfs-bot@users.noreply.github.com" });
    expect(calls.some(x => /\/merge$/.test(x.url))).toBe(false);
  });
  it("the two-PR cap stops all remote mutations", async () => {
    vi.stubEnv("GITHUB_TOKEN", "your-token-here"); const c = loadClient("example"); c.config.publisher = "pull_request"; c.config.repo = "fictional/site";
    const f = vi.fn(async (input: unknown) => new Response(JSON.stringify(String(input).includes("state=all") ? [] : [{ head: { ref: "sfs/one" } }, { head: { ref: "sfs/two" } }])));
    await expect(new GitHubPublisher(c, f as typeof fetch).publish("third", "Fictional third", { "content/third.json": "{}" })).rejects.toBeInstanceOf(OpenPrCapReached);
    expect(f.mock.calls.every(([url]) => String(url).includes("/pulls?"))).toBe(true);
  });
  it("reuses an open PR without modifying its branch", async () => {
    vi.stubEnv("GITHUB_TOKEN", "your-token-here"); const c = loadClient("example"); c.config.publisher = "pull_request"; c.config.repo = "fictional/site";
    const f = vi.fn(async () => new Response(JSON.stringify([{ state: "open", number: 1, html_url: "https://github.com/fictional/site/pull/1" }])));
    expect((await new GitHubPublisher(c, f as typeof fetch).publish("fictional", "Fictional", { "content/a.json": "{}" })).status).toBe("draft_pr"); expect(f).toHaveBeenCalledOnce();
  });
  it("failed QA cannot reach a PR adapter", async () => {
    const c = loadClient("example"), f = vi.fn(); c.config.publisher = "pull_request";
    await expect(adapterFor(c, f).publish({ ...article(), risk: "high", status: "qa_failed" })).rejects.toThrow(/failed QA/); expect(f).not.toHaveBeenCalled();
  });
  it("custom adapter names are pluggable and local mode still wins", () => {
    const c = loadClient("example"); registerAdapter("custom-test", client => new DraftAdapter(client)); c.config.adapter = "custom-test";
    expect(adapterFor(c).name).toBe("none"); c.config.publisher = "pull_request"; expect(adapterFor(c).name).toBe("none");
  });
  it("requires explicit PR mode, credentials and safe file destinations", async () => {
    const c = loadClient("example"), f = vi.fn();
    await expect(new GitHubPublisher(c, f).publish("test", "Test", {})).rejects.toThrow(/explicitly enabled/);
    c.config.publisher = "pull_request";
    await expect(new GitHubPublisher(c, f).publish("test", "Test", {})).rejects.toThrow(/Set repo/);
    vi.stubEnv("GITHUB_TOKEN", "your-token-here"); c.config.repo = "fictional/site";
    await expect(new GitHubPublisher(c, f).publish("test", "Test", { "../escape": "" })).rejects.toThrow(); expect(f).not.toHaveBeenCalled();
  });
  it("records an owner's later merge once, without merging anything itself", async () => {
    const { db } = freshDb(), c = loadClient("example"); c.config.outDir = tmpDir();
    try {
      await new Engine(db, c).run(); c.config.repo = "fictional/site";
      const p = db.prepare("SELECT id FROM publications ORDER BY id LIMIT 1").get() as { id: number };
      db.prepare("UPDATE publications SET status='draft_pr', detail_json=? WHERE id=?").run(JSON.stringify({ pr: 1 }), p.id);
      const f = vi.fn(async () => new Response(JSON.stringify({ state: "closed", merged_at: "2026-12-16T12:00:00.000Z", closed_at: "2026-12-16T12:00:00.000Z" })));
      expect(await syncPullRequests(db, c, "your-token-here", f as typeof fetch)).toMatchObject({ merged: 1 });
      expect(await syncPullRequests(db, c, "your-token-here", f as typeof fetch)).toMatchObject({ merged: 0 }); expect(f).toHaveBeenCalledOnce();
    } finally { db.close(); }
  });
});
