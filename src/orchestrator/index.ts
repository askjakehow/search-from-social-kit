import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Client } from "../config/index.js";
import { ROOT } from "../config/index.js";
import type { DB } from "../db/index.js";
import { logActivity } from "../db/index.js";
import { CostLedger, BudgetExceeded, PRICES } from "../costs/index.js";
import { JobQueue, runWorker, DeferJob } from "../queue/index.js";
import { makeProvider, type LlmProvider } from "../llm/index.js";
import { sourcesFor, persistItems, getItem, fullText, rowToItem } from "../ingest/index.js";
import { downloadMedia, transcribe } from "../media/index.js";
import { extractSignals } from "../intel/index.js";
import { qualify, saveQualification } from "../qualify/index.js";
import { SiteIndex, ResearchCache, researchOpportunity, saveOpportunity, loadOpportunity } from "../research/index.js";
import { generateArticle } from "../generate/index.js";
import { runQa } from "../qa/index.js";
import { DraftAdapter, adapterFor, type PublishableArticle, type PublishingAdapter } from "../publish/index.js";
import { OpenPrCapReached } from "../publish/prCap.js";
import { clipFor } from "../videos/index.js";
import type { ContentItem, Signals } from "../types.js";
import { json, nowIso, shortHash } from "../util/index.js";

export interface EngineOptions { dryRun?: boolean; sourcePath?: string; outDir?: string; llm?: LlmProvider; adapter?: PublishingAdapter }
export class Engine {
  readonly client: Client; readonly ledger: CostLedger; readonly queue: JobQueue;
  readonly llm: LlmProvider; readonly adapter: PublishingAdapter; readonly cache: ResearchCache; readonly site: SiteIndex;
  constructor(readonly db: DB, client: Client, private options: EngineOptions = {}) {
    this.client = structuredClone(client);
    const c = this.client.config;
    if (options.outDir) c.outDir = options.outDir;
    if (options.dryRun) {
      c.publisher = "none"; c.llm.provider = "mock"; c.llm.model = "mock"; c.research.autocomplete.enabled = false;
      c.sourcePath = options.sourcePath ?? (c.source === "folder" && existsSync(resolve(client.projectDir, c.sourcePath)) ? c.sourcePath : join(ROOT, "examples/sample-posts"));
      c.source = "folder";
      for (const m of Object.values(c.models)) { m.provider = "mock"; m.model = "mock"; }
    } else if (options.sourcePath) { c.source = "folder"; c.sourcePath = options.sourcePath; }
    if (c.llm.prices) for (const m of Object.values(c.models)) PRICES[m.model] = c.llm.prices;
    this.ledger = new CostLedger(db, c.id, c.budget);
    this.queue = new JobQueue(db);
    this.llm = options.llm ?? makeProvider(this.ledger, resolve(this.client.projectDir, c.llm.recordingsDir), c.llm.provider);
    this.adapter = options.dryRun ? new DraftAdapter(this.client) : options.adapter ?? adapterFor(this.client);
    this.cache = new ResearchCache(db, c.id, c.research.cacheDays);
    this.site = new SiteIndex(this.client);
  }

