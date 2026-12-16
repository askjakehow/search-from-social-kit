import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DB } from "./db/index.js";
import type { Client } from "./config/index.js";
import { analyzeReadability } from "./readability/index.js";
import { normalizeText, splitSentences, STOPWORDS, nowIso } from "./util/index.js";

/**
 * Measures a client's voice from their own transcripts (deterministic): sentence
 * length, reading grade, pronoun stance, and recurring phrases. Merged into
 * brand-voice.json as `measured` so generation prompts carry real numbers.
 */
export function buildVoiceProfile(db: DB, client: Client) {
  const texts = (db.prepare("SELECT transcript FROM content_items WHERE client_id=? AND transcript IS NOT NULL AND length(transcript) > 200").all(client.config.id) as { transcript: string }[]).map((r) => r.transcript);
  if (!texts.length) return { updated: false, reason: "no transcripts yet" };
  const all = texts.join("\n\n");
  const sents = splitSentences(all);
  const words = normalizeText(all).split(" ").filter(Boolean);
  const count = (re: RegExp) => (all.match(re) ?? []).length;
  const grams = new Map<string, number>();
  for (const t of texts) {
    const w = normalizeText(t).split(" ");
    for (let i = 0; i + 3 <= w.length; i++) { const g = w.slice(i, i + 3); if (g.filter((x) => !STOPWORDS.has(x)).length >= 1) grams.set(g.join(" "), (grams.get(g.join(" ")) ?? 0) + 1); }
  }
  const r = analyzeReadability(all);
  const measured = {
    samples: texts.length, measuredAt: nowIso(),
    avgSentenceWords: Math.round((words.length / Math.max(1, sents.length)) * 10) / 10,
    readingGrade: r.fleschKincaidGrade,
    secondPersonPer100Words: Math.round((count(/\byou(r|'re|'ll)?\b/gi) / words.length) * 1000) / 10,
    firstPersonPer100Words: Math.round((count(/\b(i|i'm|i've|my|we|our)\b/gi) / words.length) * 1000) / 10,
    imperativeShare: Math.round((sents.filter((s) => /^(keep|try|look|think|count|practice|step|start|don't|let|bring|pick|listen)\b/i.test(s)).length / Math.max(1, sents.length)) * 100) / 100,
    signaturePhrases: [...grams].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([g]) => g),
  };
  const voice = { ...client.voice, measured };
  if (client.config.voiceFile) writeFileSync(join(client.dir, client.config.voiceFile), JSON.stringify(voice, null, 2) + "\n");
  client.voice = voice;
  return { updated: true, measured };
}
