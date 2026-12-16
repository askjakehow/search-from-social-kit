#!/usr/bin/env node
import { parseArgs } from "node:util";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadClient, loadConfig } from "./config/index.js";
import { init, detect } from "./init/index.js";
import { openDb } from "./db/index.js";
import { Engine } from "./orchestrator/index.js";
import { runReport } from "./report.js";
import { syncPullRequests } from "./publish/sync.js";

export async function main(args = process.argv.slice(2)) {
  const { values: v, positionals } = parseArgs({ args, allowPositionals: true, options: {
    dir: { type: "string" }, yes: { type: "boolean" }, "dry-run": { type: "boolean" }, source: { type: "string" }, force: { type: "boolean" },
    config: { type: "string" }, client: { type: "string" }, out: { type: "string" }, help: { type: "boolean", short: "h" },
  } });
  const command = positionals[0] ?? "help";
  if (v.help || command === "help") return console.log("sfs init [--dir <site>] [--yes] [--dry-run] [--source folder|instagram] [--force]\nsfs detect [--dir <site>]\nsfs run [--config sfs.config.json] [--source <folder>] [--dry-run] [--out <folder>]\nsfs demo [--out <folder>]\nsfs sync-prs [--config sfs.config.json]\nLocal drafts are the default. No automatic merges.");
  if (command === "detect") return console.log(JSON.stringify(detect(v.dir ?? process.cwd()), null, 2));
  if (command === "init") {
    if (v.source && !["folder", "instagram"].includes(v.source)) throw new Error("init --source must be folder or instagram");
    return console.log(JSON.stringify(init({ dir: v.dir, yes: v.yes, dryRun: v["dry-run"], source: v.source as "folder" | "instagram" | undefined, force: v.force }), null, 2));
  }
  if (!["demo", "run", "sync-prs"].includes(command)) throw new Error(`Unknown command: ${command}. Run sfs --help.`);
  const projectDir = resolve(v.dir ?? process.cwd()), file = resolve(projectDir, v.config ?? "sfs.config.json");
  const dryRun = command === "demo" || !!v["dry-run"];
  const client = command === "demo" ? loadClient("example") : v.client ? loadClient(v.client) : existsSync(file) ? loadConfig(file, projectDir) : dryRun ? loadClient("example") : loadConfig(file, projectDir);
  if (command === "demo" || (!existsSync(file) && !v.client && dryRun)) client.projectDir = projectDir;
  const db = openDb(dryRun ? ":memory:" : join(projectDir, ".sfs/engine.db"));
  try {
    if (command === "sync-prs") {
      const token = process.env.SFS_GITHUB_TOKEN || process.env.GITHUB_TOKEN;
      if (!token) throw new Error("Set SFS_GITHUB_TOKEN or GITHUB_TOKEN");
      return console.log(JSON.stringify(await syncPullRequests(db, client, token), null, 2));
    }
    const engine = new Engine(db, client, { dryRun, sourcePath: v.source, outDir: v.out });
    const result = await engine.run();
    mkdirSync(join(projectDir, ".sfs"), { recursive: true });
    writeFileSync(join(projectDir, ".sfs/report.md"), runReport(db, client.config.id, result.started));
    console.log(JSON.stringify(result, null, 2));
    if ((result.generated.outcomes.dead ?? 0) + (result.generated.outcomes.retry ?? 0) + (result.processed.outcomes.dead ?? 0) + (result.processed.outcomes.retry ?? 0) > 0) {
      const failures = db.prepare("SELECT type, status, last_error FROM jobs WHERE client_id=? AND status IN ('dead','queued') AND last_error IS NOT NULL").all(client.config.id);
      throw new Error(`Some jobs failed: ${JSON.stringify(failures)}`);
    }
  } finally { db.close(); }
}
main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
