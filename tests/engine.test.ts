import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { Engine } from "../src/orchestrator/index.js";
import { loadClient, ROOT, SfsConfigSchema } from "../src/config/index.js";
import { freshDb, tmpDir } from "./helpers.js";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe("engine with only fictional source data", () => {
  it("default config requires an id and drafts locally", () => {
    expect(SfsConfigSchema.safeParse({ name: "Fictional", taxonomy: [{ id: "coffee", label: "coffee", keywords: ["coffee"] }] }).success).toBe(false);
    const config = SfsConfigSchema.parse({ id: "fictional", name: "Fictional", taxonomy: [{ id: "coffee", label: "coffee", keywords: ["coffee"] }] });
    expect(config).toMatchObject({ publisher: "none", source: "folder", prCap: 2, draft: true });
  });
  it("draft-only default makes no network calls and writes article + clip + QA", async () => {
    const f = vi.fn(() => { throw new Error("Network forbidden"); }); vi.stubGlobal("fetch", f);
    const { db } = freshDb(), client = loadClient("example"), out = tmpDir("drafts-");
    try {
      const engine = new Engine(db, client, { outDir: out });
      const result = await engine.run();
      expect(result.publisher).toBe("none"); expect(result.generated.processed).toBeGreaterThan(0);
      expect(result.decisions).toEqual(expect.arrayContaining([expect.objectContaining({ decision: "SKIP" }), expect.objectContaining({ decision: "REVIEW" })]));
      const folders = readdirSync(out);
      expect(folders.length).toBeGreaterThan(0);
      for (const folder of folders) {
        const a = JSON.parse(readFileSync(join(out, folder, "article.json"), "utf8"));
        expect(a.slug).toBe(folder); expect(a.bodyHtml).toContain("fictional sample data");
        expect(JSON.parse(readFileSync(join(out, folder, "clip.json"), "utf8"))).toMatchObject({ src: null, route: `/articles/${folder}` });
        expect(JSON.parse(readFileSync(join(out, folder, "qa.json"), "utf8"))).toMatchObject({ pass: true });
      }
      expect(result.costs.monthToDateLiveUsd).toBe(0); expect(f).not.toHaveBeenCalled();
      const again = await new Engine(db, client, { outDir: out }).run();
      expect(again.ingested).toBe(0); expect(again.generated.processed).toBe(0); expect(again.published).toHaveLength(0);
    } finally { db.close(); }
  });
  it("dry-run overrides Instagram, PR mode and paid models even when keys are present", async () => {
    const f = vi.fn(() => { throw new Error("Network forbidden"); }); vi.stubGlobal("fetch", f);
    vi.stubEnv("ANTHROPIC_API_KEY", "your-key-here"); vi.stubEnv("OPENAI_API_KEY", "your-key-here"); vi.stubEnv("SFS_GITHUB_TOKEN", "your-token-here");
    const { db } = freshDb(), client = loadClient("example"), out = tmpDir("safe-");
    client.config.source = "instagram"; client.config.publisher = "pull_request"; client.config.repo = "fictional/site"; client.config.llm.provider = "anthropic";
    try {
      const result = await new Engine(db, client, { dryRun: true, outDir: out }).run();
      expect(result).toMatchObject({ publisher: "none", dryRun: true }); expect(result.generated.processed).toBeGreaterThan(0);
      expect(f).not.toHaveBeenCalled(); expect(client.config.publisher).toBe("pull_request");
    } finally { db.close(); }
  });
  it("the shipped executable runs outside the package directory with no keys", () => {
    const dir = tmpDir("cli-"), out = join(dir, "drafts");
    const stdout = execFileSync(process.execPath, [join(ROOT, "bin/sfs.mjs"), "run", "--dry-run", "--source", join(ROOT, "examples/sample-posts"), "--out", out], { cwd: dir, encoding: "utf8" });
    expect(JSON.parse(stdout)).toMatchObject({ publisher: "none", dryRun: true });
    expect(readdirSync(out).some(slug => existsSync(join(out, slug, "clip.json")))).toBe(true);
  });
});
