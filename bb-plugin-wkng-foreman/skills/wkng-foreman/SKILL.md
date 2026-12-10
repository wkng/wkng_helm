---
name: wkng-foreman
description: Run or inspect the wkng-foreman, which turns open GitHub issues labelled `afk` into reviewed pull requests using fresh Claude Code threads. Use when the user asks to run the foreman, check its progress, stop it, or see which issues it would pick.
---

# wkng-foreman

The foreman is plugin code, not an agent. For each eligible issue it starts one
fresh Claude Code implementer thread (own worktree, `/tdd`), then a fresh
reviewer thread per review round (at most 2), and opens a PR or labels the
issue `needs-human` with a comment. It never merges and never pushes `main`.

## Commands

- `bb wkng-foreman plan` — list the issues a run would pick now. Changes nothing.
- `bb wkng-foreman run [--issue <n>]` — start a run in the background. At most 3 issues.
- `bb wkng-foreman status` — log of the current or last run.
- `bb wkng-foreman stop` — stop the run: stops its threads, removes `in-progress`.

Run `plan` before `run` when the user wants to know what will happen.

The **Foreman** page in bb's navigation shows any bb project's specs and tickets.
The first visit to a project asks where its tickets live: GitHub issues (repo and
gh account) or a folder of markdown files such as `.scratch`. The page's "Change"
link edits that later. A ticket's Code tab shows the PR that closes it; for a
markdown tracker it needs the project's GitHub repo and gh account (also set in
the tracker form) and finds the commit that set the ticket `Status: resolved`.
Read-only: starting work still goes through `run`, which
still uses the `project`/`repository` settings and GitHub only.

## Eligible issues

Open, labelled `afk`, not labelled `in-progress`, `needs-human` or `blocked`,
no open blocking issues, no open sub-issues. Oldest first.

## Settings

`bb plugin config wkng-foreman` shows them: `project`, `repository`,
`githubUser` (the `gh` account it acts as; must be logged in), `maxIssues` (1–3),
implementer/reviewer model and reasoning, and `nightly` (02:00 server time, off by default).
