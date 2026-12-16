import { afterEach, describe, expect, it, vi } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { CostLedger, BudgetExceeded, PRICES, tokenCost } from "../src/costs/index.js";
import { AnthropicProvider, MockProvider, OpenAICompatibleProvider, ReplayProvider, saveRecording, type LlmRequest } from "../src/llm/index.js";
import { freshDb, tmpDir } from "./helpers.js";
const request = (): LlmRequest<{ ok: boolean }> => ({ task: "generate", key: "fictional", model: "fictional-priced-model", system: "Return JSON for a fictional test.", user: "Fictional sample data", schema: z.object({ ok: z.boolean() }), maxTokens: 200, subjectId: "fictional-subject" });
const setup = () => { const { db } = freshDb(); PRICES["fictional-priced-model"] = { input: 1, output: 4, cacheRead: 0 }; return { db, ledger: new CostLedger(db, "example", { monthlyUsd: 1, perArticleUsd: 0.5, hardStop: true }) }; };
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
describe("providers and budgets", () => {
  it("validates Anthropic structured output and records billed truncated responses", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "your-key-here");
    const { db, ledger } = setup(); let stop = "end_turn";
    const f = vi.fn(async () => new Response(JSON.stringify({ id: "fictional-message", type: "message", role: "assistant", model: "fictional-priced-model", content: [{ type: "text", text: '{"ok":true}' }], stop_reason: stop, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20 } }), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", f);
    try {
      const provider = new AnthropicProvider(ledger);
      expect((await provider.complete(request())).data).toEqual({ ok: true });
      const spent = ledger.monthToDate(); expect(spent).toBeGreaterThan(0);
      stop = "max_tokens";
      await expect(provider.complete(request())).rejects.toThrow(/max_tokens/);
      expect(ledger.monthToDate()).toBeGreaterThan(spent);
    } finally { db.close(); }
  });
  it("Anthropic enforces the budget before any network request", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "your-key-here"); const { db, ledger } = setup(), f = vi.fn(); vi.stubGlobal("fetch", f);
    try {
      ledger.record({ task: "generate", provider: "test", model: "fictional-priced-model", costUsd: 1, mode: "live" });
      await expect(new AnthropicProvider(ledger).complete(request())).rejects.toBeInstanceOf(BudgetExceeded); expect(f).not.toHaveBeenCalled();
    } finally { db.close(); }
  });
  it("uses the compatible endpoint, JSON mode, schema validation and usage ledger", async () => {
    const { db, ledger } = setup(); let seen: any;
    const f = vi.fn(async (url: unknown, init: RequestInit) => { seen = { url, body: JSON.parse(init.body as string) }; return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 20 } })); });
    try {
      const result = await new OpenAICompatibleProvider(ledger, f as typeof fetch, "https://example.invalid/v1/", "your-key-here").complete(request());
      expect(result.data).toEqual({ ok: true }); expect(seen.url).toBe("https://example.invalid/v1/chat/completions");
      expect(seen.body.response_format).toEqual({ type: "json_object" }); expect(seen.body.messages[0].content).toContain('"properties"');
      expect(ledger.monthToDate()).toBeGreaterThan(0);
    } finally { db.close(); }
  });
  it("checks budget before a request, and refuses unknown prices", async () => {
    const { db, ledger } = setup(), f = vi.fn(() => { throw new Error("No network"); });
    try {
      ledger.record({ task: "generate", provider: "test", model: "fictional-priced-model", costUsd: 1, mode: "live" });
      await expect(new OpenAICompatibleProvider(ledger, f as typeof fetch, "https://example.invalid/v1", "your-key-here").complete(request())).rejects.toBeInstanceOf(BudgetExceeded);
      expect(f).not.toHaveBeenCalled(); expect(() => tokenCost("unknown", { inputTokens: 1, outputTokens: 1 })).toThrow(/no price/);
    } finally { db.close(); }
  });
  it("records billed usage even when JSON violates the schema", async () => {
    const { db, ledger } = setup();
    const f = async () => new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":"wrong"}' }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 20 } }));
    try { await expect(new OpenAICompatibleProvider(ledger, f as typeof fetch, "https://example.invalid/v1", "your-key-here").complete(request())).rejects.toThrow(); expect(ledger.monthToDate()).toBeGreaterThan(0); } finally { db.close(); }
  });
  it("rejects truncated JSON and API errors without exposing response bodies", async () => {
    const { db, ledger } = setup();
    try {
      let f = async () => new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' }, finish_reason: "length" }], usage: { prompt_tokens: 10, completion_tokens: 20 } }));
      await expect(new OpenAICompatibleProvider(ledger, f as typeof fetch, "https://example.invalid/v1", "your-key-here").complete(request())).rejects.toThrow(/incomplete/);
      f = async () => new Response("your-key-here", { status: 401 });
      await expect(new OpenAICompatibleProvider(ledger, f as typeof fetch, "https://example.invalid/v1", "your-key-here").complete(request())).rejects.toThrow("OpenAI-compatible request failed (HTTP 401)");
    } finally { db.close(); }
  });
  it("replays schema-checked recordings with no live spend and safe keys", async () => {
    const { db, ledger } = setup(), dir = tmpDir();
    try {
      saveRecording(dir, request(), { ok: true }, { inputTokens: 10, outputTokens: 20 }, "Fictional sample recording");
      const replay = new ReplayProvider(dir, ledger); expect(replay.available("generate", "fictional")).toBe(true);
      expect((await replay.complete(request())).data).toEqual({ ok: true }); expect(ledger.monthToDate()).toBe(0);
      expect(() => replay.available("generate", "../../outside")).toThrow(/Unsafe/);
      writeFileSync(join(dir, "generate__fictional.json"), JSON.stringify({ model: "fictional-priced-model", response: { ok: "wrong" }, usage: { inputTokens: 10, outputTokens: 10 } }));
      await expect(replay.complete(request())).rejects.toThrow();
    } finally { db.close(); }
  });
  it("mock/replay costs do not consume per-article or monthly live budgets", async () => {
    const { db, ledger } = setup();
    try {
      ledger.record({ task: "generate", provider: "mock", model: "fictional-priced-model", subjectId: "fictional-subject", costUsd: 100, mode: "mock" });
      const mock = new MockProvider(ledger, () => ({ ok: true })); await expect(mock.complete(request())).resolves.toMatchObject({ mode: "mock" });
      expect(ledger.monthToDate()).toBe(0); expect(ledger.subjectTotal("fictional-subject")).toBe(0);
    } finally { db.close(); }
  });
});
