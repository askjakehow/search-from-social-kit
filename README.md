# Search From Social

Turn your Instagram into a living website.
Your own posts become useful articles and video clips on your own website.
Review local drafts first, then choose whether to receive draft pull requests.

## What you need

- A website in a GitHub repository, built with Next.js, Vite + React, or Astro.
- An Instagram Business or Creator account, or a folder/export of your own posts.
- An Anthropic API key or an OpenAI-compatible key for live writing. Samples need no keys.
- Node.js 24 recommended (22.13 or newer supported). Your coding assistant can handle installation.

## Paste this into your AI

Use Claude Code, Codex, or Cursor in your website project:

```text
Install the Search From Social skill from github.com/askjakehow/search-from-social-kit
into this website repo and follow its AGENT.md. Start in draft-only mode using the
sample posts, then help me connect my Instagram. Never ask me to paste keys into chat.
```

The skill can also be installed with `npx skills add askjakehow/search-from-social-kit`.
The engine and editable website files are included; no hosted account is needed.

## Manual quickstart

1. Open a terminal in your website folder. Install the kit from GitHub (the npm package is not published yet):

   ```sh
   npm install --save-dev github:askjakehow/search-from-social-kit
   npx sfs detect
   npx sfs init --dry-run
   npx sfs init --yes
   ```

2. Check the new `/articles` page by building your website:

   ```sh
   npm run build
   ```

   The installer adds a clearly fictional sample article and clip, the website renderer,
   `sfs.config.json`, `.sfs-site.json`, a sample-post folder, and an Actions workflow.
   Vite gets real HTML article pages generated before its existing build.
   Running init again preserves your files; `--force` explicitly replaces generated files.

3. Try the engine, with no account connection or keys:

   ```sh
   npx sfs run --dry-run
   ```

   Open `.sfs/drafts/<article-name>/article.json`, `clip.json`, and `qa.json`.
   These are local drafts. No pull request opens and no paid API is called.
   `--out /path/to/drafts` changes the destination. The fictional fixtures include
   useful posts, a claim held for review, and a promotion that is skipped.

4. In `sfs.config.json`, replace the example business name, website address, location,
   and topic keywords with your own. Set `source` to `instagram`, or keep `folder`
   and set `sourcePath` to your own folder. Remove the two `fictional-coffee-sample.json`
   files in `content/sfs/articles` and `content/sfs/clips` when you finish checking the site.
   Keep `publisher: "none"` while you check live drafts.

5. Choose a writer in `llm`. For Anthropic, use `provider: "anthropic"` and a supported
   model, such as `claude-sonnet-5-5`. For an OpenAI-compatible service, use
   `provider: "openai"`, your provider's model name, and `llm.prices` from its price list.
   See [costs and model setup](docs/COSTS.md). Add keys privately as environment variables
   or GitHub Actions secrets; never put them in a chat or config file. Then run `npx sfs run`.

6. When you want website changes proposed, set `publisher: "pull_request"`,
   `repo: "your-owner/your-website"`, and the correct `baseBranch`. Keep `draft: true`
   and `prCap: 2`. Add the GitHub permissions below. Run the workflow from the
   website repo's **Actions → Search From Social → Run workflow** menu.
   The scheduled workflow runs daily and keeps its private engine state in Actions cache.
   Local drafts are downloadable as workflow artifacts.

To work on this kit itself: clone it, run `npm install`, `npm run typecheck`, `npm test`,
and `npm run demo`. Use `npm run sfs -- init --yes --dir /path/to/website` from this checkout.
Do not publish the package as part of setup.

## Connect your own Instagram

**Verify against Meta's current docs.** Labels and access rules change.

1. Create a Meta developer app and leave it in Development mode.
2. Add the Instagram API product and choose **API setup with Instagram login**.
3. Add your own public Business/Creator account as an Instagram tester/app role,
   accept any invitation, and log in to that account to generate a token.
4. Save the Instagram-scoped account ID as `IG_USER_ID` and the token as
   `IG_ACCESS_TOKEN`. Request `instagram_business_basic` for reading your media.
5. Use a long-lived token (60 days). If the generated token is short-lived,
   exchange it using Meta's server-side flow. Refresh it while it is valid and at
   least 24 hours old, before its 60-day expiry; save the refreshed value privately.

Reading your own role-added account uses Standard Access and does not need App Review.
Serving other people's accounts needs the appropriate review/access.
This kit polls your own feed videos; it does not post to Instagram.
See [the token guide](docs/INSTAGRAM-TOKEN.md), based on
[Meta's account setup](https://developers.facebook.com/documentation/instagram-platform/create-an-instagram-app)
and [login/token documentation](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login).

## Use a folder instead

Request Instagram's **Download your information** in JSON format and unzip it.
Point `sourcePath` at the export root, keeping the `media` folders in place.
HTML exports and ZIP files must be converted/unzipped first.
The reader understands post arrays with `media[].uri`, captions in `title`,
and `creation_timestamp`. Export formats vary: if yours differs, use sidecars.

A plain folder works too:

```text
my-post.caption.txt       Your own caption
my-post.vtt               Your transcript (or my-post.transcript.txt)
my-post.mp4               Optional video
```

A caption-only `.caption.txt`, a standalone `.txt`, or `.vtt` works with no video.
Sidecars are free. Speech without sidecars can use Whisper through `OPENAI_API_KEY`
when ffmpeg is installed. The sample folder shows the exact naming.

## GitHub permissions and previews

For the built-in `GITHUB_TOKEN`, enable **Settings → Actions → General → Workflow
permissions → Allow GitHub Actions to create and approve pull requests**.
The template requests `contents: write` and `pull-requests: write`.

PRs from `GITHUB_TOKEN` do not automatically trigger the usual workflows/Vercel previews;
GitHub's current behavior can leave some PR checks awaiting manual approval.
For automatic checks/previews, use a fine-grained PAT stored as `SFS_GITHUB_TOKEN`,
scoped to this website with **Contents: Read and write** and **Pull requests: Read and write**.
Preview hosting still needs its normal repository integration and permissions.
See [GitHub token setup](docs/GITHUB-TOKEN.md) and
[GitHub's workflow trigger rules](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow).

## Safety

Local drafts are the default. Nothing merges without you.
PR mode proposes draft PRs on `sfs/<article-name>`, with at most two open by default.
QA failures stay local; borderline or regulated source claims are held for review.
Mock/demo output is visibly labeled and needs editing. No code in v1 merges PRs.
Keep private exports and `.sfs` out of your public repository.

## FAQ

**Will every post become an article?** No. Thin promotions, duplicate material,
unsupported claims, and off-topic posts are skipped or held. Similar topic/angle
posts can be grouped into one draft. Read the decisions in the run output.

**Does this change my homepage?** It adds article routes and a clip component.
Your agent can adapt their styling and add navigation links.

**What if my website already has an articles page?** Init stops on conflicting
routes. Ask your agent to adapt the reference files to your existing site.

**Can I try it for free?** Yes. The synthetic demo uses a local mock writer.
Live writing and optional transcription use your own provider account and budget.

**Does this guarantee traffic?** No. It creates source-grounded drafts to review,
with search evidence labeled honestly. Search rankings are never guaranteed.

**What is in the repo?** The engine, framework templates, agent skill, synthetic
fixtures, and docs. See [architecture](docs/ARCHITECTURE.md) and the
[website JSON contract](docs/SITE-CONTRACT.md). MIT licensed, copyright 2026 Jake Howard.

Don't want to manage tokens? searchfromsocial.com does the two-click version.
