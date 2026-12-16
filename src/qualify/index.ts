import { z } from "zod";
import type { DB } from "../db/index.js";
import type { Client } from "../config/index.js";
import type { ContentItem, Decision, Qualification, RuleHit, ScoreBreakdown, Signals, Evidence } from "../types.js";
import { FACETS, clusterKeyFor } from "../intel/index.js";
import { SiteIndex, demandScoreFor, loadKeywordExports, gscQueries } from "../research/index.js";
import { clamp, jaccard, nowIso, shingles, tokens } from "../util/index.js";
import { fullText } from "../ingest/index.js";
import { choosePlacement, distinctAngle, pageSearchStats } from "./placement.js";
import type { LlmProvider } from "../llm/index.js";

const DAY_RE = /\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*/i;
const TIME_RE = /\b(\d{1,2})(?::(\d{2}))?\s?(am|pm)\b/i;
const canonTime = (h: string, m: string | undefined, ap: string) => `${Number(h)}:${m ?? "00"} ${ap.toUpperCase()}`;

/** Does a day+time claim match a supported business schedule slot? */
export function scheduleClaimSupported(claim: string, client: Client): boolean {
  const d = claim.match(DAY_RE)?.[1]?.toLowerCase();
  const t = claim.match(TIME_RE);
  if (!d || !t) return true;
  const time = canonTime(t[1], t[2], t[3]);
  const slots = client.facts.schedule.map((s) => ({ day: s.day.slice(0, 3).toLowerCase(), time: s.time }));
  return slots.some((s) => s.day === d && s.time === time);
}
export function priceClaimSupported(claim: string, client: Client): boolean {
  const m = claim.match(/\$\s?(\d+)/);
  return !m || client.facts.prices.includes(`$${m[1]}`);
}

export interface QualifyContext {
  db: DB; client: Client; site: SiteIndex;
  priorTexts: { id: string; text: string }[];   // previously ingested items for near-duplicate detection
  llm?: LlmProvider;
}

const ClassifySchema = z.object({ decision: z.enum(["CREATE", "SKIP"]), reason: z.string() });

