import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { init, detect } from "../src/init/index.js";
import { snapshot } from "../src/init/index.js";
import { buildRendererPlan } from "../src/init/renderers.js";
import { transform } from "esbuild";
import { ROOT } from "../src/config/index.js";
import { tmpDir } from "./helpers.js";
const sites = {
  "next-app": { dependencies: { next: "latest", react: "latest" }, path: "app/layout.jsx", code: "export default function Layout({children}) { return <html><body>{children}</body></html> }" },
  "next-pages": { dependencies: { next: "latest", react: "latest" }, path: "pages/index.jsx", code: "export default function Home() { return <h1>Fictional sample</h1> }" },
  "vite-react": { dependencies: { vite: "latest", react: "latest" }, path: "src/main.jsx", code: "console.log('Fictional sample')" },
  "astro": { dependencies: { astro: "latest" }, path: "src/pages/index.astro", code: "<h1>Fictional sample</h1>" },
};
function site(kind: keyof typeof sites) {
  const dir = tmpDir(kind + "-"), s = sites[kind];
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fictional-site", scripts: { build: kind === "vite-react" ? "vite build" : kind === "astro" ? "astro build" : "next build" }, dependencies: s.dependencies }));
  mkdirSync(dirname(join(dir, s.path)), { recursive: true }); writeFileSync(join(dir, s.path), s.code);
  return dir;
}
describe("framework setup", () => {
  for (const kind of Object.keys(sites) as (keyof typeof sites)[]) {
    it(`detects and installs ${kind} with renderable sample JSON`, () => {
      const dir = site(kind), before = readdirSync(dir);
      expect(init({ dir, dryRun: true }).written).toEqual([]); expect(readdirSync(dir)).toEqual(before);
      const plan = init({ dir, yes: true });
      expect(plan.written).toContain(".sfs-site.json");
      const d = detect(dir);
      expect(d.framework).toBe(kind.startsWith("next-") ? "next" : kind); expect(d.renderer).toBe(true);
      if (kind.startsWith("next-")) expect(d.nextRouter).toBe(kind === "next-app" ? "app" : "pages");
      expect(JSON.parse(readFileSync(join(dir, "sfs.config.json"), "utf8"))).toMatchObject({ publisher: "none", prCap: 2, draft: true });
      const result = JSON.parse(execFileSync(process.execPath, [join(ROOT, "bin/sfs.mjs"), "run", "--dry-run"], { cwd: dir, encoding: "utf8" }));
      expect(result.generated.processed).toBeGreaterThan(0);
      const manifest = JSON.parse(readFileSync(join(dir, ".sfs-site.json"), "utf8"));
      for (const path of manifest.rendererFiles) expect(existsSync(join(dir, path))).toBe(true);
    });
  }
  it("reruns preserve user edits and never duplicate the Vite build prefix", () => {
    const dir = site("vite-react"); init({ dir, yes: true });
    const renderer = join(dir, "scripts/sfs-render.mjs");
    writeFileSync(renderer, readFileSync(renderer, "utf8") + "\n// User edit\n");
    const before = readFileSync(renderer, "utf8"), pkg = readFileSync(join(dir, "package.json"), "utf8");
    expect(init({ dir, yes: true }).written).toEqual([]);
    expect(readFileSync(renderer, "utf8")).toBe(before); expect(readFileSync(join(dir, "package.json"), "utf8")).toBe(pkg);
    init({ dir, yes: true, force: true });
    expect(readFileSync(renderer, "utf8")).not.toContain("User edit");
    expect((JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).scripts.build.match(/sfs-render/g) ?? []).length).toBe(1);
  });
  it("refuses route conflicts before writing any files", () => {
    const dir = site("next-app"); mkdirSync(join(dir, "app/articles")); writeFileSync(join(dir, "app/articles/page.jsx"), "user code");
    expect(() => init({ dir, yes: true })).toThrow(/already exists/);
    expect(existsSync(join(dir, "sfs.config.json"))).toBe(false);
  });
  it("does not follow symlink destinations", () => {
    const dir = site("next-app"), outside = tmpDir("outside-"); symlinkSync(outside, join(dir, "scripts"));
    expect(() => init({ dir, yes: true })).toThrow(/symlink/); expect(readdirSync(outside)).toEqual([]);
  });
  it("detects a src app router and declines unsupported stacks", () => {
    const dir = site("next-app"); mkdirSync(join(dir, "src/app"), { recursive: true }); writeFileSync(join(dir, "src/app/layout.tsx"), "export default () => null");
    expect(detect(dir).nextRoot).toBe("src/app");
    const other = tmpDir("unsupported-"); writeFileSync(join(other, "package.json"), '{"name":"fictional"}');
    expect(() => init({ dir: other, yes: true })).toThrow(/isn't supported/);
  });
  it("renders real Vite article pages including transcript-only clips", () => {
    const dir = site("vite-react"); init({ dir, yes: true });
    execFileSync(process.execPath, ["scripts/sfs-render.mjs"], { cwd: dir });
    const page = readFileSync(join(dir, "public/articles/fictional-coffee-sample/index.html"), "utf8");
    expect(page).toContain("Fictional"); expect(page).toContain("Transcript-only source"); expect(page).not.toContain("<video");
    const article = join(dir, "content/sfs/articles/fictional-coffee-sample.json");
    const data = JSON.parse(readFileSync(article, "utf8")); data.bodyHtml = '<p onclick="alert(1)">bad</p>'; writeFileSync(article, JSON.stringify(data));
    expect(() => execFileSync(process.execPath, ["scripts/sfs-render.mjs"], { cwd: dir, stdio: "pipe" })).toThrow();
  });
  for (const kind of Object.keys(sites) as (keyof typeof sites)[]) {
    it(`ships the working reference files for ${kind}`, async () => {
      const dir = site(kind), files = buildRendererPlan(snapshot(dir));
      for (const [path, content] of Object.entries(files)) {
        if (path === "package.json") continue; // Adapt the build command; keep the site's own package.
        expect(readFileSync(join(ROOT, "skills/search-from-social/files/renderers", kind, path), "utf8")).toBe(content);
        if (path.endsWith(".jsx")) {
          const result = await transform(content, { loader: "jsx" });
          expect(result.warnings).toEqual([]);
        }
      }
    });
  }
});
