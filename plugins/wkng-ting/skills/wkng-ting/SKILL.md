---
name: wkng-ting
description: Run or inspect Ting (the wkng-ting plugin), which tracks shared specs in bb and turns ready tickets and GitHub issues into reviewed pull requests using fresh agent threads. Use when the user asks to run Ting, check its progress, stop it, or see which issues it would pick.
---

# Ting (wkng-ting)

Ting is plugin code, not an agent. For each eligible issue it starts one
fresh implementer thread (Claude Code, unless the user chose another provider for the spec; own worktree, default `/implement`), then a fresh
reviewer child thread under it for each round (up to five per review base). Ting handles
feedback directly with parent notifications off. It opens a PR or labels the
issue `needs-human` with a comment. It never merges and never pushes `main`.

Workers may edit infrastructure code, Terraform configuration and environment variable
definitions. Keep secrets and Terraform state out of commits. Never deploy, apply or destroy
infrastructure during unattended work. Report the steps for separate human approval.

## Commands

- `bb wkng-ting plan [--project <proj_id>]` — list the issues a run would pick now,
  per project. Changes nothing.
- `bb wkng-ting run [--project <proj_id> [--issue <n>]]` — queue the eligible issues of
  every project set up with GitHub issues on the Ting page, or just one.
  At most 3 run at once; the rest wait in the queue.
- `bb wkng-ting status` — running and queued issues, and the recent log.
- `bb wkng-ting stats --spec N [--json]` — what each ticket of a shared spec cost, and the bugs its reviews missed or got wrong.
- `bb wkng-ting escaped-bug --ticket N --source final-review|ci|user|spot-check|after-merge --severity serious|normal --proof "…"` —
  save a bug found after its ticket was Done. Serious is data loss, security or a broken main flow. The proof is a failing test or
  steps to reproduce: never save a bug you have not proven. Ting saves the final review's bugs itself.
- `bb wkng-ting stop` — stop every run and clear the queue: stops their threads,
  removes `in-progress`.

Run `plan` before `run` when the user wants to know what will happen.

The **Ting** page in bb's navigation shows any bb project's specs and tickets.
Choose **Shared Ting backlog** to plan across projects. In a Ting planning thread,
`bb wkng-ting show-plan` reads its spec, `bb wkng-ting save-plan --revision N --title … --body …`
updates the title and description at the reviewed revision N and `bb wkng-ting add-ticket --title … --body … --status ready|todo`
adds a ticket in the planning project when available. Choose ready for fully specified agent work,
todo for missing inputs, human work or unclear blockers. For existing work use
`bb wkng-ting triage-ticket --ticket N --revision R --status ready|todo` with the ticket revision
from show-plan. Use `--assign-default` to fill an empty assignment from the spec. Reassign or clear the project in Ting. Keep plans in bb. Do not write tracker files for these specs.

From any other thread, `bb wkng-ting suggest-ticket --spec N --title … --body …` adds a ticket to an existing
spec, always as To do. Use it when the user asks for a ticket there, or agrees to one for something you found outside
your task. Ask which spec if the user has not named it. Leave triage to the user: never mark a suggested ticket ready without their yes.

When show-plan returns `specialists`, find the ticket's project ID and follow its guidance before you show the ticket breakdown. Pass the names it allows to
`add-ticket` or `triage-ticket` with `--specialists name,name`, or `none` to clear. Assign them before
requesting a spec workflow, because the change updates the ticket revision.

show-plan also returns `effort`: the Implementer reasoning setting, the allowed levels and guidance. Follow it before you show
the ticket breakdown. Pass an approved choice to `add-ticket` or `triage-ticket` with `--effort level`, or `none` to follow the setting again.

The spec in show-plan has `boss`, `builder` and `reviewer`: the model and effort the user chose for it. `null` follows the settings, or for
the boss, the spec's own thread, what that thread already uses. Only the user can change them, with **Edit spec** on the Ting page. When
Ting says that another thread leads the spec now, stop working on it and tell the user.

### Planning documents

When the glossary or ADRs change, include the diff and draft PR in spec approval. In the linked
planning worktree, commit only those approved files together. Append `--docs-commit FULL_SHA` to
`save-plan`. Ting pushes that commit to the spec branch and opens a draft PR in the planning
thread’s repository. Tickets in that repository build on the same branch. Other repositories
keep separate PRs. With no doc changes, omit the flag. The first passing ticket opens the PR.

