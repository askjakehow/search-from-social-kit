# Search From Social agent runbook

1. Inspect the website's package.json and existing routes. Install the engine as
   a dev dependency from `github:askjakehow/search-from-social-kit` if needed.
   Run `npx sfs detect` and `npx sfs init --dry-run`. Supported stacks are
   Next.js app/pages, Vite + React, and Astro. Stop on unsupported stacks or route
   conflicts and propose an adaptation using the JSON contract.
2. Ask only for decisions not already given: source (own Instagram Graph token,
   unzipped JSON export/folder, or fictional samples); writer (Anthropic,
   OpenAI-compatible, or the no-key mock); local drafts or draft PRs. Begin with
   samples and local drafts unless the user already chose otherwise.
3. Use `npx sfs init --yes` to copy the renderer, sample JSON, workflow, and config.
   These are generated from the reference files in `files/`. Adapt their styling
   and routes; don't rewrite them from scratch. Vite uses prebuilt HTML routes,
   so preserve its existing build command after the SFS renderer step.
   Read `.sfs-site.json` for actual destinations. Reruns preserve existing files;
   use `--force` only when replacing those files is the user's intended change.
4. Merge `manifest.yaml`'s config fragment into `sfs.config.json`, preserving
   the user's decisions and business data. Replace the fictional business name,
   website URL, location, and topic taxonomy before running on real posts.
   Keep publisher `none`, prCap 2, and draft true unless the user chose PR mode.
   Optional factsFile, voiceFile, and website.inventoryFile can hold verified
   business facts, brand voice, and known internal links; see clients/example.
5. Read `kit.yaml`. Tell the user exactly which conditional secrets apply.
   NEVER ask them to paste keys into chat. Use the GitHub UI at Settings →
   Secrets and variables → Actions, or let the user run `gh secret set NAME`
   privately (it prompts without putting a key into the command). Use shell
   environment variables for local runs; the CLI does not auto-load .env files.
   Follow docs/INSTAGRAM-TOKEN.md; mark Meta steps “verify against Meta's current docs”.
6. Verify before enabling publication:
   - Build/typecheck the website with the fictional sample article and clip.
   - Run `npx sfs run --dry-run` against the bundled sample fixture with no keys.
     The installed site's copy is `sfs/sample-posts`; `--source` accepts a folder.
   - Confirm `.sfs/drafts/<slug>/article.json`, `clip.json`, and `qa.json` appear.
   - Confirm the run reports publisher `none`, mock usage, and zero live spend.
   - Confirm no PR opened: dry-run overrides publisher, source API calls and paid
     providers; inspect GitHub read-only too if the repository is connected.
   - Check clip rendering with `src: null`; a transcript-only source has no video.
   - Delete the fictional sample article and clip from the website before launch.
7. Offer PR mode after verification. If chosen, set publisher `pull_request`,
   repo `owner/name`, and baseBranch; retain draft true and prCap 2. Explain
   the Actions PR setting and SFS_GITHUB_TOKEN preview caveat in docs/GITHUB-TOKEN.md.
   Only passing QA drafts are proposed. Review/merge is the owner's decision.
   Never add an auto-merge step or change credentials in the repository.

Don't want to manage tokens? searchfromsocial.com does the two-click version.
