-- Search From Social: core schema. One SQLite file per client deployment
-- (multi-client capable: every row carries client_id).

CREATE TABLE IF NOT EXISTS content_items (
  id            TEXT PRIMARY KEY,
  client_id     TEXT NOT NULL,
  source_type   TEXT NOT NULL,          -- upload | transcript | instagram_reel | instagram_story | folder
  source_id     TEXT NOT NULL,          -- platform id or file path
  content_hash  TEXT NOT NULL,          -- sha256 of normalized text + media fingerprint
  title         TEXT,
  caption       TEXT,
  transcript    TEXT,
  on_screen_text TEXT,
  duration_sec  REAL,
  media_path    TEXT,
  permalink     TEXT,
  published_at  TEXT,
  creator       TEXT,
  transcript_source TEXT,               -- sidecar | provided | whisper_api | none
  is_fixture    INTEGER NOT NULL DEFAULT 0,
  fixture_note  TEXT,
  meta_json     TEXT NOT NULL DEFAULT '{}',
  ingested_at   TEXT NOT NULL,
  UNIQUE (client_id, source_type, source_id),
  UNIQUE (client_id, content_hash)
);

CREATE TABLE IF NOT EXISTS content_signals (
  content_id    TEXT PRIMARY KEY REFERENCES content_items(id),
  signals_json  TEXT NOT NULL,
  extracted_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS qualifications (
  content_id    TEXT PRIMARY KEY REFERENCES content_items(id),
  client_id     TEXT NOT NULL,
  decision      TEXT NOT NULL CHECK (decision IN ('CREATE','UPDATE','SKIP','REVIEW')),
  score         REAL NOT NULL,
  cluster_key   TEXT,
  target_url    TEXT,
  breakdown_json TEXT NOT NULL,
  reasons_json  TEXT NOT NULL,
  rules_json    TEXT NOT NULL,
  method        TEXT NOT NULL,          -- deterministic | deterministic+llm
  gbp_candidate INTEGER NOT NULL DEFAULT 0,
  decided_at    TEXT NOT NULL,
  review_status TEXT                    -- for REVIEW: pending | approved | rejected
);

CREATE TABLE IF NOT EXISTS opportunities (
  id            TEXT PRIMARY KEY,
  client_id     TEXT NOT NULL,
  cluster_key   TEXT NOT NULL,
  action        TEXT NOT NULL CHECK (action IN ('create','update')),
  target_url    TEXT,
  primary_keyword TEXT NOT NULL,
  secondary_json TEXT NOT NULL,
  intent        TEXT NOT NULL,
  geo           TEXT,
  evidence_json TEXT NOT NULL,
  competing_json TEXT NOT NULL,
  source_ids_json TEXT NOT NULL,
  demand_confidence TEXT NOT NULL,      -- measured | third_party_estimate | unmeasured
  status        TEXT NOT NULL DEFAULT 'open', -- open | drafted | published | dropped
  researched_at TEXT NOT NULL,
  UNIQUE (client_id, cluster_key, action)
);

CREATE TABLE IF NOT EXISTS articles (
  id            TEXT PRIMARY KEY,
  client_id     TEXT NOT NULL,
  opportunity_id TEXT NOT NULL REFERENCES opportunities(id),
  action        TEXT NOT NULL,
  slug          TEXT NOT NULL,
  collection    TEXT,
  title         TEXT NOT NULL,
  h1            TEXT NOT NULL,
  meta_description TEXT NOT NULL,
  body_html     TEXT NOT NULL,
  faqs_json     TEXT NOT NULL DEFAULT '[]',
  claims_json   TEXT NOT NULL DEFAULT '[]',
  internal_links_json TEXT NOT NULL DEFAULT '[]',
  source_refs_json TEXT NOT NULL DEFAULT '[]',
  video_json    TEXT,
  readability_json TEXT,
  qa_json       TEXT,
  risk          TEXT,                   -- low | medium | high
  status        TEXT NOT NULL,          -- draft | qa_failed | pending_approval | approved | published | rejected
  cost_usd      REAL NOT NULL DEFAULT 0,
  revision      INTEGER NOT NULL DEFAULT 1,
  generation_mode TEXT NOT NULL,        -- live | replay | mock
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  UNIQUE (client_id, slug)
);

CREATE TABLE IF NOT EXISTS article_revisions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id    TEXT NOT NULL REFERENCES articles(id),
  revision      INTEGER NOT NULL,
  snapshot_json TEXT NOT NULL,
  reason        TEXT NOT NULL,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS publications (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id    TEXT NOT NULL REFERENCES articles(id),
  adapter       TEXT NOT NULL,
  status        TEXT NOT NULL,          -- staged | draft_pr | published | rolled_back | failed
  url           TEXT,
  ref           TEXT,                   -- commit sha / branch / patch path / remote id
  detail_json   TEXT NOT NULL DEFAULT '{}',
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS approvals (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  subject_type  TEXT NOT NULL,          -- article | qualification
  subject_id    TEXT NOT NULL,
  decision      TEXT NOT NULL,          -- approved | rejected
  actor         TEXT NOT NULL,
  note          TEXT,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS research_cache (
  provider      TEXT NOT NULL,
  cache_key     TEXT NOT NULL,
  client_id     TEXT NOT NULL,
  payload_json  TEXT NOT NULL,
  fetched_at    TEXT NOT NULL,
  expires_at    TEXT NOT NULL,
  PRIMARY KEY (provider, client_id, cache_key)
);

CREATE TABLE IF NOT EXISTS jobs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id     TEXT NOT NULL,
  type          TEXT NOT NULL,
  payload_json  TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  status        TEXT NOT NULL DEFAULT 'queued', -- queued | running | succeeded | failed | dead | deferred
  attempts      INTEGER NOT NULL DEFAULT 0,
  max_attempts  INTEGER NOT NULL DEFAULT 3,
  run_after     TEXT NOT NULL,
  locked_until  TEXT,
  last_error    TEXT,
  result_json   TEXT,
  schedule_run_id TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS jobs_ready ON jobs (status, run_after);

CREATE TABLE IF NOT EXISTS schedule_runs (
  id            TEXT PRIMARY KEY,
  client_id     TEXT NOT NULL,
  kind          TEXT NOT NULL,          -- daily | weekly | monthly | demo
  started_at    TEXT NOT NULL,
  finished_at   TEXT,
  summary_json  TEXT
);

CREATE TABLE IF NOT EXISTS cost_ledger (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id     TEXT NOT NULL,
  task          TEXT NOT NULL,          -- classify | generate | rewrite | transcribe
  provider      TEXT NOT NULL,
  model         TEXT NOT NULL,
  subject_id    TEXT,
  input_tokens  INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  units         REAL NOT NULL DEFAULT 0, -- e.g. audio minutes
  cost_usd      REAL NOT NULL,
  mode          TEXT NOT NULL,          -- live | replay | mock
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS activity_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id     TEXT NOT NULL,
  level         TEXT NOT NULL,          -- info | warn | error
  event         TEXT NOT NULL,
  message       TEXT NOT NULL,
  data_json     TEXT,
  created_at    TEXT NOT NULL
);


CREATE TABLE IF NOT EXISTS gsc_page_stats (
  client_id     TEXT NOT NULL,
  page          TEXT NOT NULL,
  query         TEXT NOT NULL,          -- '' for page totals
  period_start  TEXT NOT NULL,
  period_end    TEXT NOT NULL,
  clicks        INTEGER NOT NULL,
  impressions   INTEGER NOT NULL,
  ctr           REAL NOT NULL,
  position      REAL NOT NULL,
  source        TEXT NOT NULL,          -- api | fixture
  PRIMARY KEY (client_id, page, query, period_start, period_end)
);





CREATE TABLE IF NOT EXISTS schema_migrations (
  version       TEXT PRIMARY KEY,
  applied_at    TEXT NOT NULL
);