export async function qualify(item: ContentItem, s: Signals, ctx: QualifyContext): Promise<Qualification> {
  const { client, site } = ctx;
  const q = client.config.qualification;
  const rules: RuleHit[] = [];
  const reasons: string[] = [];
  const text = fullText(item);
  const spokenWords = s.wordCount;
  const captionWords = (item.caption ?? "").split(/\s+/).filter(Boolean).length;

  // ── Hard rules ───────────────────────────────────────────────
  if (spokenWords < q.minWords && captionWords < q.minWords)
    rules.push({ rule: "INSUFFICIENT_CONTENT", effect: "SKIP", detail: `${spokenWords} spoken/on-screen words and ${captionWords} caption words; nothing original to build an article from ` });
  const sh = shingles(text, 5);
  // Containment, not Jaccard: a trimmed re-cut of a longer video is still the same content.
  const dup = sh.size >= 10 ? ctx.priorTexts.filter((p) => p.id !== item.id).map((p) => ({ id: p.id, j: containment(sh, shingles(p.text, 5)) })).sort((a, b) => b.j - a.j)[0] : undefined;
  if (dup && dup.j >= 0.8) rules.push({ rule: "NEAR_DUPLICATE_SOURCE", effect: "SKIP", detail: `${Math.round(dup.j * 100)}% of this video's text is already in ${dup.id} (re-post or re-cut of the same video)` });
  if (!s.primaryTopic) rules.push({ rule: "OFF_TOPIC", effect: "SKIP", detail: "no match against the client's service taxonomy" });
  for (const c of s.claims) {
    if (c.regulated) rules.push({ rule: "REGULATED_CLAIM", effect: "REVIEW", detail: `"${c.text}" (${c.kind}) needs qualified review before anything is published` });
    else if (c.kind === "guarantee" || c.kind === "superlative") rules.push({ rule: "UNSUPPORTED_CLAIM", effect: "REVIEW", detail: `"${c.text}" is a ${c.kind} claim the business facts don't support` });
    else if (c.kind === "schedule" && !scheduleClaimSupported(c.text, client)) rules.push({ rule: "FACT_CONFLICT", effect: "REVIEW", detail: `"${c.text}" doesn't match the published schedule` });
    else if (c.kind === "price" && !priceClaimSupported(c.text, client)) rules.push({ rule: "FACT_CONFLICT", effect: "REVIEW", detail: `price "${c.text}" isn't in the business facts` });
    else if (c.kind === "credential" || c.kind === "number") rules.push({ rule: "UNVERIFIED_DETAIL", effect: "INFO", detail: `"${c.text}" will be omitted from generated copy unless verified` });
  }
  const infoFacet = s.primaryFacet ? FACETS.find((f) => f.id === s.primaryFacet)?.informational ?? false : false;
  const gbpCandidate = !!s.primaryTopic && (s.event.isEvent || s.facets.includes("offer") || (s.educationalDensity >= 0.45 && spokenWords >= 40));
  if (s.event.isEvent && s.educationalDensity < 0.35)
    rules.push({ rule: "TIME_SENSITIVE_EVENT", effect: "SKIP", detail: "time-sensitive announcement, held out of evergreen articles" });
  if (s.promotional) rules.push({ rule: "PROMOTIONAL_ONLY", effect: "SKIP", detail: "mostly promotion with little information a searcher could use" });

  // ── Coverage vs existing site ────────────────────────────────
  const probe = `${s.primaryTopic ?? ""} ${s.primaryFacet ?? ""} ${s.keyPoints.join(" ")} ${s.questions.join(" ")} ${item.caption ?? ""}`;
  const matches = site.match(probe, 3);
  const best = matches[0];
  const topicTok = tokens(s.primaryTopic ?? "");
  const bestOnTopic = best && topicTok.some((t) => tokens(`${best.page.url} ${best.page.title}`).includes(t));
  const novelty = best ? (() => { const pt = new Set(tokens(best.page.text + " " + best.page.description)); const kt = tokens(s.keyPoints.join(" ")); return kt.length ? kt.filter((t) => !pt.has(t)).length / kt.length : 0; })() : 1;
  // A page on the same topic means enrich it or add a new angle that links to it, chosen with Search Console data when there is some.
  const placement = best && bestOnTopic && best.similarity >= q.updateSimilarity
    ? choosePlacement({ page: best.page, similarity: best.similarity, novelty, angleDiffers: distinctAngle(s.primaryFacet, infoFacet, best.page), search: pageSearchStats(ctx.db, client.config.id, best.page.url), duplicateSimilarity: q.duplicateSimilarity })
    : null;
  if (placement?.decision === "SKIP" || (!placement && best && best.similarity >= q.duplicateSimilarity && novelty < 0.1))
    rules.push({ rule: "DUPLICATE_TOPIC", effect: "SKIP", detail: placement?.reason ?? `${best!.page.url} already says everything in this video (similarity ${best!.similarity.toFixed(2)}, nothing new to add)` });

  // ── Demand (offline evidence only: Search Console + keyword exports) ──
  const label = client.config.taxonomy.find((c) => c.id === s.primaryTopic)?.label.toLowerCase() ?? "";
  const ev: Evidence[] = [];
  if (label) {
    const lt = tokens(label);
    for (const r of gscQueries(ctx.db, client.config.id)) if (lt.every((t) => tokens(r.query).includes(t))) ev.push({ source: "gsc", query: r.query, metric: { type: "gsc_impressions", value: r.impressions, provider: "gsc" } });
    for (const r of loadKeywordExportsCached(client)) if (lt.every((t) => tokens(r.keyword).includes(t)) && r.volume) ev.push({ source: "keyword_export", query: r.keyword, metric: { type: "volume_estimate", value: Math.min(r.volume, 2000), provider: r.provider } });
  }

  // ── Scores ───────────────────────────────────────────────────
  const cluster = client.config.taxonomy.find((c) => c.id === s.primaryTopic);
  const unsupported = s.claims.filter((c) => c.regulated || ["guarantee", "superlative"].includes(c.kind)).length;
  const breakdown: ScoreBreakdown = {
    searchIntent: clamp(20 + (infoFacet ? 35 : 0) + Math.min(25, s.questions.length * 8) + Math.min(20, s.keyPoints.length * 3)),
    businessRelevance: clamp((cluster?.commercial ?? 0) * 70 + (s.topics.length > 1 ? 10 : 0) + (s.people.length ? 10 : 0) + (cluster?.hubUrl && site.exists(cluster.hubUrl) ? 10 : 0)),
    commercialPotential: clamp(s.commercialIntent * 100),
    originalExpertise: clamp(s.educationalDensity * 70 + Math.min(30, s.expertiseMarkers.length * 5)),
    demandSignals: demandScoreFor(ev),
    coverageGap: clamp(best ? (best.similarity >= q.updateSimilarity ? 30 + novelty * 60 : 100 - best.similarity * 100) : 100),
    geoRelevance: s.location.local ? 100 : 50,
    contentQuality: clamp((spokenWords >= 250 ? 85 : spokenWords >= 120 ? 65 : spokenWords >= 60 ? 45 : 20) + (item.transcriptSource && item.transcriptSource !== "none" ? 10 : 0) + (s.language === "mixed" ? -10 : 0)),
    evidence: clamp(100 - unsupported * 35),
  };
  const w = q.weights;
  const score = Math.round(Object.entries(breakdown).reduce((n, [k, v]) => n + v * (w[k] ?? 0), 0) * 10) / 10;
  let method: Qualification["method"] = "deterministic";

  // ── Decision ─────────────────────────────────────────────────
  let decision: Decision;
  let targetUrl: string | null = null;
  // Content-level skips win over REVIEW: there's no point asking a human to clear claims in a video we wouldn't use anyway.
  const contentSkip = rules.some((r) => ["INSUFFICIENT_CONTENT", "NEAR_DUPLICATE_SOURCE", "OFF_TOPIC"].includes(r.rule));
  const thin = spokenWords < 110 && s.keyPoints.length < 4;
  if (contentSkip) { decision = "SKIP"; reasons.push(rules.filter((r) => r.effect === "SKIP").map((r) => r.detail).join("; ")); if (rules.some((r) => r.effect === "REVIEW")) reasons.push("It also contains claims that would have needed review."); }
  else if (rules.some((r) => r.effect === "REVIEW")) { decision = "REVIEW"; reasons.push("Contains claims that need a human before publishing."); }
  else if (rules.some((r) => r.effect === "SKIP")) { decision = "SKIP"; reasons.push(rules.filter((r) => r.effect === "SKIP").map((r) => r.detail).join("; ")); }
  else if (score < q.skipBelow) { decision = "SKIP"; reasons.push(`Score ${score} is below the ${q.skipBelow} threshold: ${weakest(breakdown)}.`); }
  else if (placement && placement.decision !== "SKIP" && !(placement.decision === "CREATE" && thin)) {
    decision = placement.decision; targetUrl = placement.targetUrl;
    reasons.push(placement.reason);
  } else if (thin) {
    decision = "SKIP";
    reasons.push(`Useful but thin (${spokenWords} words, ${s.keyPoints.length} instructional points): not enough for a standalone article. Held for weekly clustering with related videos.`);
  } else { decision = "CREATE"; reasons.push(`No existing page covers "${s.primaryTopic}/${s.primaryFacet}" well (best match ${best ? `${best.page.url} at ${best.similarity.toFixed(2)}` : "none"}).`); }

  // Cheap-model second opinion only for borderline CREATE/SKIP calls, and only when a model is available.
  if ((decision === "CREATE" || (decision === "SKIP" && !rules.some((r) => r.effect === "SKIP"))) && Math.abs(score - q.skipBelow) <= q.llmBorderlineBand && ctx.llm?.available("classify", item.contentHash.slice(0, 16))) {
    const res = await ctx.llm.complete({
      task: "classify", key: item.contentHash.slice(0, 16), model: client.config.models.classify.model, maxTokens: 300, subjectId: item.id, schema: ClassifySchema,
      system: "You decide if a short business video transcript contains enough original, useful information to justify a search-focused website article. Answer CREATE only if a searcher would learn something specific from it. Otherwise SKIP.",
      user: `Business: ${client.config.name}\nTopic: ${s.primaryTopic}/${s.primaryFacet}\nTranscript:\n${(item.transcript ?? "").slice(0, 3000)}\nCaption: ${item.caption ?? ""}`,
    });
    method = "deterministic+llm";
    if (res.data.decision !== decision) { reasons.push(`Borderline score; classifier says ${res.data.decision}: ${res.data.reason}`); decision = res.data.decision; }
  }
  if (decision !== "REVIEW" && decision !== "SKIP" && !infoFacet && s.primaryFacet && !["offer", "story"].includes(s.primaryFacet)) reasons.push(`Primary angle is "${s.primaryFacet}".`);


  return { contentId: item.id, decision, score, clusterKey: clusterKeyFor(s), targetUrl, breakdown, reasons, rules, method, gbpCandidate };
}

