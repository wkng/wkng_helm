# wkng_helm

## Agent skills

### Issue tracker

Use Ting’s shared bb backlog for new specs and tickets. Use GitHub for code, PRs and existing `#` references. Read `docs/agents/issue-tracker.md` before using tracker skills. Its Ting instructions govern publication, triage and execution for shared IDs.

### Triage labels

Keep the five default roles and manager gates `afk` (human-approved for unattended runs), `needs-human`, `blocked`, `in-progress`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` + `docs/adr/` at root. See `docs/agents/domain.md`.

### bb docs and types

Never search the whole disk (`find /`) for bb files. They are in:

- bb's own docs: `bb guide` and `bb guide <chapter>`.
- bb skills and their references: `ls -d ~/.bb/runtime/global-skills/*/skills/<skill>`. The copies are bb versions; use the newest.
- Plugin SDK types: `plugins/<id>/node_modules/@get-bb/plugin-sdk/bundled-types/`, after installing.
- The bb app: `/Applications/bb.app/Contents/Resources/app.asar.unpacked/node_modules/bb-app/`.

## Checks

Run these for every package you change. All must pass before you commit.

In `plugins/combined-diff/`, `plugins/wkng-ting/`, `plugins/wkng-pulse/` and `plugins/wkng-thread-status/`:
`npm ci` (worktrees start without `node_modules`), then `npm run typecheck` and `npm test`.
`.github/workflows/check.yml` runs the same on every PR.

In the bb sandbox `~/.npm` is not writable; prefix npm commands with `npm_config_cache="$TMPDIR/npm-cache"`.