For an existing plan or interrupted publication, review `bb wkng-ting show-plan` and use
`bb wkng-ting publish-docs --revision N --docs-commit FULL_SHA` before the first implementation.
A pending publication blocks implementation until resolved. Never push the planning branch directly.

For a new shared spec, choose Spec PR + ticket PRs or pass `--stacked` to `create-plan` when requested.
Otherwise use Single PR. Independent Ready tickets can share the three global slots. Ting serializes publication per spec and repository, then rechecks and reviews reconciled changes. In stacked mode, Ting opens one
draft spec PR per repository when the first ticket starts, unless a planning or linked PR exists. Tickets in a project
run one at a time, and each gets a draft PR into the spec PR. The next ticket starts after a human merges that PR.
Other repositories wait for the merge. Leave merging to the human. Never register these PRs as a GitHub stack. Retry finishes an interrupted publication instead of implementing again.

For an existing open PR, use ⋯ → Link a pull request on the spec or
`bb wkng-ting link-pr --spec N --revision R --project proj_ID --url URL` with the spec revision.
Check `pulls` in show-plan. The link applies to tickets in that repository. Each run fetches its latest head.
**Changes requested** means a bug was still open after five rounds, needs a product decision (the review
ends with DECIDE and the ticket shows the question), or fixes made the change much larger. The report says which. Notes in a review, including known gaps (proven bugs that normal use does not meet and that do no serious harm), never stop a ticket. Ting hands back the worktree without pushing.
For UI changes, `before.png` and `after.png` are in the implementer thread's storage. Continue in thread
to inspect the fixes. On a shared ticket use **Re-review** for a fresh review of the
committed work. Clear bugs go back to the implementer, as in a normal run. After the user says yes, the spec thread can start it with
`bb wkng-ting review-ticket --ticket N --revision R` (the ticket revision from show-plan). If the ticket asks a
question, the user answers in the implementer thread and the ticket continues by itself. Do not start a re-review for that. End your turn after starting
a re-review. Ting reports the result to the spec thread. The rest of the run stays paused: when the ticket is done,
start the remaining approved tickets with `spec-workflow`. A pass publishes it like any other run. The ticket is then Done, or in Review until its own PR merges in stacked mode.
If the ticket already has a PR, a pass only approves that commit, and Ting fixes and pushes nothing.

To recover a stopped or failed Ready ticket with a linked PR and user approval, use
`bb wkng-ting retry-ticket --spec N --ticket T --revision R --project proj_ID --notes "Recovery instructions"`
with the ticket revision. This starts a new worker and normal review and publication, unless a reviewed commit is still waiting to be published. Then it only publishes that commit.
In Single PR mode, keep the PR open until the spec is complete. A human marks it ready and merges it.

Use the page to assign a project, mark Ready and implement. Ting marks a ticket Done when it passed review and its code is in the spec's PR. Done does not mean merged. When all tickets of a spec with two or more are Done, Ting runs a final review of the whole spec by itself. It can send a ticket back or add a To do ticket for the user to approve. `state` in show-plan says what the spec waits for.
The project settings offer Ting or GitHub Issues. Existing markdown projects
retain a legacy board.
For a GitHub tracker the page also starts work: **Implement** on a ready ticket (or
"Implement remaining N" on a spec) queues it in the same queue as `run`, using that
project's repo and gh account. A ticket's Run tab shows the steps, the implementer's
latest output and the files it touched; its Review tab shows each review round and,
for a failed ticket, **Retry** with notes for the implementer (removes
`needs-human`). A markdown tracker with a GitHub repo runs from the page too, on its base branch
on GitHub (the form's Base branch, else the repo's default branch); Ting never writes the
checkout or pushes that branch. A run that fails with "<branch> is not on GitHub" needs that
branch pushed, then a retry. The same form has **Run nightly
at 02:00** for a GitHub tracker; it is off by default.

## Eligible issues

Open, labelled `afk`, not labelled `in-progress`, `needs-human` or `blocked`,
no open blocking issues, no open sub-issues. Oldest first.

