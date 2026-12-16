# Architecture

This MIT kit contains the single-business engine extracted from the original
implementation. Hosted account management, billing, notifications and unrelated
posting products are outside this repository. There is no hosted backend mode.

`src/ingest` reads an owned Instagram professional account, an unzipped JSON
export, or local caption/transcript/video sidecars. Normalized content hashes and
source IDs deduplicate inputs in SQLite. `src/media` prefers free transcripts;
ffmpeg plus an explicitly supplied OpenAI-compatible key can transcribe speech.

`src/intel` extracts deterministic topic and claim signals. `src/qualify` scores
source usefulness and rejects thin/duplicate posts or holds claims for review.
`src/research` groups sources by topic/angle, compares the site inventory, and
labels keyword evidence as measured, estimated, or unmeasured. Optional
keyword CSVs and cached autocomplete add evidence. No search volume is invented.
The retained search-stat tables can accept imported data; v1 has no GSC/GA connector.

`src/generate` builds source-grounded prompts and validates writer responses
with Zod. `src/readability` applies mechanical edits and can request a small
rewrite. `src/qa` checks facts, source fidelity, metadata, links, duplication,
readability, and a strict HTML subset. Failed drafts are retained locally.
Existing-page updates are held for manual adaptation in this version.

`src/queue` supplies SQLite leases, idempotency, bounded retries and deferral.
`src/costs` checks estimates before paid calls; mock/replay usage is reported
without consuming live budgets. `src/llm` implements Anthropic structured
responses, OpenAI-compatible JSON chat completions, replay recordings, and
explicitly labeled source-preserving mock drafts. No key enables live mode by itself.

`src/orchestrator` connects those stages. `src/videos` pairs each article with
one clip entry and retains local media as website assets. Caption/transcript-only
sources use `src: null`. `src/publish` exposes pluggable adapter factories:
`json-files`, `markdown`, and `mock`. Publisher `none` always selects local drafts,
regardless of adapter. JSON files are the renderer contract; Markdown needs a
site-specific content integration.

PR mode creates Git objects and a `sfs/<slug>` branch through the GitHub REST API,
then opens a draft PR. It checks a shared run-local cap before creating anything,
preserves existing branches/PRs, and never calls a merge endpoint. `sync-prs`
records an owner's later merge or closure. Serialize separate CLI runs against
the same repo; the bundled workflow supplies concurrency control.

`src/init` ports framework detection and renderer planning into a local CLI.
Generated routes read `content/sfs/articles` and `content/sfs/clips` at build/server
time. Next.js app/pages and Astro have native article routes; Vite builds real
HTML pages under public/articles before its existing build. The installer checks
all destinations before writing, avoids symlink destinations, preserves existing
files, and requires `--force` to replace generated/user-edited content.

State stays in `.sfs/engine.db`; drafts and reports stay under `.sfs/` too.
Dry-run uses an in-memory database, local inputs and mock writing even when the
site's live configuration selects Instagram, paid writing or PR mode. The
workflow caches state and exposes drafts as private Actions artifacts. Cache
loss does not overwrite open PRs: the publisher reuses existing branches.

Reference files in `skills/search-from-social/files` are tested against CLI
output. Source tests use fictional data only. Unit tests cover engine stages,
budgeting, replay validation, queue leases, publishing guards and initialization.
