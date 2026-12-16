// @ts-nocheck
import { articles } from '../../scripts/sfs-content.mjs';
import Videos from '../../src/components/SfsVideos.jsx';
export const metadata = { title: 'Articles' };
export default function Articles() { return <main><a href="/">Home</a><h1>Articles</h1><Videos route="/articles"/><ul>{articles().map(a => <li key={a.slug}><a href={"/articles/"+a.slug}>{a.title}</a></li>)}</ul></main>; }
