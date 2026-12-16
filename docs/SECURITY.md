# Security and data ownership

Use posts you own or have permission to republish. Export folders may contain
private material: provide only the selected posts/media. Do not place full
account exports in a public website repository.

Store API keys in shell environment variables or GitHub Actions secrets.
The CLI reads the environment; it does not automatically load .env files.
Never paste keys into chat or commit them. .env.example contains placeholders
only. The skill declares conditional credentials in kit.yaml.

The kit defaults to local drafts. Dry-run forces local folder input and mock
writing even if the normal config selects Instagram, a paid writer or PRs.
No credentials are needed, no remote PR is opened, and no merge endpoint exists.
QA failures stay local. Review source claims and rights before publication.

Paid calls send source excerpts and verified business facts to your selected
writer. Optional Whisper sends extracted audio to the configured endpoint.
The strict HTML subset blocks scripts and event-handler attributes; reference
loaders enforce that subset before rendering. PR review remains necessary for
accuracy and site behavior. Do not run untrusted configs or custom adapters.

The engine stores source text, short-lived media URLs, cost records, jobs and
QA results in `.sfs/`. Keep it private and ignored by git. The Actions workflow
caches that folder and uploads drafts as artifacts; users with Actions access
can read them. Delete caches/artifacts if source data must be removed. Do not
change the workflow to run with secrets on untrusted pull-request code.

Use a fine-grained repo token with only the required repository permissions.
Tokens go in request headers; error reports omit provider response bodies.
Instagram pagination is restricted to the expected HTTPS host, and folder
exports cannot traverse outside their source folder. Existing branches are
never force-overwritten. Keep dependencies and provider prices current.

For a suspected vulnerability, use the repository's private GitHub security
advisory reporting feature if enabled. Otherwise describe the issue without
credentials or private source data to the maintainer through a private channel.
