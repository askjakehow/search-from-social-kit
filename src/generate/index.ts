import { z } from "zod";
import type { Client } from "../config/index.js";
import type { ArticleDraft, ContentItem, Opportunity, SitePage, Signals } from "../types.js";
import type { LlmProvider } from "../llm/index.js";
import { SiteIndex } from "../research/index.js";
import { analyzeReadability, applyMechanicalFixes } from "../readability/index.js";
import { shortHash, slugify, stripHtml } from "../util/index.js";

export const ArticleSchema = z.object({
  title: z.string().describe("SEO title, keyword-first, max 60 characters"),
  h1: z.string(),
  metaDescription: z.string().describe("110-160 characters, plain, specific"),
  slug: z.string().describe("lowercase-hyphenated, 3-7 words"),
  category: z.string(),
  outline: z.array(z.string()),
  bodyHtml: z.string().describe("Article body HTML using only <p>, <h2>, <h3>, <ul>, <ol>, <li>, <strong>, <em>, <a href>. No <h1>."),
  faqs: z.array(z.object({ q: z.string(), a: z.string() })),
  takeaways: z.array(z.string()).optional().describe("3-4 one-sentence takeaways for a skimmer, shown beside the video. Each restates something the body already says; no new facts, numbers or quotes."),
  claims: z.array(z.object({ text: z.string(), support: z.string().describe("source:<contentId> | facts | general") })),
  internalLinks: z.array(z.object({ url: z.string(), anchor: z.string() })),
});
export type ArticleOut = z.infer<typeof ArticleSchema>;

export const UpdateSchema = z.object({
  sectionHeading: z.string(),
  sectionHtml: z.string().describe("New section body HTML; same tag rules as articles; no heading inside"),
  insertAfterHeading: z.string().nullable().describe("Existing H2 text to insert after, or null to append before references"),
  faqsToAdd: z.array(z.object({ q: z.string(), a: z.string() })),
  claims: z.array(z.object({ text: z.string(), support: z.string() })),
  internalLinks: z.array(z.object({ url: z.string(), anchor: z.string() })),
  changeSummary: z.string(),
});
export type UpdateOut = z.infer<typeof UpdateSchema>;

const RewriteSchema = z.object({ paragraphs: z.array(z.string()) });

export interface GenerationInput {
  client: Client;
  opportunity: Opportunity;
  items: { item: ContentItem; signals: Signals }[];
  site: SiteIndex;
  llm: LlmProvider;
}

export function systemPrompt(client: Client): string {
  const v = client.voice;
  const f = client.facts;
  const a = client.config.articles;
  return [
    `You write website articles for ${client.config.name} (${client.config.website.baseUrl}), ${f.business.address}.`,
    `Your job: turn what the business's own ${a.speakers} said in their videos into a genuinely useful article for someone searching Google. People first; search second.`,
    ``,
    `VOICE: ${v.summary}`,
    `Do: ${v.do.join(" ")}`,
    `Don't: ${v.dont.join(" ")}`,
    `Prefer words: ${v.vocabulary.prefer.join(", ")}. Avoid: ${v.vocabulary.avoid.join(", ")}. Target reading grade ${v.readingGradeTarget}.`,
    ``,
    `HARD RULES:`,
    `1. Every specific claim (numbers, days, times, prices, names, history, credentials) must come from the SOURCE EXCERPTS or the BUSINESS FACTS below. List each one in "claims" with its support. If you can't support it, leave it out.`,
    `2. Never invent statistics, testimonials, quotes, rankings, awards, or results. Never promise outcomes. No health, weight-loss or injury claims.`,
    `3. The source ${a.speakers}' points, examples and phrasing are the backbone. Keep their order of importance. You may add widely known, non-controversial ${a.background} only to connect their points (support: "general").`,
    `4. Answer the search query directly in the first two sentences. No throat-clearing intro, no generic conclusion paragraph, no "in conclusion".`,
    `5. Length follows intent: cover what the searcher needs and stop. Short paragraphs (1-3 sentences), sentences mostly under 20 words.`,
    `6. Internal links: use only URLs from INTERNAL LINK OPTIONS, 2-5 links, descriptive anchors, never "click here". ${a.cta}`,
    `7. Title max 60 characters, keyword-first; it may differ from the H1. Meta description 110-160 characters.`,
    `8. Write in English. Don't use em dashes.`,
    ``,
    `BUSINESS FACTS (the only business facts you may state):`,
    JSON.stringify({ business: f.business, offers: f.offers, schedule: f.schedule, people: f.people.map((p) => ({ name: p.name, role: p.role })) }),
  ].join("\n");
}

