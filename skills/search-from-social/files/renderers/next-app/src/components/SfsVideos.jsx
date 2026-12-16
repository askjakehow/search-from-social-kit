// @ts-nocheck
import { clips } from '../../scripts/sfs-content.mjs';
export default function SfsVideos({ route }) { return <section aria-label="Videos">{clips(route).map(c => <figure key={c.src || c.instagramUrl || c.caption}>{c.src ? <video controls preload="metadata" src={c.src} poster={c.poster || undefined} aria-label={c.description}/> : c.instagramUrl ? <a href={c.instagramUrl}>Watch the original post</a> : <p>Transcript-only source</p>}<figcaption>{c.caption}</figcaption></figure>)}</section>; }
