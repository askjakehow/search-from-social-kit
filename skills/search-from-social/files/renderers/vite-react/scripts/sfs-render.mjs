import { mkdirSync, writeFileSync } from 'node:fs';
import { articles, clips } from './sfs-content.mjs';
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const media = u => /^(?:https:\/\/|\/(?!\/))/.test(String(u)) ? esc(u) : '';
const videos = route => clips(route).map(c => '<figure>'+(c.src ? '<video controls preload="metadata" src="'+media(c.src)+'" poster="'+media(c.poster)+'" aria-label="'+esc(c.description)+'"></video>' : c.instagramUrl ? '<a href="'+media(c.instagramUrl)+'">Watch the original post</a>' : '<p>Transcript-only source</p>')+'<figcaption>'+esc(c.caption)+'</figcaption></figure>').join('');
const page = (title, description, body) => '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>'+esc(title)+'</title><meta name="description" content="'+esc(description)+'"></head><body><main style="max-width:760px;margin:40px auto;padding:16px;font-family:system-ui"><a href="/">Home</a> · <a href="/articles/">Articles</a>'+body+'</main></body></html>';
const write = (dir, html) => { mkdirSync(dir,{recursive:true}); writeFileSync(dir+'/index.html',html); };
const all = articles();
write('public/articles', page('Articles', 'Articles and videos from our team.', '<h1>Articles</h1>'+videos('/articles')+'<ul>'+all.map(a => '<li><a href="/articles/'+encodeURIComponent(a.slug)+'/">'+esc(a.title)+'</a></li>').join('')+'</ul>'));
for (const a of all) {
  if (!/^[a-z0-9-]+$/.test(a.slug)) throw new Error('Invalid article slug');
  write('public/articles/'+a.slug, page(a.title,a.metaDescription,'<article><h1>'+esc(a.h1)+'</h1><p>'+esc(a.datePublished)+'</p>'+a.bodyHtml+(a.video ? '<p><a href="'+media(a.video.url)+'">'+esc(a.video.caption)+'</a></p>' : '')+(a.faqs ?? []).map(f => '<h2>'+esc(f.q)+'</h2><p>'+esc(f.a)+'</p>').join('')+'</article>'+videos('/articles/'+a.slug)));
}
