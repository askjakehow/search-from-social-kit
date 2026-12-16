import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Client } from "../config/index.js";
import type { ArticleDraft } from "../types.js";
import type { SiteClip } from "./jsonFiles.js";
import { buildSiteArticle, JsonFilesAdapter } from "./jsonFiles.js";
import { GitHubPublisher } from "./github.js";
export { JsonFilesAdapter } from "./jsonFiles.js";

export interface PublishableArticle extends ArticleDraft {
  id: string; action: "create" | "update"; collection: string | null; status: string; risk: string | null;
  clip: SiteClip; assets?: Record<string, Buffer>;
}
export interface PublishResult { status: "staged" | "draft_pr" | "published"; url: string | null; ref: string; detail: Record<string, unknown> }
export interface PublishingAdapter { readonly name: string; readonly real: boolean; publish(a: PublishableArticle): Promise<PublishResult>; rollback(ref: string): Promise<{ ok: boolean; detail: string }> }
export class ApprovalRequired extends Error {}
export function assertPublishable(a: PublishableArticle) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(a.slug)) throw new Error("Unsafe article slug");
  if (a.risk === "high" || !["pending_approval", "approved", "draft"].includes(a.status)) throw new ApprovalRequired("The draft failed QA; inspect it locally before publication");
}
export const articlePath = (client: Client, _collection: string | null, slug: string) => `${client.config.articleBasePath}/${slug}`;
export const commitIdentity = () => ({ name: "Search From Social", email: "sfs-bot@users.noreply.github.com" });

/** Always local. Retains failing QA drafts for inspection without proposing them to GitHub. */
export class DraftAdapter implements PublishingAdapter {
  readonly name: string = "none"; readonly real = false;
  constructor(private client: Client, private out = resolve(client.projectDir, client.config.outDir)) {}
  async publish(a: PublishableArticle): Promise<PublishResult> {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(a.slug)) throw new Error("Unsafe article slug");
    const dir = join(this.out, a.slug);
    mkdirSync(dir, { recursive: true });
    const article = join(dir, "article.json"), clip = join(dir, "clip.json");
    const prev = existsSync(article) ? JSON.parse(readFileSync(article, "utf8")) : null;
    writeFileSync(article, JSON.stringify(buildSiteArticle(a, prev), null, 2) + "\n");
    writeFileSync(clip, JSON.stringify(a.clip, null, 2) + "\n");
    for (const [path, bytes] of Object.entries(a.assets ?? {})) {
      mkdirSync(join(dir, "media"), { recursive: true }); writeFileSync(join(dir, "media", path.split("/").at(-1)!), bytes);
    }
    writeFileSync(join(dir, "proposal.json"), JSON.stringify({ status: "local_draft", articleFile: `${this.client.config.articlesDir}/${a.slug}.json`, clipFile: `${this.client.config.clipsDir}/${a.slug}.json`, mediaFiles: Object.keys(a.assets ?? {}), qaStatus: a.status, risk: a.risk, note: "Nothing published. Review both JSON files and QA before copying them into your website." }, null, 2) + "\n");
    return { status: "staged", url: null, ref: article, detail: { clip, path: articlePath(this.client, a.collection, a.slug) } };
  }
  async rollback(ref: string) {
    const expected = resolve(this.out);
    if (!resolve(ref).startsWith(expected + "/") || !ref.endsWith("/article.json")) throw new Error("Ref is outside this adapter's drafts");
    rmSync(ref.slice(0, -"article.json".length), { recursive: true, force: true });
    return { ok: true, detail: "Local draft removed" };
  }
}
export class MockAdapter extends DraftAdapter { override readonly name = "mock"; }
export class MarkdownAdapter implements PublishingAdapter {
  readonly name = "markdown"; readonly real = true;
  constructor(private client: Client, private fetcher: typeof fetch = fetch) {}
  async publish(a: PublishableArticle): Promise<PublishResult> {
    if (this.client.config.publisher === "none") return new DraftAdapter(this.client).publish(a);
    assertPublishable(a);
    const markdown = `---\ntitle: ${JSON.stringify(a.title)}\ndescription: ${JSON.stringify(a.metaDescription)}\nslug: ${JSON.stringify(a.slug)}\n---\n\n${a.bodyHtml}\n\n${a.faqs.map(f => `## ${f.q}\n\n${f.a}`).join("\n\n")}\n`;
    return new GitHubPublisher(this.client, this.fetcher).publish(a.slug, `Add article: ${a.title}`, {
      [`${this.client.config.articlesDir}/${a.slug}.md`]: markdown,
      [`${this.client.config.clipsDir}/${a.slug}.json`]: JSON.stringify(a.clip, null, 2) + "\n", ...(a.assets ?? {}),
    });
  }
  async rollback() { return { ok: false, detail: "Close the draft PR or revert the merge yourself" }; }
}
type AdapterFactory = (client: Client, fetcher: typeof fetch) => PublishingAdapter;
const factories = new Map<string, AdapterFactory>([["json-files", (c, f) => new JsonFilesAdapter(c, f)], ["markdown", (c, f) => new MarkdownAdapter(c, f)], ["mock", c => new MockAdapter(c)]]);
export function registerAdapter(name: string, factory: AdapterFactory) { factories.set(name, factory); }
export function adapterFor(client: Client, fetcher: typeof fetch = fetch): PublishingAdapter {
  if (client.config.publisher === "none") return new DraftAdapter(client);
  const factory = factories.get(client.config.adapter);
  if (!factory) throw new Error(`Unknown adapter: ${client.config.adapter}; register it with registerAdapter()`);
  return factory(client, fetcher);
}
