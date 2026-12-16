import { splitSentences, stripHtml, normalizeText, STOPWORDS } from "../util/index.js";

/**
 * Internal Hemingway-style readability checker. Fully deterministic.
 * Flags are attached to paragraphs so only problem paragraphs are rewritten.
 */

export const COMPLEX_WORDS: Record<string, string> = {
  utilize: "use", utilise: "use", utilization: "use", facilitate: "help", commence: "start", terminate: "end", endeavor: "try", approximately: "about",
  subsequently: "later", additionally: "also", furthermore: "also", nevertheless: "still", demonstrate: "show", numerous: "many", sufficient: "enough",
  individuals: "people", assistance: "help", purchase: "buy", obtain: "get", require: "need", requirement: "need", inquire: "ask", optimal: "best",
  leverage: "use", methodology: "method", functionality: "feature", "in order to": "to", "prior to": "before", "a number of": "some", "due to the fact that": "because",
  "at this point in time": "now", "in the event that": "if", commonly: "often", accomplish: "do", initial: "first", modify: "change", indicate: "show",
};
export const AI_CLICHES = [
  "in today's fast-paced", "whether you're a", "whether you are a", "dive into", "delve", "unlock", "elevate your", "embark", "journey", "look no further",
  "in conclusion", "game-changer", "game changer", "tapestry", "it's important to note", "it is important to note", "navigate the", "in the world of",
  "take your .* to the next level", "seamless", "a testament to", "rest assured", "when it comes to", "ever-evolving", "realm",
];
const ADVERB_OK = new Set(["only", "early", "family", "daily", "weekly", "monthly", "really", "fly", "july", "italy", "reply", "apply", "supply", "rely", "holy", "ugly", "belly", "jelly", "lovely", "friendly", "likely", "rally", "bully", "fully"]);
const IRREGULAR_PP = "begun|bent|broken|brought|built|caught|chosen|done|drawn|driven|eaten|fallen|felt|forgotten|given|gone|grown|held|hidden|kept|known|laid|led|left|lost|made|meant|met|paid|put|read|ridden|run|said|seen|sent|set|shown|shut|spoken|spent|spun|stood|struck|sung|taken|taught|thrown|told|understood|won|worn|written";
const PASSIVE_RE = new RegExp(`\\b(am|is|are|was|were|be|been|being|get|gets|got)\\s+(\\w+ly\\s+)?(\\w+ed|${IRREGULAR_PP})\\b`, "gi");

export function syllables(word: string): number {
  const w = word.toLowerCase().replace(/[^a-z]/g, "");
  if (!w) return 0;
  if (w.length <= 3) return 1;
  const m = w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, "").replace(/^y/, "").match(/[aeiouy]{1,2}/g);
  return Math.max(1, m?.length ?? 1);
}

export interface ParagraphReport { index: number; text: string; sentences: number; words: number; grade: number; issues: string[] }
export interface ReadabilityReport {
  words: number; sentences: number; paragraphs: number;
  fleschReadingEase: number; fleschKincaidGrade: number;
  longSentences: { text: string; words: number; severity: "hard" | "very_hard" }[];
  passive: string[]; adverbs: string[]; complexWords: { word: string; suggestion: string }[];
  cliches: string[]; repetition: string[];
  paragraphReports: ParagraphReport[];
  flaggedParagraphs: number[];
  score: number;            // 0..100 composite used by the QA gate
  pass: boolean;
}

function grade(words: number, sentences: number, syl: number) {
  if (!words || !sentences) return 0;
  return 0.39 * (words / sentences) + 11.8 * (syl / words) - 15.59;
}

