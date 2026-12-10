Turns GitHub issues you label `afk` into reviewed pull requests, while you are away.

## What you get

- `bb wkng-foreman plan | run | status | stop | version`.
- For each eligible issue (at most 3 per run): a fresh Claude Code thread implements
  it test-first in its own worktree, a fresh Claude Code thread reviews it (up to 2
  rounds, findings go back to the implementer), then a PR that closes the issue, or a
  `needs-human` label with a comment explaining why.
- An optional nightly run at 02:00.

## Rules enforced in code

Never merges. Never pushes `main` or `master`. Fails any change under `infra/` or to
Terraform state. A reviewer that changes files has its verdict discarded.

## Setup

Set `project` and `repository` in Settings → Installed plugins. GitHub access uses
your `gh` login for the `githubUser` account (default `wkng`), read fresh each run;
the token stays on the server and is never given to an agent.
