import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadClient, ROOT } from "../src/config/index.js";
import { extractSignals } from "../src/intel/index.js";
import { FolderSource, persistItems } from "../src/ingest/index.js";
import { qualify } from "../src/qualify/index.js";
import { SiteIndex, ResearchCache, researchOpportunity } from "../src/research/index.js";
import { runQa } from "../src/qa/index.js";
import { generateArticle } from "../src/generate/index.js";
import { makeProvider } from "../src/llm/index.js";
import { CostLedger } from "../src/costs/index.js";
import { safeArticleHtml } from "../src/util/html.js";
import { freshDb } from "./helpers.js";
describe("qualification and source-grounded generation", () => {
  it("scores useful material, rejects promotions and duplicates, and flags regulated claims", async () => {
    const { db } = freshDb(), c = loadClient("example"), site = new SiteIndex(c);
    try {
      const raws = await new FolderSource(join(ROOT, "examples/sample-posts")).list(); const { inserted } = persistItems(db, c.config.id, raws);
      const item = inserted[0]; const s = extractSignals(item, c);
      const ctx = { db, client: c, site, priorTexts: [] };
      expect((await qualify(item, s, ctx)).decision).toBe("CREATE");
      const promo = inserted.find(i => i.sourceId.includes("promotion"))!;
      expect((await qualify(promo, extractSignals(promo, c), ctx)).decision).toBe("SKIP");
      expect((await qualify(item, s, { ...ctx, priorTexts: [{ id: "prior-fictional", text: `${item.title} ${item.caption} ${item.transcript}` }] })).decision).toBe("SKIP");
      const regulated = { ...item, transcript: item.transcript + " This coffee cures anxiety." };
      expect((await qualify(regulated, extractSignals(regulated, c), ctx)).decision).toBe("REVIEW");
    } finally { db.close(); }
  });
  it("research labels unmeasured evidence honestly, then generation passes QA with source facts", async () => {
    const { db } = freshDb(), c = loadClient("example"), site = new SiteIndex(c);
    try {
      const raw = (await new FolderSource(join(ROOT, "examples/sample-posts")).list())[0]; const item = persistItems(db, c.config.id, [raw]).inserted[0]; const signals = extractSignals(item, c);
      const opp = await researchOpportunity(db, c, site, new ResearchCache(db, c.config.id, 30), { clusterKey: "coffee:mistakes", topicLabel: "coffee", facet: "mistakes", signals: [signals], contentText: item.transcript!, sourceIds: [item.id], action: "create", targetUrl: null });
      expect(opp.demandConfidence).toBe("unmeasured"); expect(opp.primaryKeyword).toContain("coffee"); expect(opp.evidence.some(e => e.metric)).toBe(false);
      const llm = makeProvider(new CostLedger(db, c.config.id, c.config.budget), "unused", "mock");
      const generated = await generateArticle({ client: c, opportunity: opp, items: [{ item, signals }], site, llm });
      const qa = runQa(c, generated.draft, opp, [item], site); expect(qa.pass).toBe(true);
      const bad = runQa(c, { ...generated.draft, bodyHtml: generated.draft.bodyHtml + '<p onclick="alert(1)">Unsafe</p>' }, opp, [item], site);
      expect(bad.pass).toBe(false); expect(bad.checks.find(x => x.id === "html")?.status).toBe("fail");
      const claim = runQa(c, { ...generated.draft, bodyHtml: generated.draft.bodyHtml + "<p>It costs $999.</p>" }, opp, [item], site);
      expect(claim.checks.find(x => x.id === "claims")?.status).toBe("fail");
    } finally { db.close(); }
  });
  it("only permits the renderer's plain HTML subset", () => {
    expect(safeArticleHtml('<p>Safe <strong>coffee</strong>.</p><a href="/coffee">Guide</a>')).toBe(true);
    for (const html of ['<script>bad()</script>', '<p style="color:red">Bad</p>', '<a href="javascript:alert(1)">Bad</a>', '<a href="//example.invalid">Bad</a>', '<a href="&#106;avascript:bad">Bad</a>']) expect(safeArticleHtml(html)).toBe(false);
  });
});
