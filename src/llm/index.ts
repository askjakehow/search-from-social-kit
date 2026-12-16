import Anthropic from "@anthropic-ai/sdk";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { CostLedger, PRICES, tokenCost, type Usage } from "../costs/index.js";
import { env } from "../config/index.js";

export interface LlmRequest<T> {
  task: "classify" | "generate" | "rewrite" | "video";
  /** Stable key for this unit of work (opportunity id, paragraph hash). Used for replay lookup. */
  key: string;
  model: string;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  system: string;
  user: string;
  schema: z.ZodType<T>;
  maxTokens: number;
  subjectId?: string;
  /**
   * Pictures sent ahead of the text: a path to a JPEG (a few small stills from a video, never the video
   * itself) or the bytes of an image with its type (an event flyer, say).
   */
  images?: (string | { mediaType: "image/jpeg" | "image/png" | "image/webp" | "image/gif"; data: string })[];
}
export interface LlmResult<T> { data: T; usage: Usage; costUsd: number; model: string; mode: "live" | "replay" | "mock" }

export interface LlmProvider {
  readonly mode: "live" | "replay" | "mock";
  available(task: LlmRequest<unknown>["task"], key: string): boolean;
  complete<T>(req: LlmRequest<T>): Promise<LlmResult<T>>;
}

/** Rough pre-call estimate (4 chars/token) used only for the budget guard. Worst case assumes max output. */
export function estimateCost(model: string, system: string, user: string, maxTokens: number, images = 0) {
  // A picture costs at most about 1,600 input tokens once resized (a 480px video frame is nearer 400).
  return tokenCost(model, { inputTokens: Math.ceil((system.length + user.length) / 3.5) + images * 1600, outputTokens: maxTokens });
}

/**
 * Live Anthropic provider. Uses structured outputs so every response is
 * schema-validated JSON, and caches the (stable) system prompt.
 */
export class AnthropicProvider implements LlmProvider {
  readonly mode = "live" as const;
  private client: Anthropic;
  constructor(private ledger: CostLedger, private recordDir?: string) { this.client = new Anthropic(); }
  available() { return true; }
  async complete<T>(req: LlmRequest<T>): Promise<LlmResult<T>> {
    if (!PRICES[req.model]) throw new Error(`unpriced model ${req.model}`);
    this.ledger.assertCanSpend(estimateCost(req.model, req.system, req.user, req.maxTokens, req.images?.length), req.subjectId);
    const content = req.images?.length
      ? [...req.images.map((i) => ({ type: "image", source: typeof i === "string"
          ? { type: "base64", media_type: "image/jpeg", data: readFileSync(i).toString("base64") }
          : { type: "base64", media_type: i.mediaType, data: i.data } })), { type: "text", text: req.user }]
      : req.user;
    const params: any = {
      model: req.model,
      max_tokens: req.maxTokens,
      system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content }],
      output_config: { format: zodOutputFormat(req.schema as any), ...(req.effort ? { effort: req.effort } : {}) },
    };
    let res: any;
    try { res = await this.client.messages.create(params, { maxRetries: 0, timeout: 120_000 }); }
    catch (error) {
      if (error instanceof Anthropic.APIError) throw new Error(`Anthropic request failed (HTTP ${error.status ?? "unknown"})`);
      throw error;
    }
    const usage: Usage = { inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens, cacheReadTokens: res.usage.cache_read_input_tokens ?? 0, cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0 };
    const servedBy: string = res.model ?? req.model;
    const costUsd = tokenCost(PRICES[servedBy] ? servedBy : req.model, usage);
    this.ledger.record({ task: req.task, provider: "anthropic", model: servedBy, subjectId: req.subjectId, usage, costUsd, mode: "live" });
    if (res.stop_reason === "refusal") throw new Error("Model declined the request");
    if (res.stop_reason === "max_tokens") throw new Error("response hit max_tokens; raise maxTokens for this task");
    const text = res.content.filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("");
    const data = req.schema.parse(JSON.parse(text));
    if (this.recordDir) saveRecording(this.recordDir, req, data, usage, "live API response");
    return { data, usage, costUsd, model: req.model, mode: "live" };
  }
}

