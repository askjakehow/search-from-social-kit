// @ts-nocheck
import Head from 'next/head';
import { articles, clips } from '../../scripts/sfs-content.mjs';
export function getStaticProps() { return { props: { all: articles(), videos: clips('/articles') } }; }
export default function Articles({ all, videos }) { return <main><Head><title>Articles</title></Head><a href="/">Home</a><h1>Articles</h1>{videos.map(c => <figure key={c.src || c.instagramUrl || c.caption}>{c.src ? <video controls preload="metadata" src={c.src} poster={c.poster || undefined} aria-label={c.description}/> : c.instagramUrl ? <a href={c.instagramUrl}>Watch the original post</a> : <p>Transcript-only source</p>}<figcaption>{c.caption}</figcaption></figure>)}<ul>{all.map(a => <li key={a.slug}><a href={"/articles/"+a.slug}>{a.title}</a></li>)}</ul></main>; }
