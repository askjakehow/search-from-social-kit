import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, extname, resolve, relative, sep } from "node:path";
import type { DB } from "../db/index.js";
import { logActivity } from "../db/index.js";
import type { ContentItem, SourceType } from "../types.js";
import { env, type Client } from "../config/index.js";
import { normalizeText, nowIso, sha256, shortHash, json } from "../util/index.js";
import { MEDIA_EXT, mediaFingerprint, probe, readSidecarTranscript } from "../media/index.js";

export interface RawItem {
  sourceType: SourceType; sourceId: string;
  title?: string; caption?: string; transcript?: string; onScreenText?: string;
  durationSec?: number | null; mediaPath?: string; mediaUrl?: string; permalink?: string;
  publishedAt?: string; creator?: string; transcriptSource?: string; fixtureNote?: string;
  meta?: Record<string, unknown>;
}
export interface SourceAdapter { readonly name: string; readonly real: boolean; list(): Promise<RawItem[]> }
export function contentHash(r: RawItem): string {
  const text = normalizeText([r.transcript, r.caption, r.onScreenText].filter(Boolean).join(" | "));
  const media = r.mediaPath && existsSync(r.mediaPath) ? mediaFingerprint(r.mediaPath) : r.mediaUrl ?? "";
  return sha256(text.length >= 20 ? text : `${text}|${media}|${r.sourceId}`);
}
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isSymbolicLink() ? [] : e.isDirectory() ? walk(resolve(dir, e.name)) : [resolve(dir, e.name)]);

/** Folder sidecars plus an unzipped Instagram JSON Download your information export. */
export class FolderSource implements SourceAdapter {
  readonly name = "folder"; readonly real = true;
  constructor(private dir: string) { this.dir = resolve(dir); }
  async list(): Promise<RawItem[]> {
    if (!existsSync(this.dir)) throw new Error(`Source folder does not exist: ${this.dir}`);
    const files = walk(this.dir).sort(), out: RawItem[] = [], consumed = new Set<string>();
    const localMedia = (uri: string) => {
      const path = resolve(this.dir, uri), rel = relative(this.dir, path);
      if (rel.startsWith(`..${sep}`) || rel === ".." || rel.startsWith(sep)) throw new Error("Export media path escapes its folder");
      return existsSync(path) ? path : undefined;
    };
    for (const file of files.filter(f => f.endsWith(".json"))) {
      const data = JSON.parse(readFileSync(file, "utf8"));
      const entries = Array.isArray(data) ? data : data.ig_reels_media ?? data.ig_stories ?? [data];
      for (const item of entries) {
        if (Array.isArray(item.media)) {
          for (const media of item.media) {
            const mediaPath = media.uri ? localMedia(media.uri) : undefined;
            if (mediaPath) { consumed.add(mediaPath); consumed.add(mediaPath.slice(0, -extname(mediaPath).length)); }
            const transcript = mediaPath ? readSidecarTranscript(mediaPath) ?? undefined : undefined;
            out.push({ sourceType: "folder", sourceId: media.uri ?? `${file}:${out.length}`, caption: item.title ?? media.title ?? "", transcript, mediaPath,
              publishedAt: (item.creation_timestamp ?? media.creation_timestamp) ? new Date((item.creation_timestamp ?? media.creation_timestamp) * 1000).toISOString() : undefined,
              transcriptSource: transcript ? "sidecar" : "none" });
          }
        } else if (item.sourceId || item.transcript || item.caption) {
          const base = file.replace(/\.json$/, "");
          const mediaPath = item.mediaPath ? localMedia(item.mediaPath) : files.find(f => MEDIA_EXT.has(extname(f)) && f.slice(0, -extname(f).length) === base);
          if (mediaPath) { consumed.add(mediaPath); consumed.add(base); }
          const transcript = item.transcript ?? readSidecarTranscript(base + ".none") ?? undefined;
          out.push({ ...item, sourceType: item.sourceType ?? "folder", sourceId: item.sourceId ?? relative(this.dir, file), mediaPath, transcript, caption: item.caption ?? readCaption(base), transcriptSource: transcript ? "provided" : "none" });
          consumed.add(file.replace(/\.json$/, ""));
        }
      }
    }
    for (const file of files.filter(f => MEDIA_EXT.has(extname(f).toLowerCase()))) {
      if (consumed.has(file)) continue;
      const base = file.slice(0, -extname(file).length), metaFile = base + ".json";
      if (consumed.has(base)) continue;
      const meta = existsSync(metaFile) ? JSON.parse(readFileSync(metaFile, "utf8")) : {};
      let durationSec: number | null = null;
      try { durationSec = probe(file).durationSec; } catch { /* Captions remain useful without decodable media. */ }
      const transcript = readSidecarTranscript(file) ?? undefined;
      out.push({ ...meta, sourceType: "folder", sourceId: meta.sourceId ?? relative(this.dir, file), mediaPath: file, durationSec, transcript, caption: readCaption(base), transcriptSource: transcript ? "sidecar" : "none" });
      consumed.add(base);
    }
    const bases = new Set(files.filter(f => /\.(txt|vtt|srt)$/.test(f) && !/README/i.test(basename(f))).map(f => f.replace(/(?:\.caption|\.transcript)?\.(?:txt|vtt|srt)$/, "")));
    for (const base of bases) {
      if (consumed.has(base)) continue;
      const transcript = readSidecarTranscript(base + ".none") ?? undefined, caption = readCaption(base);
      if (!transcript && !caption) continue;
      out.push({ sourceType: "transcript", sourceId: relative(this.dir, base), title: basename(base).replace(/[-_]/g, " "), caption, transcript, transcriptSource: transcript ? "provided" : "none",
        ...(transcript?.includes("fictional sample") || caption?.includes("fictional sample") ? { fixtureNote: "Fictional sample data; no real business or post." } : {}) });
    }
    return out;
  }
}
function readCaption(base: string): string | undefined { const file = base + ".caption.txt"; return existsSync(file) ? readFileSync(file, "utf8").trim() : undefined; }

