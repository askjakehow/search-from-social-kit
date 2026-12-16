import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { DB } from "../db/index.js";
import type { Client } from "../config/index.js";
import type { Evidence, Opportunity, SitePage, Signals } from "../types.js";
import { addMs, DAY, jaccard, normalizeText, now, nowIso, shortHash, TfIdf, tokens, json } from "../util/index.js";

// ───────────────────────── Site inventory index ─────────────────────────

export class SiteIndex {
  private tfidf: TfIdf;
  readonly pages: SitePage[];
  private urls: Set<string>;
  private redirects: Map<string, string>;
  constructor(client: Client) {
    this.pages = client.inventory.pages.filter((p: any) => (p.lang ?? "en") === "en");
    this.urls = new Set(client.inventory.pages.map((p) => p.url));
    this.redirects = new Map(client.inventory.redirects.map((r) => [r.from, r.to]));
    this.tfidf = new TfIdf(this.pages.map((p) => `${p.title} ${p.title} ${p.description} ${p.text}`));
  }
  match(text: string, k = 5): { page: SitePage; similarity: number }[] {
    return this.pages.map((page, i) => ({ page, similarity: this.tfidf.similarity(text, i) })).sort((a, b) => b.similarity - a.similarity).slice(0, k);
  }
  exists(url: string) { return this.urls.has(url.split("#")[0].replace(/\/$/, "") || "/"); }
  redirectOf(url: string) { return this.redirects.get(url.split("#")[0]); }
  get(url: string) { return this.pages.find((p) => p.url === url); }
  /** Add a page we just drafted so later drafts in the same run can link to / dedupe against it. */
  add(p: SitePage) { this.pages.push(p); this.urls.add(p.url); this.tfidf = new TfIdf(this.pages.map((x) => `${x.title} ${x.title} ${x.description} ${x.text}`)); }
}

// ───────────────────────── Cache ─────────────────────────

export class ResearchCache {
  hits = 0; misses = 0;
  constructor(private db: DB, private clientId: string, private ttlDays: number) {}
  async get<T>(provider: string, key: string, fetcher: () => Promise<T>): Promise<T> {
    const row = this.db.prepare("SELECT payload_json, expires_at FROM research_cache WHERE provider=? AND client_id=? AND cache_key=?").get(provider, this.clientId, key) as any;
    if (row && row.expires_at > nowIso()) { this.hits++; return JSON.parse(row.payload_json); }
    this.misses++;
    const v = await fetcher();
    this.db.prepare(`INSERT INTO research_cache (provider, cache_key, client_id, payload_json, fetched_at, expires_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(provider, client_id, cache_key) DO UPDATE SET payload_json=excluded.payload_json, fetched_at=excluded.fetched_at, expires_at=excluded.expires_at`)
      .run(provider, key, this.clientId, JSON.stringify(v), nowIso(), addMs(now(), this.ttlDays * DAY).toISOString());
    return v;
  }
}

// ───────────────────────── Providers ─────────────────────────

export interface KeywordRow { keyword: string; volume?: number; position?: number; url?: string; provider: string; ownSite: boolean }

function parseCsv(text: string): Record<string, string>[] {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  const split = (l: string) => { const out: string[] = []; let cur = "", q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === "," && !q) { out.push(cur); cur = ""; } else cur += ch; } out.push(cur); return out.map((s) => s.trim()); };
  const head = split(lines[0]);
  return lines.slice(1).map((l) => Object.fromEntries(split(l).map((v, i) => [head[i], v])));
}

/** Third-party keyword tool exports (Ubersuggest/Semrush/rank trackers). Volumes are labeled as estimates. */
export function loadKeywordExports(client: Client): KeywordRow[] {
  const rows: KeywordRow[] = [];
  for (const ex of client.config.research.keywordExports) {
    const p = join(client.dir, ex.file);
    if (!existsSync(p)) continue;
    for (const r of parseCsv(readFileSync(p, "utf8"))) {
      const kw = r[ex.columns.keyword];
      if (!kw) continue;
      const num = (k?: string) => (k && r[k] ? Number(String(r[k]).replace(/[^0-9.]/g, "")) || undefined : undefined);
      rows.push({ keyword: kw.toLowerCase(), volume: num(ex.columns.volume), position: num(ex.columns.position), url: ex.columns.url ? r[ex.columns.url] : undefined, provider: ex.provider, ownSite: !!ex.ownSite });
    }
  }
  return rows;
}

