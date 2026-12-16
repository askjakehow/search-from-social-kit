import type { Client, ClusterDef } from "../config/index.js";
import type { Claim, ContentItem, Signals } from "../types.js";
import { normalizeText, splitSentences } from "../util/index.js";

/**
 * Deterministic content intelligence. Everything here is regex/lexicon work:
 * zero AI calls. It turns a transcript + caption into the signals the
 * qualification engine scores.
 */

/** weight < 1 for generic facets so a specific angle ("mistakes", "vs") wins over incidental words like "beginner". */
export const FACETS: { id: string; re: RegExp; informational: boolean; weight?: number }[] = [
  { id: "mistakes", re: /\b(mistakes?|wrong|avoid|stop doing|common errors?|bad habits?)\b/i, informational: true, weight: 1.5 },
  { id: "comparison", re: /\b(vs\.?|versus|difference between|compared to|which is (easier|better))\b/i, informational: true },
  { id: "basics", re: /\b(basics?|beginners?|first time|getting started|how to start|fundamentals?)\b/i, informational: true, weight: 0.4 },
  { id: "technique", re: /\b(technique|method|process|temperature|grind|measure|brew|roast|adjust|repair|maintain)\b/i, informational: true, weight: 0.6 },
  { id: "faq", re: /\b(do i need|what should|how long|is it hard|how often should|why does|can i use)\b/i, informational: true },
  { id: "history", re: /\b(history|origins?|came from|traditional)\b/i, informational: true },
  { id: "event", re: /\b(this weekend|tonight|workshop|doors open|tickets?|see you there)\b/i, informational: false },
  { id: "offer", re: /\b(free trial|discount|promo|% off|sign up now|book today|special offer|limited spots)\b/i, informational: false },
  { id: "story", re: /\b(my name is|i started|grew up|years ago|my story)\b/i, informational: false },
];

