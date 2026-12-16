import { existsSync, readFileSync, readdirSync, mkdirSync, writeFileSync, lstatSync } from "node:fs";
import { dirname, join, resolve, relative } from "node:path";
import { ROOT } from "../config/index.js";
import { buildRendererPlan, detectRepo, type RepoFiles } from "./renderers.js";
export { detectRepo } from "./renderers.js";

export function snapshot(dir: string): RepoFiles {
  const files: RepoFiles = {};
  const walk = (root: string) => {
    for (const e of readdirSync(root, { withFileTypes: true })) {
      if (e.isSymbolicLink() || ["node_modules", ".git", ".sfs", ".next", "dist", "build", ".astro"].includes(e.name)) continue;
      const path = join(root, e.name);
      if (e.isDirectory()) walk(path);
      else if (e.name === ".gitignore" || /\.(?:json|[cm]?[jt]sx?|astro|html)$/.test(e.name)) files[relative(dir, path).split("\\").join("/")] = readFileSync(path, "utf8");
    }
  };
  walk(dir); return files;
}
export function detect(dir: string) { return detectRepo(snapshot(resolve(dir))); }
export interface InitOptions { dir?: string; yes?: boolean; dryRun?: boolean; source?: "folder" | "instagram"; force?: boolean }
export function init(options: InitOptions = {}) {
  const dir = resolve(options.dir ?? process.cwd()), existing = snapshot(dir), detection = detectRepo(existing);
  if (detection.framework === "unsupported") throw new Error(detection.message);
  const files = buildRendererPlan(existing, options.force);
  const example = JSON.parse(readFileSync(join(ROOT, "skills/search-from-social/files/sfs.config.json"), "utf8"));
  const pkg = JSON.parse(existing["package.json"]);
  const id = String(pkg.name ?? "website").replace(/^@/, "").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() || "website";
  const config = { ...example, id, name: pkg.name ?? "Your business", source: options.source ?? "folder", sourcePath: "sfs/sample-posts", articlesDir: detection.articlesDir, clipsDir: detection.videoDataDir, videosDir: detection.videosDir, articleBasePath: detection.articleBasePath };
  const put = (path: string, content: string) => { if (!(path in existing) || options.force) files[path] = content; };
  const ignore = existing[".gitignore"] ?? "";
  const additions = [".sfs/", ".env", "*.db", "*.db-shm", "*.db-wal"].filter(line => !ignore.split(/\r?\n/).includes(line));
  if (additions.length) files[".gitignore"] = ignore + (ignore && !ignore.endsWith("\n") ? "\n" : "") + additions.join("\n") + "\n";
  put("sfs.config.json", JSON.stringify(config, null, 2) + "\n");
  put(".github/workflows/sfs.yml", readFileSync(join(ROOT, "templates/github/sfs.yml"), "utf8"));
  put(`${detection.articlesDir}/fictional-coffee-sample.json`, readFileSync(join(ROOT, "skills/search-from-social/files/sample-article.json"), "utf8"));
  put(`${detection.videoDataDir}/fictional-coffee-sample.json`, readFileSync(join(ROOT, "skills/search-from-social/files/sample-clip.json"), "utf8"));
  for (const e of readdirSync(join(ROOT, "examples/sample-posts"))) put(`sfs/sample-posts/${e}`, readFileSync(join(ROOT, "examples/sample-posts", e), "utf8"));
  // A complete preflight avoids a partial install when a destination is a symlink.
  for (const path of Object.keys(files)) {
    let part = dir;
    for (const segment of path.split("/")) { part = join(part, segment); if (existsSync(part) && lstatSync(part).isSymbolicLink()) throw new Error(`Refusing symlink destination: ${path}`); }
  }
  const changes = Object.entries(files).filter(([path, content]) => existing[path] !== content && (!existsSync(join(dir, path)) || options.force || path === "package.json" || path === ".gitignore"));
  if (!options.dryRun && !options.yes) return { dir, detection, written: [], planned: changes.map(([path]) => path), message: "Review the plan, then run sfs init --yes to write it." };
  if (!options.dryRun) for (const [path, content] of changes) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), content); }
  return { dir, detection, written: options.dryRun ? [] : changes.map(([path]) => path), planned: changes.map(([path]) => path), message: options.dryRun ? "Dry run; no files changed." : "Setup ready. Build your site, then run sfs run --dry-run. Set secrets privately; see kit.yaml." };
}
