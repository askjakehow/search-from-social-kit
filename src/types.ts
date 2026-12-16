export type Decision = "CREATE" | "UPDATE" | "SKIP" | "REVIEW";
export type SourceType = "upload" | "transcript" | "instagram_reel" | "instagram_story" | "instagram_image" | "folder";

export interface ContentItem {
  id: string;
  clientId: string;
  sourceType: SourceType;
  sourceId: string;
  contentHash: string;
  title?: string | null;
  caption?: string | null;
  transcript?: string | null;
  onScreenText?: string | null;
  durationSec?: number | null;
  mediaPath?: string | null;
  permalink?: string | null;
  publishedAt?: string | null;
  creator?: string | null;
  transcriptSource?: string | null;
  isFixture: boolean;
  fixtureNote?: string | null;
  meta: Record<string, unknown>;
}

export type ClaimKind = "price" | "schedule" | "number" | "superlative" | "health" | "legal" | "financial" | "guarantee" | "credential" | "history" | "person";
export interface Claim { kind: ClaimKind; text: string; regulated: boolean }

export interface Signals {
  wordCount: number;
  topics: string[];                // cluster ids matched from the client taxonomy
  primaryTopic: string | null;
  facets: string[];                // e.g. mistakes, basics, technique, comparison, event, offer
  primaryFacet: string | null;
  questions: string[];
  expertiseMarkers: string[];
  examples: string[];
  keyPoints: string[];             // instructional sentences worth carrying into an article
  location: { local: boolean; places: string[] };
  claims: Claim[];
  event: { isEvent: boolean; dates: string[]; timeSensitive: boolean };
  promotional: boolean;
  educationalDensity: number;      // 0..1
  commercialIntent: number;        // 0..1
  people: string[];
  language: "en" | "es" | "mixed";
}

export interface ScoreBreakdown {
  searchIntent: number; businessRelevance: number; commercialPotential: number; originalExpertise: number;
  demandSignals: number; coverageGap: number; geoRelevance: number; contentQuality: number; evidence: number;
}

export interface RuleHit { rule: string; effect: "SKIP" | "REVIEW" | "INFO"; detail: string }

export interface Qualification {
  contentId: string;
  decision: Decision;
  score: number;
  clusterKey: string | null;
  targetUrl: string | null;
  breakdown: ScoreBreakdown;
  reasons: string[];
  rules: RuleHit[];
  method: "deterministic" | "deterministic+llm";
  gbpCandidate: boolean;
}

export interface Evidence {
  source: "gsc" | "keyword_export" | "autocomplete" | "trends" | "site_inventory" | "content" | "seed";
  query: string;
  metric?: { type: "gsc_impressions" | "gsc_clicks" | "volume_estimate" | "trends_index" | "autocomplete_rank" | "position"; value: number; provider: string; asOf?: string };
  note?: string;
}

export interface Opportunity {
  id: string;
  clientId: string;
  clusterKey: string;
  action: "create" | "update";
  targetUrl: string | null;
  primaryKeyword: string;
  secondaryQueries: string[];
  intent: "informational" | "commercial" | "local" | "navigational";
  geo: string | null;
  evidence: Evidence[];
  competingPages: { url: string; title: string; similarity: number }[];
  sourceIds: string[];
  demandConfidence: "measured" | "third_party_estimate" | "unmeasured";
  researchedAt: string;
}

export interface SitePage {
  url: string;               // path, e.g. /articles/example
  title: string;
  description: string;
  text: string;              // plain-text body (may be empty when only metadata is known)
  kind: "article" | "hub" | "service" | "landing" | "other";
  collection?: string;       // adapter collection id when the page is adapter-managed
  slug?: string;
}

export interface ArticleDraft {
  slug: string;
  title: string;
  h1: string;
  metaDescription: string;
  bodyHtml: string;
  faqs: { q: string; a: string }[];
  takeaways?: string[];
  claims: { text: string; support: string }[];
  internalLinks: { url: string; anchor: string }[];
  sourceRefs: { contentId: string; permalink?: string | null; note: string }[];
  video?: { contentId: string; url: string; caption: string } | null;
  category?: string;
  readMinutes?: number;
}
