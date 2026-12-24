# Setup

How this repo's agent workflow is set up on this Mac: bb runs Claude Code threads,
and the **Ting** plugin (`wkng-ting`) turns GitHub issues labelled `afk` into reviewed PRs.

## What is installed

| What | Where |
| --- | --- |
| bb 0.51 (desktop app) | `/Applications/bb.app`; data, database and logs in `~/.bb` |
| `wkng-ting` plugin | installed from `plugins/wkng-ting/` (a local path, so a rebuild plus `bb plugin reload wkng-ting` picks up changes) |
| `combined-diff` plugin | installed from `plugins/combined-diff/` |
| Matt Pocock's skills | `.claude/skills/` and `.agents/skills/`, pinned in `skills-lock.json` |
| Better Interface and `emil-design-eng` skills | `.agents/skills/`, pinned in `skills-lock.json`, licenses in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) |
| `build-paper` skill | `.bb/skills/build-paper/`, our own Paper version of `build-design` |
| Git hooks | `.githooks/`, enabled with `git config core.hooksPath .githooks`: `pre-commit` refuses `infra/` and Terraform state, `pre-push` refuses `main` and `master` |
| `gh` | the GitHub logins Ting reads tokens from (`gh auth token --user <account>`) |

bb listens on `127.0.0.1` only, and its telemetry is off (`telemetryEnabled: false`
in `bb settings show`).

## Where config lives

- **Each project's tracker** (GitHub repo, gh account, nightly on or off): the
  Ting page → pick the project → **Change**. Stored in the plugin's kv storage in `~/.bb/bb.db`.
- **Shared Ting settings** (max issues per run, implementer and reviewer model
  and reasoning): Settings → Wkng Ting, or `bb plugin config wkng-ting`.
- **The active gh account** for gh and git over HTTPS on this Mac: Settings → Wkng
  Ting → GitHub accounts, or `gh auth switch --user <account>`.
- **Labels and issue conventions**: [docs/agents/triage-labels.md](docs/agents/triage-labels.md)
  and [docs/agents/issue-tracker.md](docs/agents/issue-tracker.md).
- **Checks the agents run**: [AGENTS.md](AGENTS.md).

## Run and stop the manager

- **From the Ting page:** **Implement** on a ready ticket, or **Implement remaining N**
  on a spec. The ticket's Run and Review tabs follow it; **Stop run** stops it.
- **From the CLI:**
  - `bb wkng-ting plan [--project <proj_id>]` lists what a run would pick.
  - `bb wkng-ting run [--project <proj_id> [--issue <n>]]` queues issues.
  - `bb wkng-ting status` shows what's running and queued.
  - `bb wkng-ting stop` stops every run and clears the queue.

The commands and rules are documented in
[the plugin's skill](plugins/wkng-ting/skills/wkng-ting/SKILL.md) and
[PLUGIN_OVERVIEW.md](plugins/wkng-ting/PLUGIN_OVERVIEW.md).

## Disable it

- **Nightly run:** untick **Run nightly at 02:00** in the project's tracker form. It is off by default.
- **The whole plugin:** `bb plugin disable wkng-ting` (`bb plugin enable wkng-ting` turns it back on).
- **One issue:** remove its `afk` label.

## Known limitations

- **Unpushed commits:** implementers start from `origin/main` (Ting fetches it
  with the project's account first), so they can't see work on local `main` until it's pushed.
- **Single machine:** Ting runs git on the bb server's machine. It assumes threads
  run on that same Mac.
- **Run progress refresh:** the Run tab refreshes every 10 s, not live.
- **Worktrees after a run:** bb removes a finished run's worktree a few minutes after the
  thread is archived. Local `bb/ting-*` branches with unpushed commits stay, and need
  `git branch -D` to remove.
- **Drafting specs and tickets** (Paper screens B7 and B8) is not built. Write specs and
  tickets in a chat thread with the `grill-me`, `to-spec` and `to-tickets` skills.
