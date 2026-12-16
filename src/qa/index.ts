import type { Client } from "../config/index.js";
import type { ArticleDraft, ContentItem, Opportunity } from "../types.js";
import { SiteIndex } from "../research/index.js";
import { analyzeReadability, type ReadabilityReport } from "../readability/index.js";
import { extractClaims } from "../intel/index.js";
import { priceClaimSupported, scheduleClaimSupported } from "../qualify/index.js";
import { safeArticleHtml } from "../util/html.js";
import { normalizeText, shingles, jaccard, splitSentences, stripHtml, tokens, STOPWORDS } from "../util/index.js";

export type CheckStatus = "pass" | "warn" | "fail";
export interface QaCheck { id: string; label: string; status: CheckStatus; detail: string }
export interface QaReport { checks: QaCheck[]; pass: boolean; risk: "low" | "medium" | "high"; requiresQualifiedReview: boolean; readability: ReadabilityReport }

const REGULATED = /\b(burn(s)? (\d+ )?calories|lose weight|weight loss|cure|therap(y|eutic)|heal|injur(y|ies)|arthritis|anxiety|depression|blood pressure|doctor|medical|legal advice|tax|invest)/i;

/**
 * Final quality gate. Deterministic: every check is code, so a failure always
 * comes with a specific reason. Nothing reaches a publishing adapter with a
 * failing check; warnings force human approval.
 */
