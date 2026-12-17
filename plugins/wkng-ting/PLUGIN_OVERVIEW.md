Turns ready tickets into reviewed pull requests, while you are away. Ready on GitHub: labelled `afk`,
nothing open blocking it. Ready in markdown: `Status: ready-for-agent`, no open blockers (no `afk`);
its PR goes to the tracker's code repository, and merging it resolves the ticket.

## What you get

- `bb wkng-ting plan | run | status | stop | version` (GitHub `afk` issues only; `plan` also says, per
  markdown project, what its base branch has that GitHub lacks).
- For each eligible issue (at most 3 at once, the rest queued): a fresh Claude Code thread implements
  it test-first in its own worktree (from a remote branch, which Ting fetches with its
  own token first, so local unpushed commits never reach a PR), a fresh Claude Code thread reviews it (up to 2
  rounds, findings go back to the implementer), then a PR that closes the issue, or a
  `needs-human` label with a comment explaining why.
- A **Pull requests** choice per project, beside its repo and gh account: one per ticket (default), or one per spec. One per spec pushes each
  ticket of a spec (a GitHub issue's parent, or a markdown ticket's spec folder) to `ting/spec-<spec>`:
  the first opens a PR titled after the spec, the rest add their commits and a section (with `Closes #n`)
  to it while it is open. A spec's tickets run one at a time, each starting from the branch's tip and
  reviewed on its own commits only. To start a spec's PR over, delete its branch. A ticket outside any
  spec still gets its own PR.
  Ting stops if the shared PR targets a different branch than the spec's base.
- Markdown runs build on the tracker's base branch on GitHub, and their PRs target it: the form's
  Base branch, else the branch checked out in the project folder when you press Implement. Code comes
  from GitHub and goes back to GitHub; tickets are read there too, never from the checkout. While the
  checkout has something on that branch GitHub lacks (the branch itself, N commits, or uncommitted
  ticket or spec files under the tracker folder), the Ting page says so and Implement is off. Beside
  that notice, **Push** sends the checkout's branch tip with Ting's token, only on that click: never
  `main` or `master`, never forced (refused when GitHub's branch has commits the checkout lacks).
  A run whose branch is gone from GitHub fails with "<branch> is not on GitHub (<owner/repo>). Push
  it, then retry." GitHub issues target `main`.
- An optional nightly run at 02:00, switched on per project.
- In the plugin's settings, the gh accounts logged in on this Mac, with the active one marked and
  a button to make another active (`gh auth switch`, for the whole Mac).
- A **Ting** page: pick a bb project (it opens on the project you were last working in), then its specs in the
  sidebar under Active / Drafts (New idea threads not yet at tickets) / Done (every ticket merged or closed),
  with a search over the tracker's specs and tickets by title or number, each spec's tickets grouped by what needs you (a PR's size, or "too big, split?" past 50 files; running work against Ting's 3 slots), and a ticket's details,
  blockers and PR beside them. Each project says once where its tickets live:
  GitHub issues (a spec is an issue with sub-issues) or markdown files in the
  project (`<folder>/<spec>/spec.md` and `issues/NN-*.md`, status from `Status:`); with its GitHub repo
  set, markdown tickets are read on GitHub at its base branch (above), not from the local checkout.
  A ticket's Code tab takes the page: the reviewer's Where to look (up to 5 `file:line — note`
  lines from the last review round; each opens its file at that line), its changed files as a
  folder tree under flagged (the files Where to look names), source, tests ("all pass" when the
  run's last test command passed) and generated (hidden), each diff in bb's viewer, "1 of N flagged"
  previous / next, Viewed marks and j / k / v keys, and Open PR, Open implementer thread and Split
  ticket (a new `/to-tickets` thread on the ticket): the PR
  that closes a GitHub ticket, or for a markdown ticket the GitHub commit that set
  it `Status: resolved` (and that commit's PR), which may cover sibling tickets.
  Lines selected in a diff go to a Chat pane with Add to chat: quoted into a new
  thread in the project, or into the composer of one of the project's threads.
  A spec's Spec tab shows its Problem, Solution, User stories (each with chips for the tickets whose
  `Story: N` line names it) and Out of scope, warns when the spec was edited after unfinished tickets
  were made, and offers Grill again (a new `/grill-me` thread on the spec) and Edit on GitHub; its
  Grilling log tab shows the New idea thread's questions and answers.
  A ticket's Details tab shows its status and labels, What to build, its acceptance criteria as a
  read-only checklist with how many are done, links to its spec (and story), the tickets it blocks and
  waits on, and its history from the GitHub timeline (gate labels, PR opened, closed), with Implement,
  Grill this ticket (a new `/grill-me` thread on the ticket) and Edit on GitHub. A markdown ticket
  that needs triage (`needs-triage`, `needs-info` or an unknown Status) also offers Triage this
  ticket: a new `/triage` thread that settles it, grilling if needed, and records the outcome in the
  ticket's Status line as a commit, which runs once it is on GitHub.
  Implement queues ready tickets through the same implement → review → PR run. A markdown
  ticket's implementer commits the change with the ticket's `Status: resolved` and its PR names the
  ticket file; Ting writes nothing to the checkout, and the page reads the ticket's run
  (running, failed) and that PR (to review, merged; closed unmerged makes it ready again). A failed
  run's ticket follows a PR from the run's branch (open: to review, merged: done), or Mark resolved.
  The Run tab follows a run live (the implementer's latest steps, the command it is running, files touched) and records its last test command's passed count and result, read from the output, and
  the Review tab shows its review rounds (verdict, files, time, reason) under a banner saying how it ended; a failed one
  offers notes for Retry with notes, Mark resolved (markdown tickets, for work that landed some other
  way; the ticket then reads done), and Take over in thread opens the implementer thread.
- **New idea** in the Ting sidebar starts a Claude Code thread in the project checkout that
  grills the idea (`/grill-me`, or `/mattpocock-skills:grill-with-docs` with "with docs", which also
  writes the glossary and ADRs). Write spec under its header sends `/to-spec`.
- A stage row under the header of any thread in a GitHub-tracked project where `/to-spec` (or `/to-tickets #<spec>`) is sent,
  spotted by a `message.dispatch` hook that never holds or changes a message: Spec → Tickets → Build,
  each running or done, with one next step: none while writing, Read spec and Make tickets
  (`/to-tickets #<spec>`) once the spec is published, then "N running · M of K merged" from the
  board (re-read every 30 s; tickets closed without merging don't count) and Open in Ting once tickets exist.
  A typed command's spec or tickets are the linked issue or the spec's sub-issues made since it was sent.

## Rules enforced in code

Never merges. Never pushes `main` or `master`. Fails any change under `infra/` or to
Terraform state. A reviewer that changes files has its verdict discarded.

## Setup

Open the Ting page, pick a project and choose GitHub Issues with its repo and gh
account. GitHub access uses your `gh` login for that account, read fresh each run;
the token stays on the server and is never given to an agent.
