# Costs and writer setup

The demo/mock provider and sidecar transcripts make no paid API calls. Mock
output is a labeled source-preserving sample, not a production writing service.
Replay validates locally saved JSON recordings and reports estimated costs in
replay mode; recordings must belong to your own business and be kept private.

Live writing uses your own provider account. A key alone does not select live
mode: configure llm.provider and llm.model. All classify/generate/rewrite models
use that selected provider in v1. Generation may request a readability rewrite.
Token estimates are checked before calls against monthly and per-article caps.
This is an estimate guard, not a replacement for provider-side billing limits.
The local ledger counts actual live usage; mock/replay rows do not spend money.

Anthropic example:

```json
{"provider":"anthropic","model":"claude-sonnet-5-5"}
```

The bundled Sonnet estimate is $2 input/$10 output per million tokens;
10,000 input + 2,000 output tokens is about $0.04 before retries or rewrites.
Other included estimates cover Opus and Haiku. Check your account's current
[Anthropic price list](https://platform.claude.com/docs/en/models/pricing).
The model/prices were checked on 2026-12-16 and should be reviewed before use.

For any OpenAI-compatible service, set OPENAI_API_KEY privately, optionally
OPENAI_BASE_URL (including its /v1 path), and choose an available model.
Specify that model's prices in llm.prices; unknown models fail before a call.
This example uses a placeholder model and illustrative prices, not a recommendation:

```json
{"provider":"openai","model":"your-model-name","prices":{"input":1,"output":4,"cacheRead":0}}
```

The provider uses fetch to `/chat/completions`, JSON object mode, a schema in
the prompt, and local Zod validation. The endpoint must support
max_completion_tokens, JSON mode, and usage reporting. It does not silently
retry paid calls when those capabilities are missing. Use HTTPS or localhost.
See [OpenAI's chat API](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)
and [JSON output guidance](https://developers.openai.com/api/docs/guides/structured-outputs).

Optional Whisper transcription uses OPENAI_API_KEY and OPENAI_BASE_URL too,
with ffmpeg installed. The bundled estimate for whisper-1 is $0.006/minute;
verify your selected endpoint's rate. If your compatible LLM endpoint has no
Whisper API, supply sidecars. A missing transcription key falls back to captions.
Media caching and caption sidecars avoid repeat transcription.

Default budget: $10/month and $1/article, hard stop on. Budget deferrals keep
jobs for a later run rather than spending past the configured estimate limit.
PRICE_TABLE_JSON can override named model estimates. Provider billing is the
source of truth; cache accounting and price changes can affect actual charges.
GitHub Actions, private artifacts/cache, storage and preview hosting can have
separate costs under your accounts.
