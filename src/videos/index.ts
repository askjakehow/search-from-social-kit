import { existsSync, readFileSync } from "node:fs";
import { extname } from "node:path";
import type { Client } from "../config/index.js";
import type { ArticleDraft, ContentItem } from "../types.js";
import type { SiteClip } from "../publish/jsonFiles.js";
import { nowIso } from "../util/index.js";
import { MEDIA_EXT } from "../media/index.js";

/** Stable website-owned media; a transcript-only source gets an explicit null video. */
export function clipFor(item: ContentItem, article: ArticleDraft, client: Client): { clip: SiteClip; assets: Record<string, Buffer> } {
  const assets: Record<string, Buffer> = {};
  let src: string | null = null;
  if (item.mediaPath && existsSync(item.mediaPath) && MEDIA_EXT.has(extname(item.mediaPath).toLowerCase())) {
    const path = `${client.config.videosDir}/${item.id}${extname(item.mediaPath).toLowerCase()}`;
    assets[path] = readFileSync(item.mediaPath);
    src = "/" + path.replace(/^public\//, "");
  }
  return { clip: { route: `${client.config.articleBasePath}/${article.slug}`, src, poster: null,
    caption: item.caption || article.title, description: item.title || article.h1, uploadDate: item.publishedAt || nowIso(), durationSeconds: item.durationSec ?? null, instagramUrl: item.permalink ?? null }, assets };
}