  async run() {
    const c = this.client.config, started = nowIso();
    const raws = (await Promise.all(sourcesFor(this.client).map(s => s.list()))).flat();
    const ingested = persistItems(this.db, c.id, raws);
    for (const item of ingested.inserted) this.queue.enqueue(c.id, "process", { id: item.id }, `${c.id}:process:${item.contentHash}`);
    const processed = await runWorker(this.queue, c.id, { process: async job => {
      try { return await this.processContent(job.payload.id); }
      catch (e) { if (e instanceof BudgetExceeded) throw new DeferJob(e.message); throw e; }
    } });
    const groups = this.db.prepare("SELECT cluster_key, target_url, decision FROM qualifications WHERE client_id=? AND decision IN ('CREATE','UPDATE') GROUP BY cluster_key, target_url, decision").all(c.id) as { cluster_key: string; target_url: string | null; decision: string }[];
    for (const group of groups) {
      // JSON renderers own new article pages. Editing arbitrary existing pages needs a custom adapter.
      if (group.decision === "UPDATE") { logActivity(this.db, c.id, "warn", "held", `Existing-page update held for manual adaptation: ${group.target_url}`); continue; }
      const rows = this.db.prepare("SELECT c.*, s.signals_json FROM content_items c JOIN content_signals s ON s.content_id=c.id JOIN qualifications q ON q.content_id=c.id WHERE c.client_id=? AND q.cluster_key=? AND q.decision='CREATE' ORDER BY c.id").all(c.id, group.cluster_key) as any[];
      if (!rows.length) continue;
      const items = rows.map(r => ({ item: rowToItem(r), signals: JSON.parse(r.signals_json) as Signals }));
      const topic = c.taxonomy.find(t => group.cluster_key.startsWith(t.id + ":"))!;
      const opp = await researchOpportunity(this.db, this.client, this.site, this.cache, { clusterKey: group.cluster_key, topicLabel: topic.label, facet: group.cluster_key.split(":")[1], signals: items.map(i => i.signals), contentText: items.map(i => fullText(i.item)).join("\n"), sourceIds: items.map(i => i.item.id), action: "create", targetUrl: null, titles: items.map(i => i.item.title ?? "") });
      saveOpportunity(this.db, opp);
      if (!this.db.prepare("SELECT 1 FROM articles WHERE opportunity_id=?").get(opp.id)) this.queue.enqueue(c.id, "generate", { opportunityId: opp.id }, `${c.id}:generate:${opp.id}`);
    }
    const generated = await runWorker(this.queue, c.id, { generate: async job => {
      try { return await this.generateOpportunity(job.payload.opportunityId); }
      catch (e) { if (e instanceof BudgetExceeded) throw new DeferJob(e.message); throw e; }
    } });
    const published = await this.publishPending();
    const decisions = this.db.prepare("SELECT decision, COUNT(*) count FROM qualifications WHERE client_id=? GROUP BY decision").all(c.id);
    return { clientId: c.id, dryRun: !!this.options.dryRun, publisher: c.publisher, ingested: ingested.inserted.length, duplicates: ingested.duplicates, processed, generated, published, decisions, costs: this.ledger.summary(), started, finished: nowIso() };
  }

  async processContent(id: string) {
    let item = getItem(this.db, id)!;
    if (!item) throw new Error("Missing source item");
    if (!this.options.dryRun && !item.transcript) {
      try {
        if (!item.mediaPath && typeof item.meta.mediaUrl === "string") {
          item.mediaPath = await downloadMedia(item.meta.mediaUrl, resolve(this.client.projectDir, ".sfs/media"), item.id);
          this.db.prepare("UPDATE content_items SET media_path=? WHERE id=?").run(item.mediaPath, id);
        }
        if (item.mediaPath) {
          const r = await transcribe(item.mediaPath, { ledger: this.ledger, cacheDir: resolve(this.client.projectDir, ".sfs/transcripts"), subjectId: item.id });
          if (r.text) this.db.prepare("UPDATE content_items SET transcript=?, transcript_source=? WHERE id=?").run(r.text, r.source, id);
        }
      } catch (e) {
        if (e instanceof BudgetExceeded) throw new DeferJob(e.message);
        logActivity(this.db, item.clientId, "warn", "transcribe", "Media could not be transcribed; using the caption");
      }
      item = getItem(this.db, id)!;
    }
    const signals = extractSignals(item, this.client);
    this.db.prepare("INSERT INTO content_signals (content_id, signals_json, extracted_at) VALUES (?,?,?) ON CONFLICT(content_id) DO UPDATE SET signals_json=excluded.signals_json, extracted_at=excluded.extracted_at").run(id, JSON.stringify(signals), nowIso());
    const prior = (this.db.prepare("SELECT * FROM content_items WHERE client_id=? AND rowid < (SELECT rowid FROM content_items WHERE id=?)").all(item.clientId, id) as any[]).map(rowToItem);
    const q = await qualify(item, signals, { db: this.db, client: this.client, site: this.site, priorTexts: prior.map(i => ({ id: i.id, text: fullText(i) })), llm: this.llm });
    saveQualification(this.db, item.clientId, q);
    return { id, decision: q.decision };
  }