export interface Recording { task: string; key: string; model: string; usage: Usage; response: unknown; recordedAt: string; provenance: string }
const recPath = (dir: string, task: string, key: string) => {
  if (!/^[a-z0-9_-]+$/i.test(task) || !/^[a-z0-9_-]+$/i.test(key)) throw new Error("Unsafe recording key");
  return join(dir, `${task}__${key}.json`);
};

export function saveRecording(dir: string, req: { task: string; key: string; model: string }, response: unknown, usage: Usage, provenance: string) {
  mkdirSync(dir, { recursive: true });
  const rec: Recording = { task: req.task, key: req.key, model: req.model, usage, response, recordedAt: new Date().toISOString(), provenance };
  writeFileSync(recPath(dir, req.task, req.key), JSON.stringify(rec, null, 2));
}

/**
 * Replays recorded responses so the full pipeline runs offline and
 * reproducibly (demo, CI). Costs are computed from the recorded token usage at
 * current prices and logged with mode='replay' so they never count as spend.
 */
export class ReplayProvider implements LlmProvider {
  readonly mode = "replay" as const;
  constructor(private dir: string, private ledger: CostLedger) {}
  available(task: string, key: string) { return existsSync(recPath(this.dir, task, key)); }
  async complete<T>(req: LlmRequest<T>): Promise<LlmResult<T>> {
    const p = recPath(this.dir, req.task, req.key);
    if (!existsSync(p)) throw new Error(`no recording for ${req.task}/${req.key}; add a recording or explicitly select a live provider`);
    const rec = JSON.parse(readFileSync(p, "utf8")) as Recording;
    const data = req.schema.parse(rec.response);
    const costUsd = tokenCost(rec.model, rec.usage);
    this.ledger.record({ task: req.task, provider: "replay", model: rec.model, subjectId: req.subjectId, usage: rec.usage, costUsd, mode: "replay" });
    return { data, usage: rec.usage, costUsd, model: rec.model, mode: "replay" };
  }
}

/** Test double: returns whatever the supplied function builds. */
export class MockProvider implements LlmProvider {
  readonly mode = "mock" as const;
  calls: LlmRequest<unknown>[] = [];
  constructor(private ledger: CostLedger, private respond: (req: LlmRequest<unknown>) => unknown) {}
  available() { return true; }
  async complete<T>(req: LlmRequest<T>): Promise<LlmResult<T>> {
    this.ledger.assertCanSpend(estimateCost(req.model, req.system, req.user, req.maxTokens, req.images?.length), req.subjectId);
    this.calls.push(req as LlmRequest<unknown>);
    const data = req.schema.parse(this.respond(req as LlmRequest<unknown>));
    const usage = { inputTokens: Math.ceil((req.system.length + req.user.length) / 4), outputTokens: Math.ceil(JSON.stringify(data).length / 4) };
    const costUsd = tokenCost(req.model, usage);
    this.ledger.record({ task: req.task, provider: "mock", model: req.model, subjectId: req.subjectId, usage, costUsd, mode: "mock" });
    return { data, usage, costUsd, model: req.model, mode: "mock" };
  }
}

/** Uses an explicitly selected provider. A key never silently enables paid requests. */
export function makeProvider(ledger: CostLedger, recordingsDir: string, provider: "anthropic" | "openai" | "mock" | "replay" = "mock"): LlmProvider {
  if (provider === "anthropic") return new AnthropicProvider(ledger);
  if (provider === "openai") return new OpenAICompatibleProvider(ledger);
  if (provider === "replay") return new ReplayProvider(recordingsDir, ledger);
  return new MockProvider(ledger, mockResponse);
}

