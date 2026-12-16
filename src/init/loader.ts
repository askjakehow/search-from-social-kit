/** Shared server/build-time loader used by every framework reference renderer. */
export function loaderFor(articlesDir: string, clipsDir: string) {
  return `// Search From Social JSON contract. Review content before merging.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const read = dir => existsSync(resolve(dir)) ? readdirSync(resolve(dir)).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(resolve(dir, f), 'utf8'))) : [];
const safeUrl = u => u == null || /^(?:https:\\/\\/|\\/(?!\\/))/.test(String(u));
const safeHtml = html => typeof html === 'string' && !html.replace(/<[^>]*>/g, tag => {
  if (/^<\\/?(?:p|h2|h3|ul|ol|li|strong|em|br|blockquote)\\s*\\/?>$/i.test(tag) || /^<\\/a\\s*>$/i.test(tag)) return '';
  if (/^<a\\s+href="(?:\\/(?!\\/)[^"<>\\s]*|https:\\/\\/[^"<>\\s]+)"\\s*>$/i.test(tag)) return '';
  return '<unsafe>';
}).includes('<');
export const articles = () => read(${JSON.stringify(articlesDir)}).map(a => {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(a.slug) || !safeHtml(a.bodyHtml) || !safeUrl(a.video?.url) || typeof a.datePublished !== 'string' || !Array.isArray(a.faqs)) throw new Error('Invalid or unsafe SFS article JSON');
  return a;
}).sort((a,b) => b.datePublished.localeCompare(a.datePublished));
export const clips = route => read(${JSON.stringify(clipsDir)}).filter(c => {
  if (typeof c.route !== 'string' || !safeUrl(c.src) || !safeUrl(c.poster) || !safeUrl(c.instagramUrl)) throw new Error('Invalid or unsafe SFS clip JSON');
  return c.route.replace(/\\/$/, '') === route.replace(/\\/$/, '');
});
`;
}
