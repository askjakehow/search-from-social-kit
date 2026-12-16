import type { Client } from "../config/index.js";
import { nowIso } from "../util/index.js";
import { DraftAdapter, assertPublishable, type PublishableArticle, type PublishingAdapter, type PublishResult } from "./index.js";
import { GitHubPublisher } from "./github.js";

export interface SiteClip {
  route: string; src: string | null; poster: string | null; caption: string; description: string;
  uploadDate: string; durationSeconds: number | null; instagramUrl: string | null;
}
export interface SiteArticle {
  slug: string; title: string; h1: string; metaDescription: string; bodyHtml: string; faqs: { q: string; a: string }[];
  takeaways: string[]; video: { url: string; caption: string } | null; datePublished: string; dateModified: string; readMinutes: number;
}
export function buildSiteArticle(a: PublishableArticle, prev: SiteArticle | null = null): SiteArticle {
  const at = nowIso();
  return { slug: a.slug, title: a.title, h1: a.h1, metaDescription: a.metaDescription, bodyHtml: a.bodyHtml, faqs: a.faqs, takeaways: a.takeaways ?? [], video: a.video ?? null,
    datePublished: prev?.datePublished ?? at, dateModified: at, readMinutes: a.readMinutes ?? 3 };
}
export const siteFiles = (client: Client, a: PublishableArticle): Record<string, string | Buffer> => ({
  [`${client.config.articlesDir}/${a.slug}.json`]: JSON.stringify(buildSiteArticle(a), null, 2) + "\n",
  [`${client.config.clipsDir}/${a.slug}.json`]: JSON.stringify(a.clip, null, 2) + "\n",
  ...(a.assets ?? {}),
});
/** One article + clip per PR. No website checkout or merge operation. */
export class JsonFilesAdapter implements PublishingAdapter {
  readonly name = "json-files"; readonly real = true;
  private github: GitHubPublisher;
  constructor(private client: Client, fetcher: typeof fetch = fetch) { this.github = new GitHubPublisher(client, fetcher); }
  async publish(a: PublishableArticle): Promise<PublishResult> {
    assertPublishable(a);
    if (this.client.config.publisher === "none") return new DraftAdapter(this.client).publish(a);
    return this.github.publish(a.slug, `Add article: ${a.title}`, siteFiles(this.client, a));
  }
  async rollback() { return { ok: false, detail: "Close the draft PR in GitHub, or revert a merge yourself." }; }
}
