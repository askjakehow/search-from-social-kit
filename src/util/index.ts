import { createHash } from "node:crypto";

export const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
export const shortHash = (s: string, n = 12) => sha256(s).slice(0, n);

let clock: () => Date = () => new Date();
/** Tests and the demo pin the clock so runs are reproducible. */
export const setClock = (fn: () => Date) => { clock = fn; };
export const now = () => clock();
export const nowIso = () => clock().toISOString();
export const addMs = (d: Date, ms: number) => new Date(d.getTime() + ms);
export const DAY = 86_400_000;

export const STOPWORDS = new Set(
  ("a an the and or but if then so of to in on at for with from by about as is are was were be been being it its this that these those " +
    "i you he she we they me him her us them my your our their mine yours what which who whom whose when where why how do does did doing " +
    "have has had having can could should would will shall may might must not no nor just very really also too than there here up down out " +
    "over under again once all any both each few more most other some such only own same into through during before after above below " +
    "okay ok yeah like gonna wanna um uh so right let's lets get got go going one two thing things").split(/\s+/),
);

export function normalizeText(s: string): string {
  return s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9$#'\s-]/g, " ").replace(/\s+/g, " ").trim();
}

export function tokens(s: string, { keepStop = false } = {}): string[] {
  return normalizeText(s).split(" ").filter((t) => t.length > 1 && (keepStop || !STOPWORDS.has(t))).map(stem);
}

/** Tiny suffix stemmer: enough to match "mistakes"/"mistake", "roasting"/"roast". */
export function stem(t: string): string {
  if (t.length <= 4) return t;
  return t.replace(/(ies)$/, "y").replace(/(ing|ers|er|es|s|ed)$/, "").replace(/e$/, "");
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

export function shingles(text: string, n = 5): Set<string> {
  const t = normalizeText(text).split(" ").filter(Boolean);
  const out = new Set<string>();
  for (let i = 0; i + n <= t.length; i++) out.add(t.slice(i, i + n).join(" "));
  return out;
}

/** TF-IDF cosine over a small corpus; used for page matching and duplication. */
export class TfIdf {
  private df = new Map<string, number>();
  private docs: Map<string, number>[] = [];
  constructor(corpus: string[]) {
    for (const d of corpus) {
      const tf = new Map<string, number>();
      for (const t of tokens(d)) tf.set(t, (tf.get(t) ?? 0) + 1);
      this.docs.push(tf);
      for (const t of tf.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
    }
  }
  private vec(tf: Map<string, number>): Map<string, number> {
    const n = this.docs.length || 1;
    const v = new Map<string, number>();
    for (const [t, f] of tf) v.set(t, (1 + Math.log(f)) * Math.log(1 + n / (1 + (this.df.get(t) ?? 0))));
    return v;
  }
  similarity(query: string, docIndex: number): number {
    const q = new Map<string, number>();
    for (const t of tokens(query)) q.set(t, (q.get(t) ?? 0) + 1);
    const a = this.vec(q), b = this.vec(this.docs[docIndex]);
    let dot = 0, na = 0, nb = 0;
    for (const [t, x] of a) { na += x * x; const y = b.get(t); if (y) dot += x * y; }
    for (const y of b.values()) nb += y * y;
    return na && nb ? dot / Math.sqrt(na * nb) : 0;
  }
}

export function stripHtml(html: string): string {
  return html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<\/(p|h[1-6]|li|div|br)>/gi, "\n").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&rsquo;/g, "'").replace(/[ \t]+/g, " ").replace(/\n\s*/g, "\n").trim();
}

export function splitSentences(text: string): string[] {
  return text.replace(/\s+/g, " ").split(/(?<=[.!?])\s+(?=[A-Z0-9"“(¿¡])/).map((s) => s.trim()).filter((s) => s.length > 1);
}

export function slugify(s: string): string {
  return normalizeText(s).replace(/['$#]/g, "").replace(/\s+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 70).replace(/-[^-]*$/, (m) => (s.length > 70 ? "" : m));
}

export const json = <T>(s: string | null | undefined, fallback: T): T => { if (!s) return fallback; try { return JSON.parse(s) as T; } catch { return fallback; } };
export const clamp = (x: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, x));
export const round = (x: number, d = 4) => Math.round(x * 10 ** d) / 10 ** d;
export const escapeHtml = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
