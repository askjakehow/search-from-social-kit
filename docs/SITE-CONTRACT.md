# Website JSON contract (version 1)

The site owns its renderer. The kit proposes one article and one clip JSON file
per slug. Defaults: `content/sfs/articles/<slug>.json` and
`content/sfs/clips/<slug>.json`. `.sfs-site.json` records actual folders,
`videosDir`, `/articles` base path and renderer file paths. The installer includes
fictional examples and reads all `.json` files in these folders.

| Article field | Type | Meaning |
| --- | --- | --- |
| slug | string | Lowercase words/digits joined by single hyphens; filename stem and route suffix |
| title, h1, metaDescription | string | Search title, visible heading, description |
| bodyHtml | string | Article body using the safe subset below |
| faqs | array of `{q: string, a: string}` | Plain text question/answer pairs |
| takeaways | string[] | Plain text summary points already supported in the body |
| video | `{url: string, caption: string}` or null | Link to the original owned source |
| datePublished, dateModified | string | ISO 8601 timestamps |
| readMinutes | number | Estimated reading time |

| Clip field | Type | Meaning |
| --- | --- | --- |
| route | string | One site route; defaults to `/articles/<slug>` |
| src | string or null | Website media URL; null means transcript/caption-only |
| poster | string or null | Optional website poster URL |
| caption, description | string | Plain text visible caption and accessible description |
| uploadDate | string | ISO 8601 timestamp |
| durationSeconds | number or null | Measured duration when available |
| instagramUrl | string or null | Original post link when supplied |

`src`, `poster`, and source links use HTTPS or a root-relative path beginning
with a single slash. A null `src` shows the source link or a transcript-only
label, never an empty video player. Downloaded media is copied under
`public/sfs-videos/<source-id>.<extension>`; the URL omits `public/`.
Instagram CDN URLs expire, so they are not used as permanent video sources.

Allowed HTML tags: p, h2, h3, ul, ol, li, strong, em, br, blockquote, a.
Only `a` may have an attribute: a double-quoted `href` using HTTPS or a
single-slash local path. No scripts, event handlers, styles, iframes or H1s.
The engine QA and reference loaders reject unsafe markup. Text metadata and
FAQ values are escaped by framework rendering (or the Vite HTML renderer).
Review generated claims and links before merging, even when QA passes.

A local draft folder contains `article.json`, `clip.json`, `qa.json`, and
`proposal.json`; the proposal names the website destinations. Media bytes,
when present, are in `media/`. Local draft files are not automatically copied
into the site. To preview manually, review the QA report, copy the two JSON
files to the destinations in the proposal, copy its media assets to the configured
public folder, and build. PR mode proposes those same files atomically in one tree.

Only merged website content should appear on the public site. Samples are
fictional and should be removed before launch. Link the articles index from
existing site navigation as appropriate. Stock Next.js metadata, HTML titles
and descriptions are included; adapt canonical URLs, sitemap and structured
data to the site's existing conventions.