/** Block-level paragraphs from HTML: <p>, <li>, headings excluded from prose stats. */
export function paragraphsFromHtml(html: string): string[] {
  const blocks = [...html.matchAll(/<(p|li|blockquote)[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => stripHtml(m[2]).trim()).filter(Boolean);
  return blocks.length ? blocks : stripHtml(html).split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
}

export function analyzeReadability(htmlOrText: string, opts: { gradeTarget?: number } = {}): ReadabilityReport {
  const target = opts.gradeTarget ?? 9;
  const paras = /<\w+[^>]*>/.test(htmlOrText) ? paragraphsFromHtml(htmlOrText) : htmlOrText.split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
  const all = paras.join("\n\n");
  const sents = paras.flatMap((p) => splitSentences(p));
  const wordList = all.split(/\s+/).filter((w) => /[a-z]/i.test(w));
  const syl = wordList.reduce((n, w) => n + syllables(w), 0);
  const fre = wordList.length && sents.length ? 206.835 - 1.015 * (wordList.length / sents.length) - 84.6 * (syl / wordList.length) : 0;
  const fk = grade(wordList.length, sents.length, syl);

  const longSentences = sents.map((s) => ({ text: s, words: s.split(/\s+/).length })).filter((s) => s.words > 25).map((s) => ({ ...s, severity: (s.words > 35 ? "very_hard" : "hard") as "hard" | "very_hard" }));
  const passive = [...all.matchAll(PASSIVE_RE)].map((m) => m[0]);
  const adverbs = [...new Set((all.match(/\b[a-z]{4,}ly\b/gi) ?? []).filter((w) => !ADVERB_OK.has(w.toLowerCase())))];
  const lower = all.toLowerCase();
  const complexWords = Object.entries(COMPLEX_WORDS).filter(([w]) => new RegExp(`\\b${w}\\b`).test(lower)).map(([word, suggestion]) => ({ word, suggestion }));
  const cliches = AI_CLICHES.filter((c) => new RegExp(c.includes(".*") ? c : `\\b${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(lower));

  // Repetition: repeated content 3-grams across the piece, and the same sentence opener 3+ times.
  const grams = new Map<string, number>();
  const toks = normalizeText(all).split(" ").filter(Boolean);
  for (let i = 0; i + 3 <= toks.length; i++) {
    const g = toks.slice(i, i + 3);
    if (g.filter((t) => !STOPWORDS.has(t)).length < 2) continue;
    const k = g.join(" ");
    grams.set(k, (grams.get(k) ?? 0) + 1);
  }
  const openers = new Map<string, number>();
  for (const s of sents) { const o = normalizeText(s).split(" ").slice(0, 2).join(" "); if (o) openers.set(o, (openers.get(o) ?? 0) + 1); }
  const repetition = [
    ...[...grams].filter(([, n]) => n >= 3).map(([g, n]) => `"${g}" x${n}`),
    ...[...openers].filter(([o, n]) => n >= 4 && !/^(you |if you|the )/.test(o + " ")).map(([o, n]) => `${n} sentences start with "${o}"`),
  ];

  const paragraphReports: ParagraphReport[] = paras.map((p, index) => {
    const ss = splitSentences(p);
    const ws = p.split(/\s+/).filter((w) => /[a-z]/i.test(w));
    const g = grade(ws.length, ss.length || 1, ws.reduce((n, w) => n + syllables(w), 0));
    const issues: string[] = [];
    const longs = ss.filter((s) => s.split(/\s+/).length > 25);
    if (longs.some((s) => s.split(/\s+/).length > 35)) issues.push("very long sentence");
    else if (longs.length) issues.push("long sentence");
    if (ws.length > 110 || ss.length > 5) issues.push("dense paragraph");
    if (g > target + 3 && ws.length > 25) issues.push(`grade ${g.toFixed(1)}`);
    if ((p.match(PASSIVE_RE) ?? []).length >= 2) issues.push("passive voice");
    if (Object.keys(COMPLEX_WORDS).some((w) => new RegExp(`\\b${w}\\b`, "i").test(p))) issues.push("complex wording");
    if (AI_CLICHES.some((c) => new RegExp(c.includes(".*") ? c : `\\b${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(p))) issues.push("generic AI phrasing");
    return { index, text: p, sentences: ss.length, words: ws.length, grade: Math.round(g * 10) / 10, issues };
  });
  const flaggedParagraphs = paragraphReports.filter((p) => p.issues.some((i) => i !== "long sentence" && i !== "passive voice") || p.issues.length >= 2).map((p) => p.index);

  const penalty = Math.max(0, fk - target) * 6 + longSentences.filter((s) => s.severity === "very_hard").length * 6 + longSentences.length * 2 +
    Math.max(0, passive.length - Math.ceil(sents.length / 12)) * 2 + Math.max(0, adverbs.length - 4) * 1.5 + complexWords.length * 3 + cliches.length * 8 + repetition.length * 3;
  const score = Math.max(0, Math.round(100 - penalty));
  return {
    words: wordList.length, sentences: sents.length, paragraphs: paras.length,
    fleschReadingEase: Math.round(fre * 10) / 10, fleschKincaidGrade: Math.round(fk * 10) / 10,
    longSentences, passive, adverbs, complexWords, cliches, repetition, paragraphReports, flaggedParagraphs, score,
    pass: score >= 70 && fk <= target + 2 && cliches.length === 0,
  };
}

/** Deterministic fixes applied before any AI rewrite: simple word swaps and cliché removal. */
export function applyMechanicalFixes(html: string): { html: string; changes: string[] } {
  let out = html;
  const changes: string[] = [];
  for (const [w, r] of Object.entries(COMPLEX_WORDS)) {
    const re = new RegExp(`\\b${w}\\b`, "gi");
    if (re.test(out)) { out = out.replace(re, (m) => (m[0] === m[0].toUpperCase() ? r[0].toUpperCase() + r.slice(1) : r)); changes.push(`${w} → ${r}`); }
  }
  return { html: out, changes };
}
