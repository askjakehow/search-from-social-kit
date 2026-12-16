import { posix } from "node:path";
import { z } from "zod";
import { loaderFor } from "./loader.js";

/** A bounded snapshot: path -> UTF-8 content (empty for files whose content wasn't read). */
export type RepoFiles = Record<string, string>;
export interface SiteDetection {
  framework: "next" | "vite-react" | "astro" | "unsupported";
  articlesDir: string; videoDataDir: string; videosDir: string; articleBasePath: string;
  renderer: boolean; message: string;
  nextRouter?: "app" | "pages";
  nextRoot?: string;
}

const safeDir = z.string().regex(/^[\w-]+(?:\/[\w.-]+)*$/).refine((s) => !s.split("/").some((p) => p === "." || p === ".."));
const Manifest = z.object({
  version: z.literal(1), articlesDir: safeDir, videoDataDir: safeDir, videosDir: safeDir.refine((s) => s.startsWith("public/")),
  articleBasePath: z.string().regex(/^\/[\w-]+$/), rendererFiles: z.array(z.string().refine(p => !p.startsWith("/") && !p.split("/").some(x => x === ".." || x === "."))).min(1).max(20),
});
const parse = (s?: string) => { try { return JSON.parse(s ?? ""); } catch { return null; } };
const Article = z.object({ slug: z.string(), title: z.string(), h1: z.string(), metaDescription: z.string(), bodyHtml: z.string(), faqs: z.array(z.object({ q: z.string(), a: z.string() })), takeaways: z.array(z.string()), video: z.object({ url: z.string(), caption: z.string() }).nullable(), datePublished: z.string(), dateModified: z.string(), readMinutes: z.number() });
const Clip = z.object({ route: z.string(), src: z.string().nullable(), poster: z.string().nullable(), caption: z.string(), description: z.string(), uploadDate: z.string(), durationSeconds: z.number().nullable(), instagramUrl: z.string().nullable() });

