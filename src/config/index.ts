import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { SitePage } from "../types.js";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const env = (key: string) => process.env[key]?.trim() || undefined;
export const safePath = z.string().min(1).refine(p => !p.startsWith("/") && !p.includes("\\") && !p.split("/").some(x => x === ".." || x === "."), "Use a relative path without traversal");
const Cluster = z.object({ id: z.string(), label: z.string(), keywords: z.array(z.string()), hubUrl: z.string().default("/"), collection: z.string().nullable().default(null), commercial: z.number().default(0.7) });
const Provider = z.enum(["anthropic", "openai", "mock", "replay"]);
const Model = z.object({ provider: Provider, model: z.string(), effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional() });
const rules = z.object({ maxTitleChars: z.number().default(60), minProseWords: z.number().default(180), metaMin: z.number().default(110), metaMax: z.number().default(160), noDuplicateSentences: z.boolean().default(true) });

/** Public configuration: an explicit business id, local drafts, and no merge operation. */
export const SfsConfigSchema = z.object({
  id: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/), name: z.string().min(1),
  publisher: z.enum(["none", "pull_request"]).default("none"),
  source: z.enum(["folder", "instagram"]).default("folder"), sourcePath: z.string().default("sfs/sample-posts"),
  prCap: z.number().int().min(1).max(100).default(2), draft: z.boolean().default(true),
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/).optional(), baseBranch: z.string().default("main"),
  adapter: z.string().min(1).default("json-files"), outDir: z.string().default(".sfs/drafts"),
  articlesDir: safePath.default("content/sfs/articles"), clipsDir: safePath.default("content/sfs/clips"),
  videosDir: safePath.default("public/sfs-videos"), articleBasePath: z.string().regex(/^\/[a-z0-9-]+$/).default("/articles"),
  website: z.object({ baseUrl: z.string().url(), inventoryFile: z.string().optional(), externalLinkAllowlist: z.array(z.string()).default([]) }).default({ baseUrl: "https://example.invalid", externalLinkAllowlist: [] }),
  location: z.object({ city: z.string().default(""), state: z.string().default(""), geoLabel: z.string().default(""), areas: z.array(z.string()).default([]) }).prefault({}),
  factsFile: z.string().optional(), voiceFile: z.string().optional(),
  taxonomy: z.array(Cluster).min(1),
  llm: z.object({ provider: Provider.default("mock"), model: z.string().default("mock"), recordingsDir: z.string().default("sfs/recordings"), prices: z.object({ input: z.number().nonnegative(), output: z.number().nonnegative(), cacheRead: z.number().nonnegative().default(0) }).optional() }).prefault({}),
  models: z.object({ classify: Model, generate: Model, rewrite: Model }).optional(),
  research: z.object({
    keywordExports: z.array(z.object({ file: z.string(), provider: z.string(), columns: z.object({ keyword: z.string(), volume: z.string().optional(), position: z.string().optional(), url: z.string().optional() }), ownSite: z.boolean().optional() })).default([]),
    autocomplete: z.object({ enabled: z.boolean().default(false), hl: z.string().default("en"), gl: z.string().default("us") }).prefault({}),
    cacheDays: z.number().positive().default(30),
  }).prefault({}),
  qualification: z.object({
    weights: z.record(z.string(), z.number()).default({ searchIntent: 0.18, businessRelevance: 0.18, commercialPotential: 0.08, originalExpertise: 0.16, demandSignals: 0.06, coverageGap: 0.1, geoRelevance: 0.04, contentQuality: 0.12, evidence: 0.08 }),
    minWords: z.number().default(40), skipBelow: z.number().default(45), updateSimilarity: z.number().default(1), duplicateSimilarity: z.number().default(0.85), llmBorderlineBand: z.number().default(4),
  }).prefault({}),
  publishing: z.object({ rules: rules.prefault({}) }).prefault({}),
  articles: z.object({ enabled: z.boolean().default(true), speakers: z.string().default("team"), background: z.string().default("topic basics"), cta: z.string().default("Use a supported offer at most once, when relevant."), alwaysLink: z.array(z.string()).default([]) }).prefault({}),
  videos: z.object({ kind: z.string().default("general"), pages: z.array(z.object({ key: z.string(), label: z.string(), path: z.string(), topics: z.array(z.string()).default([]), fits: z.string().default("") })).default([]) }).prefault({}),
  budget: z.object({ monthlyUsd: z.number().positive().default(10), perArticleUsd: z.number().positive().default(1), hardStop: z.boolean().default(true) }).prefault({}),
});
export const ClientConfigSchema = SfsConfigSchema;
export type SfsConfig = z.infer<typeof SfsConfigSchema>;
export type ClusterDef = z.infer<typeof Cluster>;
export type ClientConfig = Omit<SfsConfig, "models"> & { models: { classify: z.infer<typeof Model>; generate: z.infer<typeof Model>; rewrite: z.infer<typeof Model> } };
export interface Facts {
  business: { name: string; shortName: string; address: string; phone: string; foundedYear?: number };
  offers: { id: string; text: string; url: string; price?: string }[]; prices: string[];
  schedule: { day: string; time: string; class: string; instructor: string; url: string }[];
  people: { name: string; aliases: string[]; role: string; url: string }[]; generalKnowledge: string[];
}
export interface BrandVoice { summary: string; do: string[]; dont: string[]; vocabulary: { prefer: string[]; avoid: string[] }; readingGradeTarget: number; measured?: unknown }
export interface Inventory { pages: SitePage[]; redirects: { from: string; to: string }[]; collections: Record<string, { file: string; exportName: string; basePath: string }> }
export interface Client { config: ClientConfig; dir: string; projectDir: string; facts: Facts; voice: BrandVoice; inventory: Inventory }
export const clientDir = (id: string) => join(ROOT, "clients", id);
export const readJson = <T>(path: string, fallback: T): T => existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : fallback;

export function loadConfig(file: string, projectDir = dirname(resolve(file))): Client {
  const raw = SfsConfigSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  const model = { provider: raw.llm.provider, model: raw.llm.model };
  const models = raw.models ?? { classify: model, generate: model, rewrite: model };
  if (Object.values(models).some(m => m.provider !== raw.llm.provider)) throw new Error("All models must use llm.provider in v1");
  const config: ClientConfig = { ...raw, models };
  const dir = dirname(resolve(file));
  const facts: Facts = raw.factsFile ? readJson(resolve(dir, raw.factsFile), null as unknown as Facts) : { business: { name: raw.name, shortName: raw.name, address: "", phone: "" }, offers: [], prices: [], schedule: [], people: [], generalKnowledge: [] };
  const voice: BrandVoice = raw.voiceFile ? readJson(resolve(dir, raw.voiceFile), null as unknown as BrandVoice) : { summary: "Plain, helpful, specific. Keep the team's own language.", do: ["Ground every claim in the source."], dont: ["Invent facts or quotes."], vocabulary: { prefer: [], avoid: [] }, readingGradeTarget: 8 };
  if (!facts || !voice) throw new Error("Configured factsFile or voiceFile does not exist");
  const inventory = raw.website.inventoryFile ? readJson<Inventory>(resolve(dir, raw.website.inventoryFile), { pages: [], redirects: [], collections: {} }) : { pages: [{ url: "/", title: raw.name, description: "", text: "", kind: "hub" as const }], redirects: [], collections: {} };
  return { config, dir, projectDir: resolve(projectDir), facts, voice, inventory };
}
export function loadClient(id: string): Client {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw new Error("A valid client id is required");
  return loadConfig(join(clientDir(id), "client.json"), ROOT);
}