export function linkOptions(client: Client, site: SiteIndex, opp: Opportunity, signals: Signals[]): { url: string; title: string }[] {
  const cluster = client.config.taxonomy.find((c) => opp.clusterKey.startsWith(c.id + ":"));
  const urls = new Set<string>();
  if (cluster?.hubUrl) urls.add(cluster.hubUrl);
  if (opp.action === "create" && opp.competingPages[0]?.similarity >= client.config.qualification.updateSimilarity) urls.add(opp.competingPages[0].url);
  for (const m of site.match(`${opp.primaryKeyword} ${opp.secondaryQueries.join(" ")}`, 8)) if (m.page.kind === "article" || m.page.kind === "hub" || m.page.kind === "service") urls.add(m.page.url);
  for (const u of client.config.articles.alwaysLink) urls.add(u);
  for (const s of signals) for (const name of s.people) { const p = client.facts.people.find((x) => x.name === name); if (p) urls.add(p.url); }
  if (opp.targetUrl) urls.delete(opp.targetUrl);
  return [...urls].filter((u) => site.exists(u)).slice(0, 12).map((u) => ({ url: u, title: site.get(u)?.title ?? u }));
}

function lengthGuidance(opp: Opportunity, facet: string | null): string {
  if (opp.intent !== "informational") return "400-700 words";
  if (facet === "comparison") return "800-1200 words";
  if (facet === "faq") return "450-750 words";
  return "650-1000 words";
}

/** A new page next to a close existing one has to earn its place with a different angle and a link back. */
export function angleNote(client: Client, o: Opportunity): string {
  const near = o.competingPages[0];
  if (o.action !== "create" || !near || near.similarity < client.config.qualification.updateSimilarity) return "";
  const facet = o.clusterKey.split(":")[1];
  return [
    `ANGLE: ${near.url} "${near.title}" already covers the general topic. This page must answer a different question${facet && facet !== "general" ? ` (the "${facet}" angle)` : ""}, built on what the source videos add.`,
    `Don't restate that page's explanations or target its main query. Link to it once, where a reader would want the broader picture.`,
  ].join(" ");
}

export function briefFor(input: GenerationInput, existing?: SitePage): string {
  const { client, opportunity: o, items, site } = input;
  const facet = o.clusterKey.split(":")[1] ?? null;
  const links = linkOptions(client, site, o, items.map((i) => i.signals));
  const sources = items.map(({ item, signals }) => ({
    contentId: item.id, creator: item.creator ?? null, type: item.sourceType, title: item.title ?? null, caption: item.caption ?? null,
    transcript: item.transcript ?? null, onScreenText: item.onScreenText ?? null, keyPoints: signals.keyPoints, questionsAnswered: signals.questions,
  }));
  return [
    o.action === "create" ? `TASK: Write a new article.` : `TASK: Write ONE new section that improves the existing page below with the new material from the source videos. Do not repeat what the page already says.`,
    `PRIMARY QUERY: ${o.primaryKeyword}`,
    `SECONDARY QUERIES (use naturally where they fit; never force): ${o.secondaryQueries.join(" | ") || "none"}`,
    `SEARCH INTENT: ${o.intent}${o.geo ? ` (${o.geo})` : ""}. Suggested length: ${o.action === "create" ? lengthGuidance(o, facet) : "180-350 words"}.`,
    `EXISTING PAGES THAT ALREADY COVER NEARBY TOPICS (don't duplicate; link if useful): ${o.competingPages.map((p) => `${p.url} "${p.title}"`).join("; ")}`,
    angleNote(client, o),
    `INTERNAL LINK OPTIONS: ${JSON.stringify(links)}`,
    existing ? `EXISTING PAGE ${existing.url} "${existing.title}":\n${existing.text.slice(0, 6000)}` : "",
    `SOURCE EXCERPTS (the business's own videos):\n${JSON.stringify(sources, null, 1)}`,
  ].filter(Boolean).join("\n\n");
}

export interface GenerationResult { draft: ArticleDraft; update?: UpdateOut; costUsd: number; mode: string; rewrite: { attempted: boolean; paragraphs: number; mechanical: string[]; note?: string } }