export function detectRepo(files: RepoFiles): SiteDetection {
  const pkg = parse(files["package.json"]);
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies };
  const paths = Object.keys(files);
  const has = (re: RegExp) => paths.some((p) => re.test(p));
  const framework = deps.next || has(/^next\.config\./) ? "next" : deps.astro || has(/^astro\.config\./) ? "astro"
    : (deps.vite || has(/^vite\.config\./)) && deps.react ? "vite-react" : "unsupported";
  const contractDir = (schema: typeof Article | typeof Clip, re: RegExp) => {
    const groups = new Map<string, string[]>();
    for (const p of paths.filter((p) => /\.json$/.test(p) && re.test(p))) {
      const dir = posix.dirname(p);
      if (!safeDir.safeParse(dir).success) continue;
      groups.set(dir, [...(groups.get(dir) ?? []), p]);
    }
    return [...groups].filter(([_, items]) => items.every((p) => schema.safeParse(parse(files[p])).success)).map(([dir]) => dir).sort()[0];
  };
  const manifest = Manifest.safeParse(parse(files[".sfs-site.json"]));
  const m = manifest.success ? manifest.data : null;
  const articlesDir = m?.articlesDir ?? contractDir(Article, /(?:articles?|blog|posts?)\//) ?? "content/sfs/articles";
  const videoDataDir = m?.videoDataDir ?? contractDir(Clip, /(?:videos?|clips?)\//) ?? "content/sfs/clips";
  const videosDir = m?.videosDir ?? paths.find((p) => /^public\/(?:social-videos|videos|clips)\//.test(p))?.split("/").slice(0, 2).join("/") ?? "public/sfs-videos";
  const code = paths.filter((p) => /\.(?:[cm]?[jt]sx?|astro)$/.test(p) && !/(?:^|\/)(?:node_modules|tests?|__tests__)\//.test(p)).map((p) => files[p]).join("\n");
  const articleBasePath = m?.articleBasePath ?? (has(/^(?:src\/)?(?:app|pages)\/blog\/(?:\[|page|index)/) || /["'`]\/blog\/(?:\:slug|\*)/.test(code) ? "/blog" : "/articles");
  const app = has(/^src\/app\/(?:layout|page)\.[jt]sx?$/) ? "src/app" : has(/^app\/(?:layout|page)\.[jt]sx?$/) ? "app" : undefined;
  const pages = has(/^src\/pages\/(?:index|_app)\.[jt]sx?$/) ? "src/pages" : has(/^pages\/(?:index|_app)\.[jt]sx?$/) ? "pages" : undefined;
  // A folder alone isn't a renderer. Require source that reads both contracts and displays their fields.
  const reads = (dir: string) => code.includes(dir) || code.includes(dir.replace(/^src\//, ""));
  const base = articleBasePath.slice(1);
  const nativeRoute = framework === "next" ? has(new RegExp(`^(?:src/)?(?:app/${base}/\\[[^/]+\\]/page\\.[jt]sx?|pages/${base}/\\[[^/]+\\]\\.[jt]sx?)$`))
    : framework === "astro" ? has(new RegExp(`^src/pages/${base}/\\[[^/]+\\]\\.astro$`)) : framework === "vite-react" && (!!m || new RegExp(`["'\x60]${articleBasePath}/(?:\\:slug|\\*)`).test(code));
  const renderer = framework !== "unsupported" && !!nativeRoute && reads(articlesDir) && reads(videoDataDir) && /bodyHtml/.test(code) && /(?:\.route|\["route"\])/.test(code)
    && (!m || m.rendererFiles.every((p) => p in files));
  const message = framework === "unsupported" ? "This stack isn't supported for automatic setup yet. We support Next.js, Vite with React, and Astro. Ask your coding agent to adapt the JSON contract."
    : renderer ? "Your site can show articles and video clips."
    : "Your site needs a small renderer before articles can run. Review the site setup changes, then build the site.";
  return { framework, articlesDir, videoDataDir, videosDir, articleBasePath, renderer, message, ...(framework === "next" ? { nextRouter: app ? "app" : "pages", nextRoot: app ?? pages } : {}) };
}

export function buildRendererPlan(existing: RepoFiles, force = false): RepoFiles {
  const d = detectRepo(existing);
  if (d.framework === "unsupported") throw new Error(d.message);
  const files: RepoFiles = {};
  if (d.renderer && !force) return files;
  const add = (path: string, body: string) => {
    if (!force && path in existing) throw new Error(`Automatic setup would replace ${path}. Ask your coding agent to adapt the existing page.`);
    files[path] = body;
  };
  for (const dir of [d.articlesDir, d.videoDataDir, d.videosDir]) if (!Object.keys(existing).some((p) => p.startsWith(`${dir}/`))) add(`${dir}/.gitkeep`, "");
  const base = d.articleBasePath.slice(1);
  const loaderPath = "scripts/sfs-content.mjs";
  const loader = loaderFor(d.articlesDir, d.videoDataDir);
  add(loaderPath, loader);
  const rel = (from: string, to: string) => { const r = posix.relative(posix.dirname(from), to); return r.startsWith(".") ? r : `./${r}`; };
  if (d.framework === "vite-react") {
    const pkg = parse(existing["package.json"]);
    if (!pkg?.scripts?.build || /(?:--config|--root|(?:^|\s)cd\s)/.test(pkg.scripts.build) || /publicDir\s*:|base\s*:/.test(Object.keys(existing).filter((p) => /^vite\.config\./.test(p)).map((p) => existing[p]).join("\n"))) throw new Error("This Vite site uses a custom build or public path. Ask your coding agent to adapt its renderer.");
    if (!force && Object.keys(existing).some((p) => p.startsWith(`public/${base}/`))) throw new Error(`The public/${base}/ route already exists. Ask your coding agent to adapt it.`);
    // Vite copies public/ to dist. Generate real HTML pages before its existing build; no router rewrite.
    add("scripts/sfs-render.mjs", `import { mkdirSync, writeFileSync } from 'node:fs';\nimport { articles, clips } from './sfs-content.mjs';\nconst esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));\nconst media = u => /^(?:https:\\/\\/|\\/(?!\\/))/.test(String(u)) ? esc(u) : '';\nconst videos = route => clips(route).map(c => '<figure>'+(c.src ? '<video controls preload="metadata" src="'+media(c.src)+'" poster="'+media(c.poster)+'" aria-label="'+esc(c.description)+'"></video>' : c.instagramUrl ? '<a href="'+media(c.instagramUrl)+'">Watch the original post</a>' : '<p>Transcript-only source</p>')+'<figcaption>'+esc(c.caption)+'</figcaption></figure>').join('');\nconst page = (title, description, body) => '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>'+esc(title)+'</title><meta name="description" content="'+esc(description)+'"></head><body><main style="max-width:760px;margin:40px auto;padding:16px;font-family:system-ui"><a href="/">Home</a> · <a href="${d.articleBasePath}/">Articles</a>'+body+'</main></body></html>';\nconst write = (dir, html) => { mkdirSync(dir,{recursive:true}); writeFileSync(dir+'/index.html',html); };\nconst all = articles();\nwrite('public/${base}', page('Articles', 'Articles and videos from our team.', '<h1>Articles</h1>'+videos('${d.articleBasePath}')+'<ul>'+all.map(a => '<li><a href="${d.articleBasePath}/'+encodeURIComponent(a.slug)+'/">'+esc(a.title)+'</a></li>').join('')+'</ul>'));\nfor (const a of all) {\n  if (!/^[a-z0-9-]+$/.test(a.slug)) throw new Error('Invalid article slug');\n  write('public/${base}/'+a.slug, page(a.title,a.metaDescription,'<article><h1>'+esc(a.h1)+'</h1><p>'+esc(a.datePublished)+'</p>'+a.bodyHtml+(a.video ? '<p><a href="'+media(a.video.url)+'">'+esc(a.video.caption)+'</a></p>' : '')+(a.faqs ?? []).map(f => '<h2>'+esc(f.q)+'</h2><p>'+esc(f.a)+'</p>').join('')+'</article>'+videos('${d.articleBasePath}/'+a.slug)));\n}\n`);
    files["package.json"] = JSON.stringify({ ...pkg, scripts: { ...pkg.scripts, build: `node scripts/sfs-render.mjs && ${pkg.scripts.build.replace(/^(?:node scripts\/sfs-render\.mjs && )+/, "")}` } }, null, 2) + "\n";
  } else if (d.framework === "next") {
    if (!d.nextRoot) throw new Error("Next.js was detected, but its app/pages router wasn't found. Ask your coding agent to adapt this site.");
    const root = d.nextRoot;
    if (!force && Object.keys(existing).some((p) => p.startsWith(`${root}/${base}/`) || new RegExp(`^${root}/${base}\\.[jt]sx?$`).test(p))) throw new Error(`The ${d.articleBasePath} route already exists. Ask your coding agent to adapt it.`);
    const videosPath = "src/components/SfsVideos.jsx";
    if (d.nextRouter === "app") {
      add(videosPath, `// @ts-nocheck\nimport { clips } from '${rel(videosPath, loaderPath)}';\nexport default function SfsVideos({ route }) { return <section aria-label="Videos">{clips(route).map(c => <figure key={c.src || c.instagramUrl || c.caption}>{c.src ? <video controls preload="metadata" src={c.src} poster={c.poster || undefined} aria-label={c.description}/> : c.instagramUrl ? <a href={c.instagramUrl}>Watch the original post</a> : <p>Transcript-only source</p>}<figcaption>{c.caption}</figcaption></figure>)}</section>; }\n`);
      const index = `${root}/${base}/page.jsx`, article = `${root}/${base}/[slug]/page.jsx`;
      add(index, `// @ts-nocheck\nimport { articles } from '${rel(index, loaderPath)}';\nimport Videos from '${rel(index, videosPath)}';\nexport const metadata = { title: 'Articles' };\nexport default function Articles() { return <main><a href="/">Home</a><h1>Articles</h1><Videos route="${d.articleBasePath}"/><ul>{articles().map(a => <li key={a.slug}><a href={${JSON.stringify(d.articleBasePath + "/")}+a.slug}>{a.title}</a></li>)}</ul></main>; }\n`);
      add(article, `// @ts-nocheck\nimport { notFound } from 'next/navigation';\nimport { articles } from '${rel(article, loaderPath)}';\nimport Videos from '${rel(article, videosPath)}';\nexport function generateStaticParams() { return articles().map(a => ({ slug: a.slug })); }\nexport async function generateMetadata({ params }) { const { slug } = await params; const a = articles().find(a => a.slug === slug); return a ? { title: a.title, description: a.metaDescription } : {}; }\nexport default async function Article({ params }) { const { slug } = await params; const a = articles().find(a => a.slug === slug); if (!a) notFound(); return <main><a href="${d.articleBasePath}">Articles</a><article><h1>{a.h1}</h1><time>{a.datePublished}</time><div dangerouslySetInnerHTML={{__html:a.bodyHtml}}/>{a.video && <a href={a.video.url}>{a.video.caption}</a>}{a.faqs.map(f => <section key={f.q}><h2>{f.q}</h2><p>{f.a}</p></section>)}</article><Videos route={${JSON.stringify(d.articleBasePath + "/")}+a.slug}/></main>; }\n`);
    } else {
      const index = `${root}/${base}/index.jsx`, article = `${root}/${base}/[slug].jsx`;
      add(index, `// @ts-nocheck\nimport Head from 'next/head';\nimport { articles, clips } from '${rel(index, loaderPath)}';\nexport function getStaticProps() { return { props: { all: articles(), videos: clips('${d.articleBasePath}') } }; }\nexport default function Articles({ all, videos }) { return <main><Head><title>Articles</title></Head><a href="/">Home</a><h1>Articles</h1>{videos.map(c => <figure key={c.src || c.instagramUrl || c.caption}>{c.src ? <video controls preload="metadata" src={c.src} poster={c.poster || undefined} aria-label={c.description}/> : c.instagramUrl ? <a href={c.instagramUrl}>Watch the original post</a> : <p>Transcript-only source</p>}<figcaption>{c.caption}</figcaption></figure>)}<ul>{all.map(a => <li key={a.slug}><a href={${JSON.stringify(d.articleBasePath + "/")}+a.slug}>{a.title}</a></li>)}</ul></main>; }\n`);
      add(article, `// @ts-nocheck\nimport Head from 'next/head';\nimport { articles, clips } from '${rel(article, loaderPath)}';\nexport function getStaticPaths() { return { paths: articles().map(a => ({ params: { slug:a.slug } })), fallback:false }; }\nexport function getStaticProps({ params }) { const a = articles().find(a => a.slug === params.slug); return a ? { props:{ a, videos:clips('${d.articleBasePath}/'+a.slug) } } : { notFound:true }; }\nexport default function Article({ a, videos }) { return <main><Head><title>{a.title}</title><meta name="description" content={a.metaDescription}/></Head><a href="${d.articleBasePath}">Articles</a><article><h1>{a.h1}</h1><time>{a.datePublished}</time><div dangerouslySetInnerHTML={{__html:a.bodyHtml}}/>{a.video && <a href={a.video.url}>{a.video.caption}</a>}{a.faqs.map(f => <section key={f.q}><h2>{f.q}</h2><p>{f.a}</p></section>)}</article>{videos.map(c => <figure key={c.src || c.instagramUrl || c.caption}>{c.src ? <video controls preload="metadata" src={c.src} poster={c.poster || undefined} aria-label={c.description}/> : c.instagramUrl ? <a href={c.instagramUrl}>Watch the original post</a> : <p>Transcript-only source</p>}<figcaption>{c.caption}</figcaption></figure>)}</main>; }\n`);
    }
  } else {
    if (!force && Object.keys(existing).some((p) => p.startsWith(`src/pages/${base}/`) || p === `src/pages/${base}.astro`)) throw new Error(`The ${d.articleBasePath} route already exists. Ask your coding agent to adapt it.`);
    const videosPath = "src/components/SfsVideos.astro";
    add(videosPath, `---\nimport { clips } from '${rel(videosPath, loaderPath)}';\nconst videos = clips(Astro.props.route);\n---\n<section aria-label="Videos">{videos.map(c => <figure>{c.src ? <video controls preload="metadata" src={c.src} poster={c.poster || undefined} aria-label={c.description}/> : c.instagramUrl ? <a href={c.instagramUrl}>Watch the original post</a> : <p>Transcript-only source</p>}<figcaption>{c.caption}</figcaption></figure>)}</section>\n`);
    const index = `src/pages/${base}/index.astro`, article = `src/pages/${base}/[slug].astro`;
    add(index, `---\nimport { articles } from '${rel(index, loaderPath)}';\nimport Videos from '${rel(index, videosPath)}';\nconst all = articles();\n---\n<html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width"/><title>Articles</title></head><body><main><a href="/">Home</a><h1>Articles</h1><Videos route="${d.articleBasePath}"/><ul>{all.map(a => <li><a href={${JSON.stringify(d.articleBasePath + "/")}+a.slug}>{a.title}</a></li>)}</ul></main></body></html>\n`);
    add(article, `---\nimport { articles } from '${rel(article, loaderPath)}';\nimport Videos from '${rel(article, videosPath)}';\nexport function getStaticPaths() { return articles().map(a => ({ params:{ slug:a.slug }, props:{ a } })); }\nconst { a } = Astro.props;\n---\n<html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width"/><title>{a.title}</title><meta name="description" content={a.metaDescription}/></head><body><main><a href="${d.articleBasePath}">Articles</a><article><h1>{a.h1}</h1><time>{a.datePublished}</time><div set:html={a.bodyHtml}/>{a.video && <a href={a.video.url}>{a.video.caption}</a>}{a.faqs.map(f => <section><h2>{f.q}</h2><p>{f.a}</p></section>)}</article><Videos route={${JSON.stringify(d.articleBasePath + "/")}+a.slug}/></main></body></html>\n`);
  }
  add(".sfs-site.json", JSON.stringify({ version: 1, articlesDir: d.articlesDir, videoDataDir: d.videoDataDir, videosDir: d.videosDir, articleBasePath: d.articleBasePath,
    rendererFiles: Object.keys(files).filter((p) => !p.endsWith(".gitkeep") && p !== "package.json") }, null, 2) + "\n");
  return files;
}
