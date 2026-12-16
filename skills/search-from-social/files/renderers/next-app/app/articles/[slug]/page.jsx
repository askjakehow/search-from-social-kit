// @ts-nocheck
import { notFound } from 'next/navigation';
import { articles } from '../../../scripts/sfs-content.mjs';
import Videos from '../../../src/components/SfsVideos.jsx';
export function generateStaticParams() { return articles().map(a => ({ slug: a.slug })); }
export async function generateMetadata({ params }) { const { slug } = await params; const a = articles().find(a => a.slug === slug); return a ? { title: a.title, description: a.metaDescription } : {}; }
export default async function Article({ params }) { const { slug } = await params; const a = articles().find(a => a.slug === slug); if (!a) notFound(); return <main><a href="/articles">Articles</a><article><h1>{a.h1}</h1><time>{a.datePublished}</time><div dangerouslySetInnerHTML={{__html:a.bodyHtml}}/>{a.video && <a href={a.video.url}>{a.video.caption}</a>}{a.faqs.map(f => <section key={f.q}><h2>{f.q}</h2><p>{f.a}</p></section>)}</article><Videos route={"/articles/"+a.slug}/></main>; }