/** No SDK dependency: a standard JSON-mode /chat/completions endpoint plus local schema validation. */
export class OpenAICompatibleProvider implements LlmProvider {
  readonly mode = "live" as const;
  constructor(private ledger: CostLedger, private fetcher: typeof fetch = fetch,
    private baseUrl = env("OPENAI_BASE_URL") ?? "https://api.openai.com/v1", private key = env("OPENAI_API_KEY")) {}
  available() { return true; }
  async complete<T>(req: LlmRequest<T>): Promise<LlmResult<T>> {
    if (!this.key) throw new Error("Set OPENAI_API_KEY as an environment secret");
    const schema = z.toJSONSchema(req.schema);
    const system = `${req.system}\nReturn ONLY JSON matching this schema: ${JSON.stringify(schema)}`;
    this.ledger.assertCanSpend(estimateCost(req.model, system, req.user, req.maxTokens, req.images?.length), req.subjectId);
    const content: unknown = req.images?.length ? [
      { type: "text", text: req.user },
      ...req.images.map(img => ({ type: "image_url", image_url: { url: typeof img === "string" ? `data:image/jpeg;base64,${readFileSync(img).toString("base64")}` : `data:${img.mediaType};base64,${img.data}` } })),
    ] : req.user;
    const url = new URL(this.baseUrl);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) throw new Error("LLM base URL must use HTTPS (HTTP allowed for localhost)");
    const res = await this.fetcher(`${this.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST", headers: { authorization: `Bearer ${this.key}`, "content-type": "application/json" }, signal: AbortSignal.timeout(120_000),
      body: JSON.stringify({ model: req.model, messages: [
        { role: "system", content: system }, { role: "user", content },
      ], response_format: { type: "json_object" }, max_completion_tokens: req.maxTokens }),
    });
    if (!res.ok) throw new Error(`OpenAI-compatible request failed (HTTP ${res.status})`);
    const body = await res.json() as { choices: { message: { content?: string; refusal?: string }; finish_reason: string }[]; usage?: { prompt_tokens: number; completion_tokens: number } };
    if (!body.usage) throw new Error("Provider omitted token usage; choose an endpoint that reports usage");
    const usage = { inputTokens: body.usage.prompt_tokens, outputTokens: body.usage.completion_tokens };
    const costUsd = tokenCost(req.model, usage);
    this.ledger.record({ task: req.task, provider: "openai", model: req.model, subjectId: req.subjectId, usage, costUsd, mode: "live" });
    const choice = body.choices[0];
    if (!choice || choice.message.refusal || choice.finish_reason !== "stop" || !choice.message.content) throw new Error("Model refused or returned incomplete JSON");
    const data = req.schema.parse(JSON.parse(choice.message.content));
    return { data, usage, costUsd, model: req.model, mode: "live" };
  }
}

/** Deterministic demo: reuse supplied source words, visibly label mock output, invent no business claims. */
export function mockResponse(req: LlmRequest<unknown>): unknown {
  if (req.task === "classify") return { decision: "CREATE", reason: "Offline mock; review the source before use." };
  if (req.task === "rewrite") return { paragraphs: (JSON.parse(req.user) as { html: string }[]).map(p => p.html) };
  const sources = JSON.parse(req.user.split("SOURCE EXCERPTS (the business's own videos):\n")[1] ?? "[]") as { transcript?: string; caption?: string }[];
  const query = req.user.match(/PRIMARY QUERY: ([^\n]+)/)?.[1] ?? "Sample article";
  const text = sources.map(s => s.transcript || s.caption || "").join(" ");
  const sentences = text.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [text];
  const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const paragraphs: string[] = [];
  for (let i = 0; i < sentences.length; i += 3) paragraphs.push(`<p>${esc(sentences.slice(i, i + 3).join(" ").trim())}</p>`);
  const title = query.slice(0, 60);
  const bodyHtml = `<h2>${esc(title)}</h2><p>Offline mock draft. Review and edit before use.</p>${paragraphs.slice(0, 2).join("")}<h2>Notes from the source</h2>${paragraphs.slice(2).join("")}`;
  const links = JSON.parse(req.user.match(/INTERNAL LINK OPTIONS: ([^\n]+)/)?.[1] ?? "[]") as { url: string; title: string }[];
  return { title, h1: title, slug: title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""), category: "source-notes", outline: [title, "Notes from the source"],
    metaDescription: "Read these practical notes from our own post. This offline mock draft keeps the source words and needs your review before publication.",
    bodyHtml: bodyHtml + links.slice(0, 2).map(l => `<p>Read more: <a href="${esc(l.url)}">${esc(l.title)}</a>.</p>`).join(""),
    faqs: [{ q: `Where do these notes come from?`, a: "The business's own source post. This is an offline mock draft for review." }], takeaways: [], claims: [], internalLinks: links.slice(0, 2).map(l => ({ url: l.url, anchor: l.title })) };
}
