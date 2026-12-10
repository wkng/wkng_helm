# wkng_helm

## Agent skills

### Issue tracker

GitHub Issues on wkng/wkng_helm, via `gh`. See `docs/agents/issue-tracker.md`.

### Triage labels

Skill defaults (`ready-for-agent`, `ready-for-human`, …) plus manager gates: `afk` (human-approved for unattended runs), `needs-human`, `blocked`, `in-progress`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` + `docs/adr/` at root. See `docs/agents/domain.md`.

## Checks

Run these for every package you change. All must pass before you commit.

- `bb-plugin-combined-diff/`: `npm ci` (worktrees start without `node_modules`), then `npm run typecheck` and `npm test`.
- `bb-plugin-wkng-foreman/`: same: `npm ci`, then `npm run typecheck` and `npm test`.

In the bb sandbox `~/.npm` is not writable; prefix npm commands with `npm_config_cache="$TMPDIR/npm-cache"`.