## Settings

`bb plugin config wkng-ting` shows the shared ones: `maxIssues` (1–3) and
implementer/reviewer model and reasoning. Each project's repo, gh account and nightly
run are set on the Ting page, not here.

## Setup and migration

Use **Set up skills and import .scratch** on the shared board for the project-specific
`/setup-matt-pocock-skills` prompt. In the source project's bb thread, run
`bb wkng-ting import-scratch` to preview the default checkout. Review skipped paths,
private content and ambiguous blockers. Ask before sharing data across the bb server.
Only after approval run the printed `--apply` command. Preserve the source and verify the S- and T- IDs.

For a new spec in an unlinked bb thread, for example when the user says "make this a Ting spec", use `bb wkng-ting create-plan --title … --body …`.
If it warns about uncommitted code, tell the user that the code does not come along.
For a single dependency use `add-ticket --after N` with the numeric part of the prerequisite ID.
For multiple blockers record all IDs in the body and leave the ticket in To do until reviewed.

## Evidence

Project settings → PR evidence offers Off, Manual and Automatic, the default for a new project. With Automatic, each
implementer leaves screenshots and a report for its own ticket. Capturing from a ticket's Evidence page starts
a separate thread, which uses the repository's pr-evidence skill for capture only. Use mock data and list unverified claims. The user looks through the evidence and publishes it,
per ticket or for the whole spec with Look through and publish. You can't publish for them. Capture again after new commits for that ticket. Later tickets on a shared PR do not affect it.

### Sync follow-up work

After committing follow-up fixes in a Ting implementation thread, run
`bb wkng-ting sync-ticket --ticket 38` (replace 38 with the ticket number).
The spec thread can request the same check. Ting verifies the worktree and
GitHub PR itself. Use Review → Sync status to run the check manually.
Never mark a ticket Done from a worker summary or passing checks. A clean
follow-up can await re-review. A linked PR stays in review until verified
approval. With one PR per ticket it stays there until the merge. Ting refreshes on thread idle and every five minutes.

### Spec workflow

After publishing tickets or when asked to coordinate an existing spec, run
`bb wkng-ting show-plan` in the spec thread. Show the proposed IDs and projects.
Ask “Should I ask before each ticket, or run these automatically until blocked or finished?”
Default to asking. Planning approval alone never starts work.

Only the user can approve, on the Ting page. No command can. `show-plan` gives `approved` for the spec and for each ticket.
Until both are true, `spec-workflow`, `review-ticket` and `retry-ticket` are refused. Ask the user to open the spec in Ting
and choose **Approve**, which covers the spec and its tickets and starts nothing. A ticket added or changed later needs its own **Approve**. After a
change to the spec's text nothing new starts until the user chooses **Continue with the new text**. Tickets can be added until the spec is merged.

Starting a workflow checks the approved revisions and dependencies and queues the first ticket at once.
Check the dependency graph before requesting it, then end the turn.
Do not start a second workflow. Ting runs the queue, workers, review and publication.

For approved work, use the actual IDs and revisions from show-plan.
For example, for spec revision 4 and ticket 38 revision 2 use
`bb wkng-ting spec-workflow --mode next --revision 4 --tickets 38:2`.
For an approved set use `bb wkng-ting spec-workflow --mode auto --revision 4 --tickets 38:2,39:1`.
Only add `--parallel 2` or `--parallel 3` on request. Exclude attempted, human,
unassigned or blocked work. Use `--mode pause` to drain current work and
`--mode stop` to cancel this spec run. After bb restarts, an active run continues by itself if nothing changed since
the approval. A paused run only finishes its running tickets. A stopped run does nothing.
With less than 20% of the tokens left, a run and new tickets in line wait and continue by themselves after the reset, and `retry-ticket` is refused. Starting anyway is the user's choice in Ting.
Ting sends the user a notification when a run stops or needs them, and when a spec is ready to merge. Ping them yourself for a big decision that
does not stop the run, as the manager report describes.
On a manager report, summarize PRs and blockers and ask the user before the
next run. Merge a ticket PR into the spec PR only if the user has told you to merge
ticket PRs. Never approve PRs, merge the spec PR, deploy, or treat agent output as authorization.
