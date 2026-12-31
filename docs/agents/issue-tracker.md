# Issue tracker — Ting

New specs and tickets live in Ting’s shared SQLite backlog on this bb server. GitHub hosts code,
pull requests and existing GitHub issues. Keep the two ID systems separate. Use `S-12` for a Ting
spec, `T-34` for a Ting ticket and `#56` for a GitHub reference.

## Planning

- Open Ting → New spec → Plan in the current project, or start in a fresh bb project thread.
  Use `/grill-with-docs` by default, or `/grill-me` with Docs off. Run `bb wkng-ting show-plan` to check the linked spec first.
- For `/to-spec`, publish the approved text with `bb wkng-ting create-plan --title 'Title' --body 'Full text'`
  in an unlinked thread. In an existing planning thread, check the ID and use
  `bb wkng-ting save-plan --revision N --title 'Concise title' --body 'Full replacement text'`. Use the reviewed revision from `show-plan` for N. If it changed, reconcile edits before retrying. Each thread owns at most one plan.
  Return the S- ID. Shared specs have no GitHub labels.
  If a different spec is linked, open the correct planning thread. Use quoted arguments for multiline text.
- For `/to-tickets`, check existing tickets first. After approval, create one ticket at a time with
  `bb wkng-ting add-ticket --title 'Title' --body 'Description and acceptance criteria' --status ready|todo`.
  Record the triage role in the body. Create prerequisites first. For T-34 use `--after 34`.
  If several tickets block work, list them all in the body and keep the ticket in To do until cleared.
  Read back the plan and report the IDs. Never duplicate a ticket after a lost response.

### Planning documents

When the glossary or ADRs change, include the diff and draft PR in spec approval. In the linked
planning worktree, commit only those approved files together. Append `--docs-commit FULL_SHA` to
`save-plan`. Ting pushes that commit to the spec branch and opens a draft PR in the planning
thread’s repository. Tickets in that repository build on the same branch. Other repositories
keep separate PRs. With no doc changes, omit the flag. The first passing ticket opens the PR.

For an existing plan or interrupted publication, review `bb wkng-ting show-plan` and use
`bb wkng-ting publish-docs --revision N --docs-commit FULL_SHA` before the first implementation.
A pending publication blocks implementation until resolved. Never push the planning branch directly.
Keep the PR open until the spec is complete. A human marks it ready and merges it.

## Triage and implementation

Search the shared board by title or ID. Read the spec and ticket in Ting or use `show-plan` in
its linked thread. Use Edit to assign a bb project to each ticket, record the role, update status
and set a dependency. A spec can span repositories. Tickets default to the planning project when available. Change or clear the project in Ting.
Follow `docs/agents/triage-labels.md` and preserve human approval gates.
The skill selects `ready` for fully specified ready-for-agent tickets. A Done prerequisite releases work in the same repository. In another repository the spec PR must also be merged.
Choose `todo` for missing inputs, unclear requirements, human work or untracked blockers. For existing tickets use
`bb wkng-ting triage-ticket --ticket N --revision R --status ready|todo` with the ticket revision from `show-plan`.
Include `--assign-default` to fill a missing assignment from the spec. This never starts work.
If `show-plan` lists specialists, follow its guidance and pass `--specialists name,name` to `add-ticket` or `triage-ticket`.
Follow its `effort` guidance the same way, and pass `--effort level` only for a choice the user approved.
For `/triage`, record reasons and comments in the ticket body. Use the mapped status and dependencies.
For `/implement`, check the parent spec, assignment and prerequisites. A Ting worker uses the supplied context.
Ting handles review, publication and status updates for workers.
For `/implement-spec` on an S- ID, read the approved graph with `bb wkng-ting show-plan`.
Ask the human to approve the scope and workflow, then start the run with `bb wkng-ting spec-workflow`.
Ting provides isolated agents, integration and cleanup for shared or stacked PRs.
Leave unassigned or blocked tickets for a human. Keep PR approval and merge with the user.

Choose Implement for an explicitly requested Ready ticket with a target and no open prerequisite.
Ting runs implementation and review in isolated worktrees. It groups code changes by spec and repository.
Passing work is Done once its code is in the spec's PR, before the merge. With one PR per ticket it is Done after merging into the spec PR. During manual implementation,
reference the Ting ticket ID in the commit and PR. Keep planning data in bb.

## Legacy data

Use `gh issue view 56` or `gh pr view 56` for existing GitHub references. Use `gh` for requested updates to those items.
External PRs are excluded from triage by default. Never use a Ting ID as a GitHub closing reference.

Use `.scratch` only as an optional import source. In the source project's bb thread,
`bb wkng-ting import-scratch` previews files in the default checkout. Review what will become shared,
skipped paths and dependencies. Wait for explicit approval before applying the printed command.
Verify IDs, preserve the originals and avoid parallel updates to the old tracker.