export function runQa(client: Client, draft: ArticleDraft, opp: Opportunity, sources: ContentItem[], site: SiteIndex, opts: { action: "create" | "update"; existingSlugs?: Set<string> } = { action: "create" }): QaReport {
  const rules = client.config.publishing.rules;
  const checks: QaCheck[] = [];
  const add = (id: string, label: string, status: CheckStatus, detail: string) => checks.push({ id, label, status, detail });
  const body = stripHtml(draft.bodyHtml);
  add("html", "Safe article HTML", safeArticleHtml(draft.bodyHtml) ? "pass" : "fail", "Only plain article tags and safe link URLs are accepted");
  const bodyLower = normalizeText(body);
  const sourceText = sources.map((s) => [s.title, s.caption, s.transcript, s.onScreenText].filter(Boolean).join(" ")).join(" ");
  const sourceNorm = normalizeText(sourceText);
  const factsText = normalizeText(JSON.stringify(client.facts));

  // 1. Search intent
  const kwTok = tokens(opp.primaryKeyword).filter((t) => !tokens(`${client.config.location.city} near me`).includes(t));
  const head = tokens(`${draft.title} ${draft.h1} ${body.split(/\s+/).slice(0, 120).join(" ")}`);
  const coverage = kwTok.length ? kwTok.filter((t) => head.includes(t)).length / kwTok.length : 1;
  const h2s = [...draft.bodyHtml.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/gi)].map((m) => stripHtml(m[1]));
  if (opts.action === "create") add("intent", "Answers the target search intent", coverage >= 0.75 && h2s.length >= 2 ? "pass" : coverage >= 0.5 ? "warn" : "fail",
    `primary query "${opp.primaryKeyword}": ${Math.round(coverage * 100)}% of its terms in title/H1/opening; ${h2s.length} sections`);
  else add("intent", "Section serves the page's intent", coverage >= 0.5 ? "pass" : "warn", `${Math.round(coverage * 100)}% of query terms present in new section`);

  // 2. Claims supported (extracted from the article itself, not just the model's own claim list)
  const found = extractClaims(body);
  const unsupported: string[] = [];
  for (const c of found) {
    if (c.kind === "schedule" && !scheduleClaimSupported(c.text, client)) unsupported.push(`schedule "${c.text}"`);
    else if (c.kind === "price" && !priceClaimSupported(c.text, client)) unsupported.push(`price "${c.text}"`);
    else if (["superlative", "guarantee", "credential", "number"].includes(c.kind) && !sourceNorm.includes(normalizeText(c.text)) && !factsText.includes(normalizeText(c.text))) unsupported.push(`${c.kind} "${c.text}"`);
    else if (c.kind === "history" && !factsText.includes(normalizeText(c.text).replace(/\D/g, "").slice(0, 4))) unsupported.push(`history "${c.text}"`);
  }
  const badSupport = draft.claims.filter((c) => c.support.startsWith("source:") && !sources.some((s) => c.support.includes(s.id)));
  add("claims", "Claims are supported", unsupported.length || badSupport.length ? "fail" : "pass",
    unsupported.length || badSupport.length ? [...unsupported, ...badSupport.map((c) => `"${c.text}" cites an unknown source`)].join("; ") : `${found.length} checkable claims found, all backed by source or business facts; ${draft.claims.length} claims declared`);

  // 3. People named must exist in facts or the source
  // "Firstname Lastname" pairs in prose (headings are title-cased, so they are skipped; "At My", "When You" are not names).
  const proseText = [...draft.bodyHtml.matchAll(/<(p|li)[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => stripHtml(m[2])).join("\n");
  const names = [...new Set((proseText.match(/\b[A-Z][a-z]+ [A-Z][a-z]+\b/g) ?? []))].filter((n) => !STOPWORDS.has(n.split(" ")[0].toLowerCase()));
  const knownPeople = client.facts.people.flatMap((p) => [p.name, ...p.aliases]);
  // Business offer names can resemble personal names.
  const businessText = [...client.facts.schedule.map((s) => s.class), ...client.facts.offers.map((o) => o.text), ...client.config.taxonomy.map((c) => c.label)].join(" | ");
  const unknownNames = names.filter((n) => !knownPeople.some((k) => n.includes(k)) && !sourceText.includes(n) && !client.facts.generalKnowledge.join(" ").includes(n) && !businessText.includes(n));
  add("people", "No invented people or attributions", unknownNames.length ? "warn" : "pass", unknownNames.length ? `names not in facts or source: ${unknownNames.join(", ")}` : "all named people are in the business facts or the source");

  // 4. Source represented accurately: quotes must be verbatim; key points must be carried over
  // Quotes are paired within a block so a stray quote mark in a heading can't pair with one in the next paragraph.
  // A quote attributed to someone ("our instructor puts it…") must be verbatim. A short phrase in quote marks
  // with no attribution ("ask your partner, \u201ccan you feel me?\u201d") is a suggestion, not a quote: it is flagged, not failed.
  const ATTRIBUTION = /\b(says?|said|puts? it|put it|explains?|explained|tells?|told|reminds?|in (?:the|our|one of our)[^.]{0,30}videos?|instructors?|teachers?|coach)\b/i;
  const quotes = [...draft.bodyHtml.matchAll(/<(p|li|h2|h3|blockquote)[^>]*>([\s\S]*?)<\/\1>/gi)].flatMap((b) => {
    const text = stripHtml(b[2]);
    return [...text.matchAll(/[\u201c"]([^\u201d"]{12,})[\u201d"]/g)].map((m) => {
      const around = text.slice(Math.max(0, m.index! - 80), m.index! + m[0].length + 80).replace(m[0], " ");
      return { text: m[1], attributed: b[1] === "blockquote" || ATTRIBUTION.test(around) || m[1].split(/\s+/).length > 8 };
    });
  });
  const unverified = quotes.filter((q) => !sourceNorm.includes(normalizeText(q.text)));
  const badQuotes = unverified.filter((q) => q.attributed).map((q) => q.text);
  const phrases = unverified.filter((q) => !q.attributed).map((q) => q.text);
  const srcTok = new Set(tokens(sources.map((s) => s.transcript ?? "").join(" ")));
  const bodyTok = new Set(tokens(body));
  const carried = srcTok.size ? [...srcTok].filter((t) => bodyTok.has(t)).length / srcTok.size : 0;
  add("source", "Source content represented accurately", badQuotes.length ? "fail" : carried >= 0.35 && !phrases.length ? "pass" : "warn",
    badQuotes.length ? `quote not found in transcript: "${badQuotes[0]}"`
      : `${Math.round(carried * 100)}% of the source's content vocabulary carried into the article; ${quotes.length - phrases.length} quotes verified verbatim${phrases.length ? `; unattributed phrase in quote marks, check it doesn't read as a quote: "${phrases[0]}"` : ""}`);

  // 4b. Takeaways sit beside the video, so they may only restate the body: no number, time or quote the body lacks.
  if (draft.takeaways?.length) {
    const bodyNorm = normalizeText(body);
    const extra = draft.takeaways.flatMap((t) => [...t.matchAll(/\d[\d:.,]*\s*(?:am|pm|%)?|[\u201c"][^\u201d"]+[\u201d"]/gi)].map((m) => m[0].trim()).filter((x) => !bodyNorm.includes(normalizeText(x))));
    add("takeaways", "Takeaways match the article", extra.length ? "fail" : "pass", extra.length ? `takeaway detail not in the body: ${extra.join(", ")}` : `${draft.takeaways.length} takeaways, all restating the body`);
  }

  // 5. Adds meaningful value
  const prose = [...draft.bodyHtml.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => stripHtml(m[1].replace(/<a [^>]*>[\s\S]*?<\/a>/gi, ""))).join(" ").split(/\s+/).filter(Boolean).length;
  if (opts.action === "create") add("value", "Page adds meaningful value", prose >= rules.minProseWords ? "pass" : "fail", `${prose} words of non-anchor paragraph prose (minimum ${rules.minProseWords})`);
  else add("value", "Update adds meaningful value", prose >= 80 ? "pass" : "warn", `${prose} words of new prose`);

  // 6. Duplication against every existing page (sentence-level, per the site's no-duplicate-sentence rule)
  const mine = new Set(splitSentences(body).map((s) => normalizeText(s)).filter((s) => s.split(" ").length >= 6));
  const sh = shingles(body, 6);
  let worst = { url: "", j: 0 };
  const dupSentences: string[] = [];
  for (const p of site.pages) {
    if (!p.text || p.url === opp.targetUrl) continue;
    const j = jaccard(sh, shingles(p.text, 6));
    if (j > worst.j) worst = { url: p.url, j };
    for (const s of splitSentences(p.text)) if (mine.has(normalizeText(s))) dupSentences.push(`${p.url}: "${s.slice(0, 80)}"`);
  }
  add("duplication", "Doesn't duplicate existing content", dupSentences.length && rules.noDuplicateSentences ? "fail" : worst.j > 0.25 ? "fail" : worst.j > 0.12 ? "warn" : "pass",
    dupSentences.length ? `${dupSentences.length} sentence(s) already on the site, e.g. ${dupSentences[0]}` : `max 6-gram overlap ${Math.round(worst.j * 100)}%${worst.url ? ` (${worst.url})` : ""}`);

  // 7. Internal links valid
  const hrefs = [...draft.bodyHtml.matchAll(/<a\s[^>]*href="([^"]+)"/gi)].map((m) => m[1]);
  const internal = hrefs.filter((h) => h.startsWith("/"));
  const external = hrefs.filter((h) => /^https?:/.test(h));
  const broken = internal.filter((h) => !site.exists(h));
  const redirected = internal.filter((h) => site.redirectOf(h));
  const badExternal = external.filter((h) => !client.config.website.externalLinkAllowlist.some((d) => new URL(h).hostname.endsWith(d)) && !h.startsWith(client.config.website.baseUrl));
  add("links", "Internal links are valid", broken.length || redirected.length ? "fail" : internal.length < (opts.action === "create" ? 2 : 1) || badExternal.length ? "warn" : "pass",
    broken.length ? `broken: ${broken.join(", ")}` : redirected.length ? `points at redirects: ${redirected.join(", ")}` : `${internal.length} internal links resolve${badExternal.length ? `; external not on allowlist: ${badExternal.join(", ")}` : ""}`);

  // 8. Metadata
  const metaIssues: string[] = [];
  if (draft.title.length > rules.maxTitleChars) metaIssues.push(`title ${draft.title.length} chars > ${rules.maxTitleChars}`);
  if (draft.metaDescription.length < rules.metaMin || draft.metaDescription.length > rules.metaMax) metaIssues.push(`meta description ${draft.metaDescription.length} chars (want ${rules.metaMin}-${rules.metaMax})`);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(draft.slug)) metaIssues.push(`slug "${draft.slug}" invalid`);
  if (opts.action === "create" && opts.existingSlugs?.has(draft.slug)) metaIssues.push(`slug "${draft.slug}" already exists`);
  if (/<h1/i.test(draft.bodyHtml)) metaIssues.push("body contains an <h1>");
  add("metadata", "Metadata is appropriate", metaIssues.length ? "fail" : "pass", metaIssues.join("; ") || `title ${draft.title.length} chars, description ${draft.metaDescription.length} chars, slug ok`);

  // 9. Readability
  const readability = analyzeReadability(draft.bodyHtml, { gradeTarget: client.voice.readingGradeTarget });
  add("readability", "Readability is acceptable", readability.pass ? "pass" : readability.score >= 55 && !readability.cliches.length ? "warn" : "fail",
    `grade ${readability.fleschKincaidGrade}, ease ${readability.fleschReadingEase}, score ${readability.score}; ${readability.longSentences.length} long sentences, ${readability.passive.length} passive, ${readability.cliches.length} clichés${readability.cliches.length ? ` (${readability.cliches.join(", ")})` : ""}`);

  // 10. Publishing requirements (client-specific)
  const req: string[] = [];
  if (/[—]/.test(draft.bodyHtml)) req.push("contains em dashes");
  if (opts.action === "create" && !draft.faqs.length) req.push("no FAQ entries (site renders FAQPage schema from them)");
  const allowedTags = /^(p|h2|h3|ul|ol|li|strong|em|a|br|blockquote)$/i;
  const badTags = [...new Set([...draft.bodyHtml.matchAll(/<\/?([a-z0-9]+)/gi)].map((m) => m[1]).filter((t) => !allowedTags.test(t)))];
  if (badTags.length) req.push(`disallowed tags: ${badTags.join(", ")}`);
  add("requirements", "Meets publishing requirements", badTags.length ? "fail" : req.length ? "warn" : "pass", req.join("; ") || "allowed tags only, FAQ present, house style ok");

  const regulated = REGULATED.test(body);
  if (regulated) add("regulated", "Regulated claims", "fail", "medical/legal/financial language found; requires qualified review");

  const fails = checks.filter((c) => c.status === "fail").length;
  const warns = checks.filter((c) => c.status === "warn").length;
  const risk: QaReport["risk"] = fails || regulated ? "high" : warns || opp.demandConfidence === "unmeasured" && opts.action === "update" ? "medium" : "low";
  return { checks, pass: fails === 0, risk, requiresQualifiedReview: regulated, readability };
}