export async function generateArticle(input: GenerationInput): Promise<GenerationResult> {
  const { client, opportunity: o, items, site, llm } = input;
  const existing = o.targetUrl ? site.get(o.targetUrl) : undefined;
  const sys = systemPrompt(client);
  const user = briefFor(input, existing);
  const m = client.config.models.generate;
  let costUsd = 0;
  let draft: ArticleDraft;
  let update: UpdateOut | undefined;
  let mode = llm.mode;

  if (o.action === "create") {
    const res = await llm.complete({ task: "generate", key: o.id, model: m.model, effort: m.effort, system: sys, user, schema: ArticleSchema, maxTokens: 8000, subjectId: o.id });
    costUsd += res.costUsd; mode = res.mode;
    const a = res.data;
    draft = {
      slug: slugify(a.slug || a.title), title: a.title.trim(), h1: a.h1.trim(), metaDescription: a.metaDescription.trim(), bodyHtml: a.bodyHtml.trim(), faqs: a.faqs, claims: a.claims, takeaways: (a.takeaways ?? []).map((t) => t.trim()).filter(Boolean).slice(0, 5),
      internalLinks: a.internalLinks, category: a.category, sourceRefs: items.map(({ item }) => ({ contentId: item.id, permalink: item.permalink, note: item.title ?? item.sourceId })),
      video: videoFor(items), readMinutes: Math.max(2, Math.round(stripHtml(a.bodyHtml).split(/\s+/).length / 220)),
    };
  } else {
    const res = await llm.complete({ task: "generate", key: o.id, model: m.model, effort: m.effort, system: sys, user, schema: UpdateSchema, maxTokens: 4000, subjectId: o.id });
    costUsd += res.costUsd; mode = res.mode;
    update = res.data;
    const page = existing!;
    draft = {
      slug: page.slug ?? page.url.split("/").pop()!, title: page.title, h1: page.title, metaDescription: page.description,
      bodyHtml: `<h2>${update.sectionHeading}</h2>\n${update.sectionHtml}`, faqs: update.faqsToAdd, claims: update.claims, internalLinks: update.internalLinks,
      sourceRefs: items.map(({ item }) => ({ contentId: item.id, permalink: item.permalink, note: item.title ?? item.sourceId })), video: videoFor(items),
    };
  }

  // Readability pass: mechanical fixes first (free), then a cheap-model rewrite of only the flagged paragraphs.
  const mech = applyMechanicalFixes(draft.bodyHtml);
  draft.bodyHtml = mech.html;
  const rewrite = { attempted: false, paragraphs: 0, mechanical: mech.changes, note: undefined as string | undefined };
  const report = analyzeReadability(draft.bodyHtml, { gradeTarget: client.voice.readingGradeTarget });
  if (report.flaggedParagraphs.length) {
    const blocks = [...draft.bodyHtml.matchAll(/<(p|li)([^>]*)>([\s\S]*?)<\/\1>/gi)];
    const flagged = report.flaggedParagraphs.map((i) => ({ i, issues: report.paragraphReports[i].issues, html: blocks[i]?.[3] })).filter((x) => x.html);
    const key = shortHash(flagged.map((f) => f.html).join("|"), 16);
    if (flagged.length && llm.available("rewrite", key)) {
      const r = await llm.complete({
        task: "rewrite", key, model: client.config.models.rewrite.model, maxTokens: 3000, subjectId: o.id, schema: RewriteSchema,
        system: `You edit website copy for readability without changing meaning, facts, links or voice. ${client.voice.summary} Rules: keep every <a href> exactly; split long sentences; prefer active voice; plain words; no new claims; no em dashes. Return the paragraphs in the same order as inner HTML only.`,
        user: JSON.stringify(flagged.map((f) => ({ issues: f.issues, html: f.html }))),
      });
      costUsd += r.costUsd;
      if (r.data.paragraphs.length === flagged.length) {
        let html = draft.bodyHtml;
        flagged.forEach((f, n) => { html = html.replace(f.html!, r.data.paragraphs[n]); });
        draft.bodyHtml = html;
        rewrite.attempted = true; rewrite.paragraphs = flagged.length;
      } else rewrite.note = "rewrite returned a different paragraph count; kept original";
    } else rewrite.note = flagged.length ? "flagged paragraphs left for QA (no rewrite model available in this mode)" : undefined;
  }
  return { draft, update, costUsd, mode, rewrite };
}

function videoFor(items: { item: ContentItem }[]) {
  const v = items.find(({ item }) => item.permalink);
  return v ? { contentId: v.item.id, url: v.item.permalink!, caption: v.item.title ?? "Watch the original video" } : null;
}