const QUESTION_START = /^(how|what|why|when|where|which|who|do|does|can|should|is|are|will)\b/i;
const INSTRUCTION = /\b(keep|make sure|try|don'?t|do not|start (with|by)|focus on|think of|imagine|practice|remember|instead|you want to|you need to|step|shift|bend|relax|count)\b/i;
const EXAMPLE = /\b(for example|for instance|like when|i (see|tell) (students|beginners|people)|most (beginners|students|people)|a lot of (beginners|students|people)|every (class|week))\b/i;
const TECH_TERMS = /\b(temperature|grind|ratio|bloom|filter|roast|extraction|water|measurement|maintenance|calibration|process|repair|storage)\b/gi;
const ORDINAL_LIST = /\b(first|second|third|fourth|fifth|number (one|two|three|1|2|3)|step (one|two|three|1|2|3)|tip (one|two|three|1|2|3)|mistake (number )?(one|two|three|1|2|3))\b/gi;
const PROMO = /\b(sign up|book (now|today|your)|link in bio|dm us|call us|limited spots|don'?t miss|come (join|through)|see you there|tag a friend)\b/gi;
const SPANISH = /\b(que|para|clase|baile|bailar|pareja|los|las|el|ella|nosotros|vamos|ritmo|aprende|hoy)\b/gi;

const CLAIM_PATTERNS: { kind: Claim["kind"]; re: RegExp; regulated?: boolean }[] = [
  { kind: "price", re: /\$\s?\d+(\.\d{2})?(\s?(\/|per)\s?(month|class|person|hour|mo))?/gi },
  { kind: "schedule", re: /\b(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(day|days|nesday|rsday|urday|sday)?s?\b[^.?!]{0,40}?\b\d{1,2}(:\d{2})?\s?(am|pm)\b/gi },
  { kind: "superlative", re: /\b(the best|#1|number one|top[- ]rated|award[- ]winning|most popular)\b(?:[ ,]+[^\s.?!,]+){0,4}|\bbest in (town|the city)\b/gi },
  { kind: "guarantee", re: /\b(guarantee[ds]?|guaranteed|promise you(?:'ll)?|100% (?:sure|results))\b(?:[ ,]+[^\s.?!,]+){0,5}/gi },
  { kind: "health", re: /\b(burn(s)? (\d+ )?calories|lose weight|weight loss|cures?|therapy|therapeutic|heal(s|ing)?|injur(y|ies) prevention|prevents? injur|back pain|arthritis|anxiety|depression|lowers? blood pressure)\b(?:[ ,]+[^\s.?!,]+){0,4}/gi, regulated: true },
  { kind: "legal", re: /\b(liabilit(y|ies)|waiver|lawsuit|legally)\b(?:[ ,]+[^\s.?!,]+){0,4}/gi, regulated: true },
  { kind: "financial", re: /\b(tax[- ]deductible|investment returns?|financing|interest[- ]free)\b(?:[ ,]+[^\s.?!,]+){0,4}/gi, regulated: true },
  { kind: "credential", re: /\b(certified|champion(ship)?|world champion|award|accredited|licensed)\b(?:[ ,]+[^\s.?!,]+){0,5}/gi },
  { kind: "history", re: /\b(since (19|20)\d{2}|founded in (19|20)\d{2}|\d+ years (of experience|teaching|working))\b/gi },
  { kind: "number", re: /\b\d{1,3}(,\d{3})*\s?(%|percent|customers|people|members)\b/gi },
];

export function matchTopics(text: string, taxonomy: ClusterDef[]): { id: string; hits: number }[] {
  const t = ` ${normalizeText(text)} `;
  return taxonomy
    .map((c) => ({ id: c.id, hits: c.keywords.reduce((n, k) => n + (t.split(` ${normalizeText(k)} `).length - 1), 0) }))
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits);
}

export function extractClaims(text: string): Claim[] {
  const out: Claim[] = [];
  const seen = new Set<string>();
  for (const p of CLAIM_PATTERNS) {
    for (const m of text.matchAll(p.re)) {
      const t = m[0].trim();
      const key = `${p.kind}:${t.toLowerCase()}`;
      if (!seen.has(key)) { seen.add(key); out.push({ kind: p.kind, text: t, regulated: !!p.regulated }); }
    }
  }
  return out;
}

export function extractSignals(item: ContentItem, client: Client): Signals {
  const spoken = [item.transcript, item.onScreenText].filter(Boolean).join(" ");
  const all = [item.title, item.caption, spoken].filter(Boolean).join(". ");
  const sentences = splitSentences(spoken || item.caption || "");
  const words = normalizeText(spoken).split(" ").filter(Boolean);
  const wordCount = words.length;

  const topicHits = matchTopics(all, client.config.taxonomy);
  const headline = [item.title, item.caption].filter(Boolean).join(". ");
  const count = (re: RegExp, t: string) => (t.match(new RegExp(re.source, "gi")) ?? []).length;
  // Title/caption hits count 3x: that's how the creator framed the video.
  const facetHits = FACETS.map((f) => ({ id: f.id, n: (count(f.re, spoken) + 3 * count(f.re, headline)) * (f.weight ?? 1) })).filter((f) => f.n > 0).sort((a, b) => b.n - a.n);
  const informational = (id: string) => FACETS.find((x) => x.id === id)!.informational;
  const infoFacet = facetHits.find((f) => informational(f.id));
  const primaryFacet = infoFacet?.id ?? facetHits[0]?.id ?? null;

  const questions = sentences.filter((s) => s.endsWith("?") || QUESTION_START.test(s)).slice(0, 8);
  const keyPoints = sentences.filter((s) => INSTRUCTION.test(s) && s.split(" ").length >= 6).slice(0, 12);
  const examples = sentences.filter((s) => EXAMPLE.test(s)).slice(0, 6);
  const techTerms = [...new Set((spoken.match(TECH_TERMS) ?? []).map((t) => t.toLowerCase()))];
  const ordinals = (spoken.match(ORDINAL_LIST) ?? []).length;
  const expertiseMarkers = [
    ...techTerms.map((t) => `term:${t}`),
    ...(ordinals >= 2 ? [`structured list (${ordinals} ordinal markers)`] : []),
    ...(/\bbecause\b|\bthe reason\b|\bso that\b/i.test(spoken) ? ["explains why"] : []),
    ...(examples.length ? ["concrete examples"] : []),
  ];

  const areaHits = client.config.location.areas.filter((a) => new RegExp(`\\b${a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(all));
  const claims = extractClaims(all);
  const eventDates = [...all.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.? \d{1,2}(st|nd|rd|th)?\b|\b(this|next) (friday|saturday|sunday|weekend|week)\b|\btonight\b/gi)].map((m) => m[0]);
  const isEvent = facetHits.some((f) => f.id === "event");
  const promoCount = (all.match(PROMO) ?? []).length;
  const instructionalRatio = sentences.length ? keyPoints.length / sentences.length : 0;
  const educationalDensity = Math.min(1, instructionalRatio * 1.2 + Math.min(techTerms.length, 6) / 12 + (ordinals >= 2 ? 0.15 : 0) + (examples.length ? 0.1 : 0) - (wordCount < 40 ? 0.3 : 0));
  const topCluster = client.config.taxonomy.find((c) => c.id === topicHits[0]?.id);
  const commercialIntent = Math.min(1, (topCluster?.commercial ?? 0) * 0.6 + (areaHits.length ? 0.2 : 0) + (facetHits.some((f) => ["offer", "faq", "basics"].includes(f.id)) ? 0.2 : 0));
  const people = client.facts.people.filter((p) => p.aliases.some((a) => new RegExp(`\\b${a}\\b`).test(all))).map((p) => p.name);
  const es = (all.match(SPANISH) ?? []).length / Math.max(1, words.length);

  return {
    wordCount,
    topics: topicHits.map((t) => t.id),
    primaryTopic: topicHits[0]?.id ?? null,
    facets: facetHits.map((f) => f.id),
    primaryFacet,
    questions,
    expertiseMarkers,
    examples,
    keyPoints,
    location: { local: areaHits.length > 0, places: areaHits },
    claims,
    event: { isEvent, dates: [...new Set(eventDates)], timeSensitive: isEvent && (eventDates.length > 0 || /\b(this|next|tonight)\b/i.test(all)) },
    promotional: promoCount >= 2 && educationalDensity < 0.35,
    educationalDensity: Math.max(0, Math.round(educationalDensity * 100) / 100),
    commercialIntent: Math.round(commercialIntent * 100) / 100,
    people,
    language: es > 0.12 ? (es > 0.25 ? "es" : "mixed") : "en",
  };
}

/** Cluster key: topic + facet. Items sharing a key address the same search intent and get combined. */
export function clusterKeyFor(s: Signals): string | null {
  if (!s.primaryTopic) return null;
  return `${s.primaryTopic}:${s.primaryFacet ?? "general"}`;
}