function containment(a: Set<string>, b: Set<string>) {
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n / Math.min(a.size, b.size);
}

function weakest(b: ScoreBreakdown) {
  return Object.entries(b).sort((x, y) => x[1] - y[1]).slice(0, 2).map(([k, v]) => `${k} ${Math.round(v)}`).join(", ");
}

const exportCache = new Map<string, ReturnType<typeof loadKeywordExports>>();
function loadKeywordExportsCached(client: Client) {
  if (!exportCache.has(client.config.id)) exportCache.set(client.config.id, loadKeywordExports(client));
  return exportCache.get(client.config.id)!;
}

export function saveQualification(db: DB, clientId: string, q: Qualification) {
  db.prepare(`INSERT INTO qualifications (content_id, client_id, decision, score, cluster_key, target_url, breakdown_json, reasons_json, rules_json, method, gbp_candidate, decided_at, review_status)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(content_id) DO UPDATE SET decision=excluded.decision, score=excluded.score, cluster_key=excluded.cluster_key, target_url=excluded.target_url,
    breakdown_json=excluded.breakdown_json, reasons_json=excluded.reasons_json, rules_json=excluded.rules_json, method=excluded.method, gbp_candidate=excluded.gbp_candidate, decided_at=excluded.decided_at, review_status=excluded.review_status`)
    .run(q.contentId, clientId, q.decision, q.score, q.clusterKey, q.targetUrl, JSON.stringify(q.breakdown), JSON.stringify(q.reasons), JSON.stringify(q.rules), q.method, q.gbpCandidate ? 1 : 0, nowIso(), q.decision === "REVIEW" ? "pending" : null);
}