/** Google autocomplete via the public suggest endpoint. Optional; failures are recorded, never invented. */
export async function fetchAutocomplete(q: string, hl = "en", gl = "us"): Promise<{ ok: boolean; suggestions: string[]; error?: string }> {
  try {
    const res = await fetch(`https://suggestqueries.google.com/complete/search?client=firefox&hl=${hl}&gl=${gl}&q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return { ok: false, suggestions: [], error: `HTTP ${res.status}` };
    const j = (await res.json()) as [string, string[]];
    return { ok: true, suggestions: j[1] ?? [] };
  } catch (e) { return { ok: false, suggestions: [], error: (e as Error).message }; }
}

export function gscQueries(db: DB, clientId: string): { query: string; page: string; impressions: number; clicks: number; position: number; asOf: string }[] {
  return db.prepare(`SELECT query, page, SUM(impressions) impressions, SUM(clicks) clicks, AVG(position) position, MAX(period_end) asOf FROM gsc_page_stats WHERE client_id=? AND query<>'' GROUP BY query, page`).all(clientId) as any;
}

// ───────────────────────── Seeds & intent ─────────────────────────

const FACET_TEMPLATES: Record<string, string[]> = {
  mistakes: ["{t} mistakes", "common {t} mistakes", "{t} tips for beginners"],
  basics: ["{t} basics", "{t} for beginners", "how to start {t}"],
  technique: ["{t} technique", "{t} tips", "how to improve {t}"],
  comparison: ["{t} comparison", "difference between {t} methods"],
  faq: ["how does {t} work", "what do you need for {t}"],
  history: ["{t} history", "where did {t} come from"],
  event: ["{t} events {city}"], offer: ["{t} {city}"], story: ["{t} team {city}"], general: ["{t} guide", "{t} {city}"],
};
export const FACET_SIGNAL: Record<string, RegExp> = {
  mistakes: /\b(mistakes?|errors?|tips|avoid|wrong)\b/,
  comparison: /\b(vs|versus|difference|compared|or)\b/,
  technique: /\b(technique|method|process|tips|how to)\b/,
  basics: /\b(basic|beginner|beginners|start|first|how to)\b/,
  faq: /\b(need|why|how long|do you|should)\b/,
  history: /\b(history|origin|come from)\b/,
};

export function classifyIntent(q: string, city: string): Opportunity["intent"] {
  const s = q.toLowerCase();
  if (/^(how|what|why|when|which|is|are|do|does|can|should)\b|\b(tips|mistakes|vs|versus|difference|guide|prepare|history|meaning)\b/.test(s) && !/\bnear me\b/.test(s)) return "informational";
  if ((city && s.includes(city.toLowerCase())) || /\bnear me\b/.test(s)) return "local";
  if (/\b(class|classes|lessons?|studio|school|price|cost|book)\b/.test(s)) return "commercial";
  return "informational";
}

function questionToQuery(q: string): string | null {
  const s = normalizeText(q).replace(/\b(you guys|guys|okay|so|um|uh)\b/g, "").replace(/\s+/g, " ").trim();
  const n = s.split(" ").length;
  return n >= 3 && n <= 10 ? s : null;
}

/** "Cumbia hip motion: stop forcing it" -> "Cumbia hip motion" when the head is a usable phrase. */
function titleCore(t: string) { const head = t.split(/:| - | \| /)[0].trim(); return head.split(/\s+/).length >= 3 ? head : t; }

export function seedQueries(topicLabel: string, facet: string | null, s: Signals, city: string, titles: string[] = []): string[] {
  const t = topicLabel.toLowerCase();
  const seeds = new Set<string>();
  // The creator's own framing of the video is often exactly how people search.
  for (const ti of titles) { const x = normalizeText(titleCore(ti).replace(/^\s*(one|two|three|four|five|\d+)\s+(more\s+)?/i, "").replace(/\(.*?\)/g, "").replace(/^\d+\s+/, "").replace(/^(part \d+|pt \d+)\W*/i, "")).replace(/['#$]/g, "").trim(); if (x.split(" ").length >= 3 && x.split(" ").length <= 9) seeds.add(x); }
  for (const tpl of FACET_TEMPLATES[facet ?? "general"] ?? FACET_TEMPLATES.general) seeds.add(tpl.replace("{t}", t).replace("{city}", city.toLowerCase()));
  for (const q of s.questions) { const x = questionToQuery(q); if (x && x.includes(t.split(" ")[0])) seeds.add(x); }
  for (const m of s.expertiseMarkers.filter((m) => m.startsWith("term:")).slice(0, 3)) seeds.add(`${t} ${m.slice(5)}`);
  for (const m of [...([...titles, ...s.keyPoints, ...s.questions].join(" ").matchAll(/\b(\w+)\s+(?:vs\.?|versus)\s+(\w+)\b/gi))])
    if (facet === "comparison" && !/^(and|the|a)$/i.test(m[1])) { const pair = `${m[1]} vs ${m[2]}`.toLowerCase(); seeds.add(pair.includes(t.split(" ")[0]) ? pair : `${t} ${pair}`); }
  return [...seeds];
}

// ───────────────────────── Opportunity research ─────────────────────────

export interface ResearchInput {
  clusterKey: string;
  topicLabel: string;
  facet: string | null;
  signals: Signals[];              // all member items
  contentText: string;             // concatenated member text
  sourceIds: string[];
  action: "create" | "update";
  targetUrl: string | null;
  titles?: string[];
}

export interface Candidate { query: string; intent: Opportunity["intent"]; satisfiable: number; relevance: number; demand: number; evidence: Evidence[] }

export async function researchOpportunity(db: DB, client: Client, site: SiteIndex, cache: ResearchCache, input: ResearchInput): Promise<Opportunity> {
  const city = client.config.location.city;
  const mergedSignals = input.signals.reduce((a, s) => ({ ...a, questions: [...a.questions, ...s.questions], keyPoints: [...a.keyPoints, ...s.keyPoints], expertiseMarkers: [...a.expertiseMarkers, ...s.expertiseMarkers] }), input.signals[0]);
  const seeds = seedQueries(input.topicLabel, input.facet, mergedSignals, city, input.titles ?? []);
  const topicTok = tokens(input.topicLabel);

  // 1. Search Console (measured; first priority)
  const gsc = gscQueries(db, client.config.id).filter((r) => topicTok.some((t) => tokens(r.query).includes(t)));
  // 2. Keyword tool exports (third-party estimates), loaded once per run via cache
  const exports = await cache.get("keyword_exports", "all", async () => loadKeywordExports(client));
  const exportRows = exports.filter((r) => topicTok.some((t) => tokens(r.keyword).includes(t)));
  // 3. Autocomplete (optional, cached; never fabricated when unavailable)
  const autocomplete: Evidence[] = [];
  const acNotes: string[] = [];
  if (client.config.research.autocomplete.enabled) {
    for (const seed of seeds.slice(0, 3)) {
      const r = await cache.get("autocomplete", seed, () => fetchAutocomplete(seed, client.config.research.autocomplete.hl, client.config.research.autocomplete.gl));
      if (r.ok) r.suggestions.forEach((sug, i) => autocomplete.push({ source: "autocomplete", query: sug.toLowerCase(), metric: { type: "autocomplete_rank", value: i + 1, provider: "Google autocomplete" } }));
      else acNotes.push(`${seed}: ${r.error}`);
    }
  }

  const contentTok = new Set(tokens(input.contentText));
  const pool = new Map<string, Candidate>();
  const add = (q: string, ev?: Evidence) => {
    const query = q.toLowerCase().trim();
    if (!query) return;
    const qt = tokens(query);
    const c = pool.get(query) ?? { query, intent: classifyIntent(query, city), satisfiable: 0, relevance: 0, demand: 0, evidence: [] };
    const nonGeo = qt.filter((t) => !tokens(`${city} near me`).includes(t));
    c.satisfiable = nonGeo.length ? nonGeo.filter((t) => contentTok.has(t) || topicTok.includes(t)).length / nonGeo.length : 0;
    c.relevance = jaccard(new Set(qt), new Set([...contentTok].filter((t) => qt.includes(t) || topicTok.includes(t)).concat(topicTok)));
    if (ev) c.evidence.push(ev);
    pool.set(query, c);
  };
  for (const s of seeds) add(s, { source: "seed", query: s, note: "derived from the source content and site taxonomy; not a demand measurement" });
  for (const r of gsc) add(r.query, { source: "gsc", query: r.query, metric: { type: "gsc_impressions", value: r.impressions, provider: "Google Search Console", asOf: r.asOf }, note: `ranks ${r.position.toFixed(1)} on ${r.page}` });
  for (const r of exportRows) add(r.keyword, { source: "keyword_export", query: r.keyword, metric: r.volume !== undefined ? { type: "volume_estimate", value: r.volume, provider: r.provider } : undefined, note: r.ownSite && r.position ? `My site position ${r.position}` : r.url ? `competitor ranks ${r.position ?? "?"} (${r.url})` : undefined });
  for (const e of autocomplete) add(e.query, e);

  for (const c of pool.values()) {
    const gscImp = c.evidence.filter((e) => e.metric?.type === "gsc_impressions").reduce((n, e) => n + e.metric!.value, 0);
    const vol = Math.max(0, ...c.evidence.filter((e) => e.metric?.type === "volume_estimate").map((e) => e.metric!.value));
    const ac = c.evidence.some((e) => e.source === "autocomplete") ? 0.35 : 0;
    // Normalized 0..1 demand. GSC dominates; estimates are dampened; autocomplete is presence-only.
    c.demand = Math.min(1, Math.log10(1 + gscImp) / 3 + Math.log10(1 + vol) / 5 + ac);
  }

  const wantIntent: Opportunity["intent"][] = input.facet && ["offer", "story", "general"].includes(input.facet) ? ["local", "commercial"] : ["informational"];
  const facetRe = input.facet ? FACET_SIGNAL[input.facet] : undefined;
  // Search Console decides which article owns a query. A new page avoids queries another article already ranks for
  // (two pages competing for one query usually both do worse); an update leans into what the target page already ranks for.
  // A service or hub page ranking for a how-to query doesn't count: that usually means the site has no real answer page yet.
  const owners = new Map<string, { page: string; position: number }>();
  for (const r of gsc) if (r.position <= 20 && r.page !== input.targetUrl && site.get(r.page)?.kind === "article" && (!owners.has(r.query) || owners.get(r.query)!.position > r.position)) owners.set(r.query, { page: r.page, position: r.position });
  const targetQueries = new Set(gsc.filter((r) => r.page === input.targetUrl).map((r) => r.query));
  const searchFit = (q: string) => input.action === "create" ? (owners.has(q) ? -0.35 : 0) : (targetQueries.has(q) ? 0.15 : 0);
  const ranked = [...pool.values()]
    .filter((c) => c.satisfiable >= (wantIntent.includes("informational") ? 0.75 : 0.6))
    .map((c) => {
      const n = c.query.split(" ").length;
      const facetFit = facetRe ? (facetRe.test(c.query) ? 0.25 : -0.1) : 0;
      return { c, score: 0.4 * c.satisfiable + 0.3 * c.demand + 0.1 * c.relevance + facetFit + searchFit(c.query) + (wantIntent.includes(c.intent) ? 0.1 : -0.2) - (n < 3 ? 0.15 : 0) - (n > 7 ? 0.1 : 0) };
    })
    .sort((a, b) => b.score - a.score || a.c.query.length - b.c.query.length);
  const primary = ranked[0]?.c ?? { query: seeds[0], intent: "informational" as const, satisfiable: 1, relevance: 0, demand: 0, evidence: [] };
  const secondary = ranked.slice(1).filter((r) => r.score > 0.35 && (!facetRe || facetRe.test(r.c.query)) && (primary.intent !== "informational" || r.c.intent === "informational"))
    .map((r) => r.c).filter((c) => jaccard(new Set(tokens(c.query)), new Set(tokens(primary.query))) < 0.9 && !(input.action === "create" && owners.has(c.query))).slice(0, 6);

  const competing = site.match(`${primary.query} ${input.contentText.slice(0, 1500)}`, 4).map((m) => ({ url: m.page.url, title: m.page.title, similarity: Math.round(m.similarity * 100) / 100 }));
  const allEvidence = [primary, ...secondary].flatMap((c) => c.evidence);
  if (acNotes.length) allEvidence.push({ source: "autocomplete", query: seeds[0], note: `autocomplete unavailable: ${acNotes[0]}` });
  allEvidence.push(...competing.slice(0, 2).map((p) => ({ source: "site_inventory" as const, query: primary.query, note: `existing page ${p.url} similarity ${p.similarity}` })));
  const demandConfidence: Opportunity["demandConfidence"] = allEvidence.some((e) => e.source === "gsc") ? "measured" : allEvidence.some((e) => e.metric?.type === "volume_estimate") ? "third_party_estimate" : "unmeasured";

  return {
    id: `op_${shortHash(`${client.config.id}|${input.clusterKey}|${input.action}`)}`,
    clientId: client.config.id,
    clusterKey: input.clusterKey,
    action: input.action,
    targetUrl: input.targetUrl,
    primaryKeyword: primary.query,
    secondaryQueries: secondary.map((c) => c.query),
    intent: primary.intent,
    geo: primary.intent === "local" ? client.config.location.geoLabel : null,
    evidence: allEvidence,
    competingPages: competing,
    sourceIds: input.sourceIds,
    demandConfidence,
    researchedAt: nowIso(),
  };
}

/** Demand score used by qualification: 0..100 from the best measured/estimated evidence for a cluster's topic. */
export function demandScoreFor(candidates: Evidence[]): number {
  const gsc = candidates.filter((e) => e.metric?.type === "gsc_impressions").reduce((n, e) => n + e.metric!.value, 0);
  const vol = Math.max(0, ...candidates.filter((e) => e.metric?.type === "volume_estimate").map((e) => e.metric!.value));
  return Math.min(100, Math.round(Math.log10(1 + gsc) * 25 + Math.log10(1 + vol) * 12));
}

export function saveOpportunity(db: DB, o: Opportunity) {
  db.prepare(`INSERT INTO opportunities (id, client_id, cluster_key, action, target_url, primary_keyword, secondary_json, intent, geo, evidence_json, competing_json, source_ids_json, demand_confidence, researched_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(client_id, cluster_key, action) DO UPDATE SET primary_keyword=excluded.primary_keyword, secondary_json=excluded.secondary_json, intent=excluded.intent, geo=excluded.geo,
      evidence_json=excluded.evidence_json, competing_json=excluded.competing_json, source_ids_json=excluded.source_ids_json, demand_confidence=excluded.demand_confidence, target_url=excluded.target_url, researched_at=excluded.researched_at`)
    .run(o.id, o.clientId, o.clusterKey, o.action, o.targetUrl, o.primaryKeyword, JSON.stringify(o.secondaryQueries), o.intent, o.geo, JSON.stringify(o.evidence), JSON.stringify(o.competingPages), JSON.stringify(o.sourceIds), o.demandConfidence, o.researchedAt);
}

export function loadOpportunity(db: DB, id: string): (Opportunity & { status: string }) | null {
  const r = db.prepare("SELECT * FROM opportunities WHERE id=?").get(id) as any;
  if (!r) return null;
  return { id: r.id, clientId: r.client_id, clusterKey: r.cluster_key, action: r.action, targetUrl: r.target_url, primaryKeyword: r.primary_keyword, secondaryQueries: json(r.secondary_json, []), intent: r.intent, geo: r.geo,
    evidence: json(r.evidence_json, []), competingPages: json(r.competing_json, []), sourceIds: json(r.source_ids_json, []), demandConfidence: r.demand_confidence, researchedAt: r.researched_at, status: r.status };
}