  async generateOpportunity(id: string) {
    const opportunity = loadOpportunity(this.db, id);
    if (!opportunity) throw new Error("Missing opportunity");
    const items = opportunity.sourceIds.map(sourceId => ({ item: getItem(this.db, sourceId)!, signals: JSON.parse((this.db.prepare("SELECT signals_json FROM content_signals WHERE content_id=?").get(sourceId) as { signals_json: string }).signals_json) as Signals }));
    const result = await generateArticle({ client: this.client, opportunity, items, site: this.site, llm: this.llm });
    const a = result.draft;
    if (this.db.prepare("SELECT 1 FROM articles WHERE client_id=? AND slug=?").get(this.client.config.id, a.slug)) a.slug += `-${shortHash(id, 6)}`;
    const qa = runQa(this.client, a, opportunity, items.map(i => i.item), this.site);
    const status = qa.pass ? "pending_approval" : "qa_failed", articleId = `ar_${shortHash(id)}`;
    this.db.prepare(`INSERT INTO articles (id, client_id, opportunity_id, action, slug, title, h1, meta_description, body_html, faqs_json, claims_json, internal_links_json, source_refs_json, video_json, readability_json, qa_json, risk, status, cost_usd, generation_mode, created_at, updated_at, takeaways_json)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(articleId, this.client.config.id, id, "create", a.slug, a.title, a.h1, a.metaDescription, a.bodyHtml, JSON.stringify(a.faqs), JSON.stringify(a.claims), JSON.stringify(a.internalLinks), JSON.stringify(a.sourceRefs), JSON.stringify(a.video), JSON.stringify(qa.readability), JSON.stringify(qa), qa.risk, status, result.costUsd, result.mode, nowIso(), nowIso(), JSON.stringify(a.takeaways ?? []));
    this.db.prepare("UPDATE opportunities SET status='drafted' WHERE id=?").run(id);
    const clip = clipFor(items[0].item, a, this.client);
    const local = await new DraftAdapter(this.client).publish({ ...a, id: articleId, action: "create", collection: null, status, risk: qa.risk, ...clip });
    const dir = resolve(local.ref, "..");
    writeFileSync(join(dir, "qa.json"), JSON.stringify(qa, null, 2) + "\n");
    return { articleId, status, draft: local.ref };
  }

  async publishPending() {
    const results: { articleId: string; status: string; ref?: string; reason?: string }[] = [];
    const rows = this.db.prepare("SELECT * FROM articles WHERE client_id=? AND status='pending_approval' ORDER BY created_at, id").all(this.client.config.id) as any[];
    for (const r of rows) {
      const previous = this.db.prepare("SELECT status FROM publications WHERE article_id=? ORDER BY id DESC LIMIT 1").get(r.id) as { status: string } | undefined;
      if (previous?.status === "draft_pr" || (previous?.status === "staged" && this.client.config.publisher === "none")) continue;
      const sourceRefs = json<PublishableArticle["sourceRefs"]>(r.source_refs_json, []), item = getItem(this.db, sourceRefs[0].contentId)!;
      const a: PublishableArticle = { id: r.id, action: r.action, collection: r.collection, slug: r.slug, title: r.title, h1: r.h1, metaDescription: r.meta_description, bodyHtml: r.body_html, faqs: json(r.faqs_json, []), claims: json(r.claims_json, []), internalLinks: json(r.internal_links_json, []), sourceRefs, video: json(r.video_json, null), takeaways: json(r.takeaways_json, []), status: r.status, risk: r.risk, ...clipFor(item, { slug: r.slug, title: r.title, h1: r.h1 } as PublishableArticle, this.client) };
      try {
        const p = await this.adapter.publish(a);
        this.db.prepare("INSERT INTO publications (article_id, adapter, status, url, ref, detail_json, created_at) VALUES (?,?,?,?,?,?,?)").run(a.id, this.adapter.name, p.status, p.url, p.ref, JSON.stringify(p.detail), nowIso());
        results.push({ articleId: a.id, status: p.status, ref: p.ref });
      } catch (e) {
        if (!(e instanceof OpenPrCapReached)) throw e;
        logActivity(this.db, this.client.config.id, "info", "held", e.message);
        results.push({ articleId: a.id, status: "held", reason: e.message });
      }
    }
    return results;
  }
}
