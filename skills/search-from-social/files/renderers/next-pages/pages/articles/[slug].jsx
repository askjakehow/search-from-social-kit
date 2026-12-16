// @ts-nocheck
import Head from 'next/head';
import { articles, clips } from '../../scripts/sfs-content.mjs';
export function getStaticPaths() { return { paths: articles().map(a => ({ params: { slug:a.slug } })), fallback:false }; }
export function getStaticProps({ params }) { const a = articles().find(a => a.slug === params.slug); return a ? { props:{ a, videos:clips('/articles/'+a.slug) } } : { notFound:true }; }
export default function Article({ a, videos }) { return <main><Head><title>{a.title}</title><meta name="description" content={a.metaDescription}/></Head><a href="/articles">Articles</a><article><h1>{a.h1}</h1><time>{a.datePublished}</time><div dangerouslySetInnerHTML={{__html:a.bodyHtml}}/>{a.video && <a href={a.video.url}>{a.video.caption}</a>}{a.faqs.map(f => <section key={f.q}><h2>{f.q}</h2><p>{f.a}</p></section>)}</article>{videos.map(c => <figure key={c.src || c.instagramUrl || c.caption}>{c.src ? <video controls preload="metadata" src={c.src} poster={c.poster || undefined} aria-label={c.description}/> : c.instagramUrl ? <a href={c.instagramUrl}>Watch the original post</a> : <p>Transcript-only source</p>}<figcaption>{c.caption}</figcaption></figure>)}</main>; }
