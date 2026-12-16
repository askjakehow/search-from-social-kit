import type { DB } from "../db/index.js";
import type { SitePage } from "../types.js";
import { FACET_SIGNAL } from "../research/index.js";

/**
 * Where new material goes when the site already has a page on the topic.
 * The engine adds rather than discards: it either enriches the existing page
 * or writes a new page from a different angle that links to it. It skips only
 * when the video says nothing the page doesn't already say.
 */

export interface PageSearch { impressions: number; clicks: number; position: number; asOf: string; topQueries: { query: string; impressions: number; position: number }[] }

/** The page's Search Console numbers from the latest synced period, or null without data. */
export function pageSearchStats(db: DB, clientId: string, url: string): PageSearch | null {
  const latest = db.prepare("SELECT MAX(period_end) p FROM gsc_page_stats WHERE client_id=?").get(clientId) as { p: string | null };
  if (!latest?.p) return null;
  const total = db.prepare("SELECT impressions, clicks, position FROM gsc_page_stats WHERE client_id=? AND page=? AND query='' AND period_end=?").get(clientId, url, latest.p) as { impressions: number; clicks: number; position: number } | undefined;
  if (!total) return { impressions: 0, clicks: 0, position: 0, asOf: latest.p, topQueries: [] };
  const topQueries = db.prepare("SELECT query, impressions, position FROM gsc_page_stats WHERE client_id=? AND page=? AND query<>'' AND period_end=? ORDER BY impressions DESC LIMIT 5").all(clientId, url, latest.p) as PageSearch["topQueries"];
  return { ...total, asOf: latest.p, topQueries };
}

/** True when the video's angle (mistakes, technique, music...) isn't what the page is about. */
export function distinctAngle(facet: string | null, informational: boolean, page: SitePage): boolean {
  if (!facet || !informational) return false;
  const re = FACET_SIGNAL[facet];
  if (!re) return false;
  return !re.test(`${page.url.replace(/[-/]/g, " ")} ${page.title}`.toLowerCase());
}

export interface PlacementInput {
  page: SitePage;
  similarity: number;
  novelty: number;          // share of the video's points the page doesn't mention (0..1)
  angleDiffers: boolean;
  search: PageSearch | null;
  duplicateSimilarity: number;
}
export interface Placement { decision: "UPDATE" | "CREATE" | "SKIP"; targetUrl: string | null; relatedUrl: string; reason: string }

// Page-one positions; 8-30 is "striking distance", where added depth most often moves a page up.
const STRONG_POSITION = 7.5;
const STRIKING_MAX = 30;
const MIN_IMPRESSIONS = 30;

export function choosePlacement(p: PlacementInput): Placement {
  const url = p.page.url;
  const pct = `${Math.round(p.novelty * 100)}% of its points are new`;
  if (p.similarity >= p.duplicateSimilarity && p.novelty < 0.1)
    return { decision: "SKIP", targetUrl: null, relatedUrl: url, reason: `${url} already says everything in this video (similarity ${p.similarity.toFixed(2)}, nothing new to add).` };
  const editable = p.page.kind === "article" && !!p.page.collection && !!p.page.slug;
  const create = (why: string): Placement => ({ decision: "CREATE", targetUrl: null, relatedUrl: url, reason: `New page from a different angle, linking to ${url}: ${why}` });
  const enrich = (why: string): Placement => ({ decision: "UPDATE", targetUrl: url, relatedUrl: url, reason: `Adds a section to ${url} (${pct}): ${why}` });
  if (!editable) return create(`${url} is a ${p.page.kind} page the engine doesn't rewrite.`);

  const s = p.search;
  if (s && s.impressions >= MIN_IMPRESSIONS) {
    const where = `average position ${s.position.toFixed(1)}, ${s.impressions} impressions in the period ending ${s.asOf}`;
    if (s.position <= STRONG_POSITION)
      return p.angleDiffers
        ? create(`the existing page already ranks on page one (${where}), so the new angle gets its own page instead of changing a page that works.`)
        : enrich(`it ranks on page one (${where}) and this adds depth on the same angle.`);
    if (s.position <= STRIKING_MAX) return enrich(`it's close to page one (${where}), and more depth is the likeliest way to move it up.`);
    return p.angleDiffers ? create(`the existing page ranks low (${where}) and this angle targets a different question.`) : enrich(`it ranks low (${where}); more depth gives it a better chance.`);
  }
  const noData = s ? "Search Console shows too little traffic to judge" : "no Search Console data yet";
  return p.angleDiffers && p.novelty >= 0.4
    ? create(`this video's angle answers a different question (${pct}; ${noData}).`)
    : enrich(`same angle as the existing page (${noData}).`);
}
