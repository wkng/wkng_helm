# wkng_helm

## Agent skills

### Issue tracker

Use Ting’s shared bb backlog for new specs and tickets. Use GitHub for code, PRs and existing `#` references. Read `docs/agents/issue-tracker.md` before using tracker skills. Its Ting instructions govern publication, triage and execution for shared IDs.

### Triage labels

Keep the five default roles and manager gates `afk` (human-approved for unattended runs), `needs-human`, `blocked`, `in-progress`. See `docs/agents/triage-labels.md`.

### Worktree cleanup

bb removes a thread's worktree a few minutes after the thread is archived or deleted. Do not poll for it:
report that cleanup is pending and carry on. If a later step needs the worktree gone, check once at that point.

### Domain docs

Single-context: `GLOSSARY.md` + `docs/adr/` at root. See `docs/agents/domain.md`.

### bb docs and types

Never search the whole disk (`find /`) for bb files. They are in:

- bb's own docs: `bb guide` and `bb guide <chapter>`.
- bb skills and their references: `ls -d ~/.bb/runtime/global-skills/*/skills/<skill>`. The copies are bb versions; use the newest.
- Plugin SDK types: `plugins/<id>/node_modules/@get-bb/plugin-sdk/bundled-types/`, after installing.
- The bb app: `/Applications/bb.app/Contents/Resources/app.asar.unpacked/node_modules/bb-app/`.

## Checks

Verify each change directly. For a fix, reproduce the failure and show it passes afterward.
Keep a test only for a realistic regression that matters to users or protects data, permissions,
or run safety and that existing checks miss. Extend one existing case where possible.
For Ting actions, check the operation and its target. A screenshot can show a wording change.
In review, name the risk and coverage gap before asking for a test. Flag redundant cases to fold or remove.

Run these for every package you change. All must pass before you commit.

In `plugins/combined-diff/`, `plugins/wkng-ting/`, `plugins/wkng-pulse/` and `plugins/wkng-thread-status/`:
install (worktrees start without `node_modules`), then `npm run typecheck` and `npm test`.
In `lint/`: install, then `npm run lint`. It checks all plugins and `shared/`.
`.github/workflows/check.yml` runs the same on every PR.

Lint errors must be fixed. Warnings (an ID typed as plain `string`, a file over 300 lines) are older code that waits for its own ticket.
`--max-warnings` in `lint/package.json` is their number today: lower it when you fix some, never raise it.

Install in the bb sandbox, where `~/.npm` is not writable, with:

```sh
export npm_config_cache="$TMPDIR/npm-cache"
npm ci --offline || { curl -fsS -m 60 -o /dev/null https://registry.npmjs.org/-/ping && npm ci; }
```

If `curl` reports 403, the sandbox is blocking the registry: rerun with `registry.npmjs.org` in the command's allowed domains.
Never run a bare `npm ci` there. When the registry is blocked and the cache is cold, npm hangs instead of failing.