/** Official API, own professional account. Tokens stay in Authorization headers. */
export class InstagramSource implements SourceAdapter {
  readonly name = "instagram"; readonly real = true;
  constructor(private userId = env("IG_USER_ID"), private token = env("IG_ACCESS_TOKEN"), private fetcher: typeof fetch = fetch) {}
  async list(): Promise<RawItem[]> {
    if (!this.userId || !this.token) throw new Error("Set IG_USER_ID and IG_ACCESS_TOKEN as environment secrets");
    const host = "graph.instagram.com";
    let url: string | undefined = `https://${host}/v23.0/${encodeURIComponent(this.userId)}/media?fields=id,caption,media_type,permalink,timestamp,media_url,thumbnail_url&limit=50`;
    const out: RawItem[] = [];
    for (let page = 0; url && page < 20; page++) {
      const next = new URL(url);
      if (next.protocol !== "https:" || next.hostname !== host) throw new Error("Unexpected Instagram pagination host");
      next.searchParams.delete("access_token");
      const res = await this.fetcher(next, { headers: { authorization: `Bearer ${this.token}` }, signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`Instagram media request failed (HTTP ${res.status}); check account role and token expiry`);
      const body = await res.json() as { data: { id: string; caption?: string; media_type: string; media_url?: string; permalink?: string; timestamp?: string; thumbnail_url?: string }[]; paging?: { next?: string } };
      for (const m of body.data) if (m.media_type === "VIDEO") out.push({ sourceType: "instagram_reel", sourceId: m.id, caption: m.caption ?? "", mediaUrl: m.media_url, permalink: m.permalink, publishedAt: m.timestamp, meta: { thumbnail: m.thumbnail_url } });
      url = body.paging?.next;
    }
    return out;
  }
}
export function sourcesFor(client: Client): SourceAdapter[] {
  return client.config.source === "instagram" ? [new InstagramSource()] : [new FolderSource(resolve(client.projectDir, client.config.sourcePath))];
}

export interface IngestResult { seen: number; inserted: ContentItem[]; duplicates: number; known: string[] }

/** Persists new items. Source-id and content-hash uniqueness make re-ingesting idempotent. */
export function persistItems(db: DB, clientId: string, raws: RawItem[]): IngestResult {
  const inserted: ContentItem[] = [];
  let duplicates = 0;
  const known: string[] = [];
  // Instagram media URLs expire, so a known item keeps the newest one for a later transcription retry.
  const refreshUrl = db.prepare("UPDATE content_items SET meta_json=json_set(COALESCE(meta_json,'{}'), '$.mediaUrl', ?) WHERE id=?");
  // A video's cover (often its flyer) expires the same way.
  const refreshThumb = db.prepare("UPDATE content_items SET meta_json=json_set(COALESCE(meta_json,'{}'), '$.thumbnail', ?) WHERE id=?");
  // Likes and comments keep counting after a post is read; the dashboard shows the latest.
  const refreshCounts = db.prepare("UPDATE content_items SET meta_json=json_set(COALESCE(meta_json,'{}'), '$.likes', ?, '$.comments', ?) WHERE id=?");
  const ins = db.prepare(`INSERT OR IGNORE INTO content_items (id, client_id, source_type, source_id, content_hash, title, caption, transcript, on_screen_text, duration_sec, media_path, permalink, published_at, creator, transcript_source, is_fixture, fixture_note, meta_json, ingested_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const r of raws) {
    const hash = contentHash(r);
    const id = `ci_${shortHash(`${clientId}|${r.sourceType}|${r.sourceId}`)}`;
    const res = ins.run(id, clientId, r.sourceType, r.sourceId, hash, r.title ?? null, r.caption ?? null, r.transcript ?? null, r.onScreenText ?? null, r.durationSec ?? null,
      r.mediaPath ?? null, r.permalink ?? null, r.publishedAt ?? null, r.creator ?? null, r.transcriptSource ?? (r.transcript ? "provided" : "none"), r.fixtureNote ? 1 : 0, r.fixtureNote ?? null, JSON.stringify({ ...(r.meta ?? {}), ...(r.mediaUrl ? { mediaUrl: r.mediaUrl } : {}) }), nowIso());
    if (res.changes) inserted.push(rowToItem(db.prepare("SELECT * FROM content_items WHERE id=?").get(id)));
    else {
      duplicates++;
      if (db.prepare("SELECT 1 FROM content_items WHERE id=?").get(id)) {
        known.push(id);
        if (r.mediaUrl) refreshUrl.run(r.mediaUrl, id);
        const thumb = (r.meta as { thumbnail?: string } | undefined)?.thumbnail;
        if (thumb) refreshThumb.run(thumb, id);
        const m = r.meta as { likes?: number; comments?: number } | undefined;
        if (typeof m?.likes === "number") refreshCounts.run(m.likes, m.comments ?? 0, id);
      }
    }
  }
  if (inserted.length || duplicates) logActivity(db, clientId, "info", "ingest", `ingested ${inserted.length} new, ${duplicates} already known`, { ids: inserted.map((i) => i.id) });
  return { seen: raws.length, inserted, duplicates, known };
}

export function rowToItem(r: any): ContentItem {
  return { id: r.id, clientId: r.client_id, sourceType: r.source_type, sourceId: r.source_id, contentHash: r.content_hash, title: r.title, caption: r.caption, transcript: r.transcript, onScreenText: r.on_screen_text,
    durationSec: r.duration_sec, mediaPath: r.media_path, permalink: r.permalink, publishedAt: r.published_at, creator: r.creator, transcriptSource: r.transcript_source, isFixture: !!r.is_fixture, fixtureNote: r.fixture_note, meta: json(r.meta_json, {}) };
}

export const getItem = (db: DB, id: string) => { const r = db.prepare("SELECT * FROM content_items WHERE id=?").get(id); return r ? rowToItem(r) : null; };
export const fullText = (i: ContentItem) => [i.title, i.caption, i.transcript, i.onScreenText].filter(Boolean).join("\n");
