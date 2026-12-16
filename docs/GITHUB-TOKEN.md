# GitHub token setup

Local drafts (`publisher: "none"`) and dry-run need no GitHub token or remote
repository. PR mode requires repo `owner/name`, its baseBranch, and a token.
Use `draft: true`, `prCap: 2`. The engine has no automatic merge action.

Inside the website's Actions workflow, the built-in GITHUB_TOKEN is sufficient
if repository and organization policies allow it. Under Settings → Actions →
General → Workflow permissions, enable **Allow GitHub Actions to create and
approve pull requests**. The template grants contents and pull-requests write.
That setting's name includes approval; this kit itself does not approve PRs.
See [GitHub's repository settings](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository).

PRs opened using GITHUB_TOKEN do not automatically trigger the usual
workflows/Vercel previews. Current GitHub documentation includes an exception
where opened/synchronized/reopened PR checks can wait for manual approval;
other bot-triggered events remain restricted. See
[GitHub's current trigger rules](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow).
For automatic checks and previews, create a fine-grained PAT:

1. Select only your website repository.
2. Grant Contents: Read and write, Pull requests: Read and write, and the
   automatically included metadata read access. Set an expiry.
3. Save it as SFS_GITHUB_TOKEN in Settings → Secrets and variables → Actions.
   With GitHub CLI you can run `gh secret set SFS_GITHUB_TOKEN` and provide the
   value privately at the prompt. Never paste keys into a chat or commit them.
4. Run the workflow manually. Review the resulting draft PR and preview.
   A PAT does not replace your preview host's normal integration/permissions.

For a local run, export SFS_GITHUB_TOKEN in your shell. It takes precedence over
GITHUB_TOKEN. The REST publisher creates only sfs/<slug> branches and proposed
content/media files, with author Search From Social
<sfs-bot@users.noreply.github.com>. It never force-updates existing branches.
Existing open PRs are reused; closed PRs require inspection before re-proposing.

State lives locally in `.sfs/engine.db` and in the workflow's Actions cache.
Keep that state between runs. Serialize independent runners for a repo to
respect the cap; the workflow has an explicit concurrency group.
Use `npx sfs sync-prs` to record later merges and closures locally.
