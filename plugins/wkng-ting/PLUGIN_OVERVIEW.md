Ting keeps a shared backlog in bb and also supports GitHub Issues.

## Skill routing

Ting uses the installed Matt Pocock skills, in Claude Code unless a spec chooses [another provider](#models-per-spec). Install them for the worker
account with `npx skills add mattpocock/skills -g`, or enable the `mattpocock-skills` plugin. Ting looks for the plugin's command first, such as
`/mattpocock-skills:tdd`, and uses `/tdd` when the skill is installed without the plugin. The same goes for every skill name in settings and tickets.
The skills own the interview, spec format, ticket breakdown, test strategy and review criteria.

| Action | Skill | Ting handles |
| --- | --- | --- |
| New idea or Plan | `grill-with-docs` by default, `grill-me` with Docs off | Project, worktree and linked thread |
| Write spec | `to-spec` | SQLite spec and optional draft PR for approved docs |
| Make tickets or Split | `to-tickets` | Tracker destination and dependency links |
| Triage a markdown ticket | `triage` | File and thread selection |
| Run a ticket or the whole spec | None | Approved selection, queue, dependencies and PR strategy |
| Implement or fix findings | `implement` | Approved ticket, branch, checks and commit |
| Capture evidence | Repository `pr-evidence` when available | Pinned PR comparison, local preview and approved publication |
| Review | `code-review` | Independent worktree, base commit, verdict and retry |
| Set up a project | `setup-matt-pocock-skills` | Tracker instructions and optional import preview |

### Execution settings

Use bb’s Ting plugin settings to set **Ticket and fix skill** or
**Independent review skill**. Enter an installed Claude Code command name, optionally with its
plugin prefix. Other providers use their skill of the same name, with or without the prefix. Use `bb plugin config wkng-ting` to see current values. For example, to switch
ticket implementation temporarily and restore the default, run these separately.

```sh
bb plugin config wkng-ting set ticketSkill mattpocock-skills:implement
bb plugin config wkng-ting unset ticketSkill
```

Open the project tracker form and expand **Project skills**. **Try a skill** builds an
advisory prompt for Claude Code or Codex. Copy it into a separate thread in the same project.
The preview sends nothing, saves no task text and has no effect on reviews. The prompt asks
for read-only feedback. Use thread permissions to enforce access limits.

Under **Automation**, each role inherits its plugin setting until you save an
override. Choose **Inherit** to clear one. Implementation and review use the assigned ticket project. Ting checks bb’s
project skill list for the exact command and provider at execution time. Availability
does not guarantee workflow compatibility. Try design critiques separately before
changing a role that must commit work or return a review verdict.

The worker receives the selected slash command first, followed by Ting’s workflow in
`<ting>` and the task context. Each ticket run reads its skill settings once for all rounds.
**Run** on a ticket goes directly to the ticket skill. **Run** on a spec checks the
approved revisions and dependencies itself and queues the first ticket, without a turn in the spec thread.

Set **Principles file** to the absolute path of a shared principles file, and the Standards review reads it too. Ting reads the setting
for each review and stops the run if the file cannot be read. A broken principle is a note unless the reviewer proves that it causes
a bug that fails the review. A conflict between principles that matters stops the run for your decision.

The first round reviews the whole change. A later one checks the earlier bugs and what changed since the last completed
review. It covers the whole change again if the fix is 200 lines or more (lockfiles left out), if the fix rewrote reviewed commits, if no review was completed yet, or
after Ting merged another ticket into the branch. **Re-review** starts with a full round.

Builders work with Matt Pocock's `tdd` skill by default. Ting does the rest of his `implement` skill itself, and only a person may
start that one, so some providers cannot load it. Nobody can answer during a run, so the builder takes the test boundaries from the ticket,
or chooses them and lists them in its summary. Where a `coding-standards` skill is installed, every builder and Standards review loads it.

Ting delegates testing strategy to the ticket skill and asks it to leave independent review
to Ting. Each round starts a fresh reviewer thread, which runs the required checks and tests the riskiest part first.
If either fails, the ticket goes straight back. Otherwise it runs a Standards review and a Spec review in
separate sub-agents. It then compares them, checks every finding itself and decides which are bugs. A bug needs proof from a run, or from the code when it cannot run.
It fails the review only if it does at least one of these:

- shows up in normal use of what the ticket builds, or breaks something that worked before in normal use
- loses, corrupts or exposes data, or breaks security or access
- marks work as Done, passed or merged when it is not
- breaks the running version, a migration or a rollback
- fails a required check, or leaves out an acceptance criterion

When the reviewer cannot tell whether a bug shows up in normal use, it counts. Any other proven bug is a note marked as a
known gap, with the steps that trigger it and what goes wrong.

Only bugs that fail the review go back to the implementer. The rest stay as notes in the review and the PR. The review also
sums itself up in one line and names the items under the ticket's Acceptance criteria that it confirmed. Ting saves both with the round,
or as unknown when they are missing or malformed. They never change the verdict or the ticket's text. The next
reviewer also gets the earlier reviews when it judges. Ting asks you when a bug needs a product
decision, and stops when fixes add 200 lines or more and over half the size first reviewed (lockfiles left out), or after five rounds, when the last fix awaits **Re-review**. A reviewer may end
its turn while its sub-agents still run, so Ting waits for the turn with the verdict. A reviewer that is cut off, or that stays idle for 20 minutes
without a verdict while bb shows no running agents, is stopped and replaced once. **Re-review**, or `review-ticket` in the spec thread, checks the clean commits in the idle worktree, sends clear bugs
back for up to five more rounds and reports the result to the spec thread. In a spec run, a stuck ticket holds back only the tickets
that depend on it. Ting reports it when the rest is done, or at once when a second one gets stuck. Ting also notifies your devices through
bb's push-notifications plugin when a run stops, needs you or ends before the spec is finished, and when a spec is ready to merge. The spec thread also pings you about big decisions that don't stop
the run: what people can see or do, access, stored data, cost, scope, or anything hard to undo. A pass publishes them. If the ticket already has a PR, a pass
only approves that commit, and Ting fixes and pushes nothing. PR approval on GitHub and merge remain with the user.

For changes to a web UI, the implementer and the reviewer each check the running app in bb's built-in
browser, headless and in their own thread. A UI they could not open is reported, not failed. The
implementer saves `before.png` and `after.png` in its thread storage. Ting asks once if its summary doesn't mention them. For
useful checks, document how to start the app with test data and a test sign-in in `AGENTS.md`.

### Specialists

A Ting ticket can add specialist skills, such as one for interface polish while building or an
accessibility check during review. Open **Project skills → Choose skills** in the project's settings and turn on installed
Claude Code skills for building, for review or for both. A project can use up to 20, a ticket up to 5. The skills that run every
build and every review show as on and are changed under **Automation**. Then pick under
**Specialists → Who chooses** who assigns them.

| Mode | Who assigns |
| --- | --- |
| Manual | You, when editing the ticket. Agents cannot |
| Suggest | The spec thread proposes them with the ticket breakdown and waits for your approval |
| Automatic | The spec thread assigns them and reports its choices |

Skills in a repository’s `.bb/skills/` work for every provider. Claude Code lists them as
`bb-global-skills:<name>`. The page lists skills installed in the project’s default checkout, and looks again when you
return to it. New ones are off and marked New for a week. Those reserved for a person to start cannot be turned on, and a
chosen skill that was uninstalled shows as missing.

**Use in all projects** copies the choices, including the skills that run every build and review and the interface check, to every
other project that is set up in Ting. It first shows whose own choices it replaces and changes nothing until you confirm. A
project leaves out what it cannot use, and keeps its own **Who chooses** setting.

##### Going back to an older Ting version

Versions from before the Skills page allow a skill in one stage only, and at most 20 entries per project. A skill that is on for
both **Building** and **Review** takes two entries. If any project has one, the older version cannot read that project's settings,
and Ting's project pages fail in every project. **Use in all projects** can copy such a choice to more projects.

- **Before you go back:** open the Skills page of each project and turn off one of the two switches for every skill that has both
  on. This also brings a project with more than 20 entries back within the limit.
- **If the pages already fail:** install the newer version again, turn those switches off in the same way, then go back. Install it
  over the older one. Removing the plugin deletes its settings.

Edit a ticket to override its specialists in any mode. The approved list belongs to the ticket's
implementation project. In the spec thread, `show-plan` gives guidance for the mode by project, with the approved skills.
`add-ticket` and `triage-ticket` accept `--specialists name,name`, or `none` to clear.

The specialist runs inside the existing implementer or reviewer thread through the Skill tool. The
configured ticket and review skills still lead, and Ting keeps its own verdict. Ting stops a run when a
chosen skill is missing, no longer approved or reserved for a person to start, except for the interface check below. It also stops when the
implementer reports that a skill would not load. The Run tab shows which
specialists Ting requested. Check the worker's thread to confirm it loaded them. GitHub and legacy
markdown tickets have no specialists of their own.

#### Interface check

Any ticket can name `interfaces:better-interface` as a specialist, without the project approving it first. In Suggest and
Automatic, the spec thread names it on tickets that change what people see and shows that choice with the ticket breakdown for
your approval. In Manual, you tick it when editing the ticket.

When such a ticket changes interface files, one review opens the changed screens in the running app and checks them with the skill.
This is the first review that gets past the required checks, so it happens once per ticket. Later rounds and a **Re-review** only
confirm that the bugs it found are fixed. Implementing the ticket again starts over. Its findings follow the same rule for
what fails a review.

When a ticket changes interface files without naming the skill, the review has a note about it and runs no check. The note never
changes the verdict. GitHub and legacy markdown tickets cannot name specialists, so they get neither.

If the skill is not installed or the app cannot be opened, the review says so on its `INTERFACE:` line and goes on. To turn the
check off for a project, turn off `better-interface` for review under **Project skills → Choose skills**. Tickets that name it then go on without it,
and get no note.

### Effort

**Implementer reasoning** in the plugin settings decides how hard implementers think. A Ting ticket can name its own effort:
`low`, `medium`, `high`, `xhigh` or `max`. It covers building the ticket and fixing its review bugs, also after a retry or a
restart. Reviews and the final review never use a ticket's effort.

The spec thread suggests an effort only for tickets that need more or less than the setting, and shows it with the ticket breakdown
for your approval. `add-ticket` and `triage-ticket` accept `--effort level`, or `none` to follow the setting again. You can also
choose it when editing a ticket. Like any change to a ticket, it needs your approval before the ticket runs.
The ticket shows its effort, and the Run tab shows the one the run used.

### Models per spec

A spec has three roles. **New spec**, **Plan in chat** and **Edit spec** can choose any provider and model that bb has on the machine for each,
with its own effort:

- The **Boss** is the spec's own thread. It plans the spec, writes the tickets, follows the runs and asks you about decisions. It doesn't build.
  Without a choice it is Claude Code with its default model. A thread that you made into a spec is its boss, with the provider and model it has.
- The **Builder** starts every ticket of the spec. A ticket's own effort still wins.
- The **Reviewer** does the ticket reviews and the final review.

Without a choice, the builder and reviewer use the models in the plugin settings, which are Claude Code's. Evidence and suggestions don't use the
choices, and neither do GitHub issues and markdown tickets.

A change counts from the next thread that Ting starts. A builder that already works keeps its provider and model for fixes, answers and **Retry**
in the same thread. Changing the models keeps every approval, and only you can do it: agents see the choice in `show-plan` but
can't change it, also not the boss. The spec shows the models in use, and the Run tab shows what each thread started with.

Another model or effort for the boss counts from its next turn, in the same thread. bb can't change the provider of a thread, so another
provider starts a new thread, after you confirm it. The conversation doesn't come along: the new boss reads the spec, its tickets and what has
happened so far, and starts nothing. Running tickets go on and report to the new boss. The old thread stays open for reading but can't change
the spec any more. If the new thread gets no answer from its provider, the old boss keeps the spec.
The new boss gets a new worktree, because agent settings that the old one left behind could run outside its sandbox. Glossary and ADR changes
that are not published stay in the old worktree, so publish them first.

A provider with bb's `auto` mode, such as Claude Code or Codex, always runs in it. A provider without it runs in `full` and can read
and change anything on the machine without asking. You confirm that for each spec and role, and again after choosing another
provider. The spec then shows **Full access**. bb's permission limit for the machine has to allow `full`.

If the provider, the model, its effort, the access or a skill that the role needs is missing, Ting starts nothing and says what to
change. It never picks another provider or model.

### Changes to agent configuration

Reviewers start in the branch under review and follow its agent settings, skills and instructions. Ting stops
before every review, with or without specialists, if the branch changes `.claude`, `.agents`, `.bb`, `.mcp.json`,
`CLAUDE.md` or `AGENTS.md`, or the same for another agent, such as `.codex`, `.opencode`, `opencode.json` or `.cursor`, compared with the base branch, or edits files that they link to or import with `@path`.
Review those tickets by hand, or merge the configuration first.

## Shared backlog

Ting opens on the specs of all projects, as a list or a board, grouped by what they need. Its search also finds tickets, and merged and
dropped work. Choose **New spec** and describe what you want. That opens a planning thread. Any other bb thread can become a spec too: write “make this a Ting spec” there.
Code in that thread that is not committed does not come along, and the agent is told to warn you.

A spec opens on its tickets in five steps: To do, Ready, Running, Review and Done. Its buttons follow what it is doing, and **⋯** holds
the rest, such as editing it or adding a ticket. A ticket opens on its own page: what to build, its checklist, what happened, evidence
and code changes. An item on the checklist gets a tick when a review confirmed it. **Open thread** goes to the boss on a
spec and to the builder on a ticket.

**Code changes** on a ticket shows only what that ticket changed. While it is being built, that is its worktree compared with the commit
it started from. After its review it is the commits Ting saved when it published the ticket, so it can still be read when the worktree is
gone. Ting reads them from the project’s checkout and fetches missing ones, but never changes its files, branch or index. A ticket from
before Ting saved commits says so and links to the spec. **Code changes** on a spec, under **⋯**, shows its open and merged PRs per
ticket. Work that belongs to no ticket is under **Other changes**. Files you mark as viewed are marked in both. On a wide screen, choose
line numbers to ask the agent about those lines.

Specs and tickets live in the plugin’s SQLite database on this bb server. Inside a spec, the sidebar and its search show specs planned in the
selected project or with tickets targeting it. Choose **All projects** to see the shared backlog.
**Edit spec** changes its name, its text, its models and the project for new tickets. If someone else changes the same spec or ticket while you edit, Ting shows
their change and keeps your text until you choose. A running ticket can't be edited. Existing assignments stay intact. Use **Export Markdown** on a spec to copy
its plan and tickets before uninstalling Ting, which removes plugin data.

- Start from **New spec**, or choose **Plan in chat** on a spec without a thread for a persistent planning thread in a separate worktree.
  When the thread is idle, an idea offers **Write spec**. A saved spec offers **Make tickets**.
  Both use the same conversation and retain the skills’ approval steps. Once tickets exist the
  header shows progress and **Open in Ting**.
  From that thread, use `bb wkng-ting show-plan`, `save-plan --revision N --title … --body …`, or `add-ticket --title … --body … --status ready|todo`.
  Use the revision from `show-plan` for N. Omit `--title` to preserve the existing title. The skill chooses Ready for well-defined agent work and To do for missing inputs or human decisions.
  Omitting status defaults to To do. Ting checks the tracked prerequisite before work starts.
  For existing tickets use `triage-ticket --ticket N --revision R --status ready|todo` in the
  linked thread with the ticket revision from show-plan. Add `--assign-default` to fill an empty assignment. You can change or clear the assignment before implementation.
  These commands operate on the thread’s own spec. From any other thread, `suggest-ticket --spec N --title … --body …`
  adds a To do ticket to an existing spec for you to triage. Plans without domain doc edits need no GitHub account.
- If the spec already has an open PR, choose **⋯ → Link a pull request** in its implementation project.
  Paste the GitHub PR URL. In Single PR mode, tickets for that repository use its latest head and append to the same PR.
  A closed, replaced or rewritten branch that loses the linked commit stops the run. Other repositories keep their own branches.
- Add tickets, choose an implementation project or leave them unassigned, and optionally select a
  prerequisite in the same spec. A dependency can span repositories. A Done prerequisite unblocks work in the same repository. In another repository the spec PR must also be merged.
- In project settings, choose Ting and configure the GitHub repository and account to run code.
  An existing GitHub Issues project can also implement shared tickets using its configured repository.
  A Ready ticket with a project and no open dependency has a **Run** button.
- bb groups new implementation threads under the linked spec thread, with each review under its
  implementer. If the spec thread is missing or archived, the implementation starts at the top level.
  Worker results stay in Ting without waking the planning agent. Each worker uses a separate worktree.
- The threads that build and review Ting's own tickets have the same row at the top: the ticket's number, what it is doing
  now and **Open in Ting**. A final reviewer's row opens the spec. A thread from an earlier review says which round it was.
  Uncommitted files in the planning worktree are never inherited. Passing work publishes to GitHub using the strategy selected at spec creation. Ting records the link. In a single-PR spec the ticket is then Done, before the merge. A closed PR takes it back to Review. Changes requested on GitHub leave it Done, and the spec waits for you (see [Changes to finished work](#changes-to-finished-work)). The spec stays under Active until all its PRs are merged.
- Projects previously using markdown open the shared backlog by default. **Legacy markdown board**
  still reads existing files. Existing plans are not imported, deleted or modified by this change.

### On a phone

On a phone a spec shows its steps under each other, with the main buttons at the bottom and the rest under **⋯**. You can run, pause,
stop, answer, request changes and publish evidence. Code changes can only be read. Editing and settings are for desktop, and say so.

### Parallel tickets

Three slots are shared across projects. **Whole spec** runs up to three independent tickets at once. You can also choose **Run** on each. When all slots are in use, or the spec has reached its own limit, a ticket
waits in line and starts by itself. Pausing the spec or stopping the ticket takes it out of the line. Dependencies
still gate admission: in a single-PR spec, a prerequisite in the same repository unblocks the next
ticket as soon as it is Done. One in another repository must also be merged, and when nothing else can run
the spec asks you to merge that PR. Implementation and review run in separate worktrees. Only one ticket at
a time publishes for a spec and repository.

If another ticket advances the branch, Ting asks the worker to merge that exact commit,
resolve conflicts within scope and run checks again. Ting verifies ancestry and sends the
combined change through a fresh review against the new base before pushing. If integration
fails, inspect the worker's worktree. Ting never force pushes or merges a PR.

If publishing is interrupted after a passing review, **Retry** finishes it: Ting checks what already
reached GitHub and does only the rest, without implementing again. Editing the ticket's text or project,
or marking it Done, drops the reviewed commit and Retry starts over. On a GitHub issue, Retry with notes also starts over.

### Moving tickets

On the spec's page, drag a ticket to another column, or use the button on the ticket's own page. The server decides both the same way.

| Move | Button | What happens |
| --- | --- | --- |
| To do → Ready | **Mark ready** | It joins a running **Whole spec** if it is approved. Otherwise nothing starts |
| Ready → Running | **Run** | It starts, or waits in line |
| Running or Review → Ready | **Stop** | It stops and keeps its code |
| Done → Running | **Request changes** | It asks what should change |

Any other move goes back and says why. So does a ticket that waits for another one, or that changed while you moved it.

### Questions, pause and stop

An agent that needs a decision ends its work with one question. The ticket then shows as Needs you, and only the tickets that depend on
it wait. Choose **Answer** and reply in the builder’s thread, or on the ticket’s page on a phone. That ticket continues with your answer, without another click. If you changed the ticket or its spec meanwhile, choose **Approve changes** first.
Until you answer, neither you nor an agent can move the ticket or change its status.

**Pause** lets running tickets finish and starts no new ones. **Stop** ends running work at once and keeps its code. **Retry** goes on from
there, in the same thread and worktree. When saved code only waits for a new review, **Re-review** is the main button on the ticket and its spec, as long as the builder’s thread isn’t archived. **Retry** is then under ⋯ on a ticket without a pull request.

### Tokens

Next to **Run**, Ting shows how much is left at the provider that does the work, on the machine that builds the ticket, from bb's provider
usage. When the builder and the reviewer use different providers it shows both. The limit with the least left counts. With less than 20% left a run starts no new tickets, and goes on by itself after the reset. Running
tickets, their reviews and fixes finish. **Continue now** goes on without waiting, and starting by hand asks first. When usage is
unknown, or comes from a pool of accounts, Ting says so and holds nothing back.

### Final review

When every ticket in a spec with two or more tickets is Done, one fresh reviewer reads the spec and the whole change in all its
PRs. Deleting tickets until one is left does not skip a review that already started once. It looks only for tickets that clash and parts of the spec nobody built, and changes nothing. It runs in a thread under the
spec's thread without waking it. Final reviews run one at a time across all specs and use none of the three slots.

- A problem sends its own ticket back with the finding, to be fixed and reviewed as usual. If that ticket's PR is already merged, or
  the spec uses a PR per ticket, the fix becomes a new To do ticket instead. In a single-PR spec, work after a
  merge starts from the base branch and gets a new branch and PR.
- A missing part that belongs to no ticket becomes a new To do ticket. The spec needs you until you approve it. Deleting it or
  marking it Done turns it down.
- When a request is turned down, the spec needs you until you choose **Accept without changes**, also after other new code. An agent can
  close a ticket, but cannot accept that. The next reviewer is told only about what you accepted.
- A pass counts only for the commits and base branch it reviewed. After new code the review runs again and looks at what changed.
  A PR that targets another base branch than the project's settings stops the spec.
- A reviewer that is cut off or gives no verdict is replaced once, as in a ticket's review. After that, after five final reviews without a pass, or when you choose
  **Stop**, the spec stops. **Run final review** lets it go on.

Pausing a spec lets a final review finish but starts no fixes.

### Drop, bring back and delete

**⋯ → Drop** is for a spec you won't finish. It ends running work and moves the spec to Dropped. Its threads, code, tickets and pull
requests stay, and the spec says when a pull request is still open. Nothing in it starts, also not after a restart, a token reset or an
answer to a ticket's question. A merged spec can't be dropped.

**Bring back** restores the tickets. If you didn't change the text, your approval still counts, but nothing starts until you choose it.
A spec with an open pull request comes back paused, so Ting doesn't fix that pull request before you go on. Resuming, starting or
answering any ticket, or accepting the spec ends the pause. A final review waits for **Run final review**, which ends it too. The exception is a ticket whose question you have answered: it goes on with your answer.

**⋯ → Delete** removes the spec and its tickets for good, and asks first.

### A suggestion after the merge

After the merge, one short thread compares the bugs that reviews listed in the spec with each other and with up to 40 from earlier specs in the
same project, with the reviewer's model. If a kind of bug from this spec came up more than once, the spec suggests one check that would catch it. **Make it a ticket** creates a new spec with that
ticket, which waits for your approval. **No thanks** ends it. A spec never gets a second suggestion.

### What a ticket cost

`bb wkng-ting stats --spec N` prints four numbers per ticket, with totals for the spec. Add `--json` for JSON. It only reads what Ting has saved.

- **Tokens per 100 changed lines:** every thread of the ticket, split into build, fixes and each review round, by model and effort. The
  weighted total is input × 1 + cache write × 1.25 + cache read × 0.1 + output × 5. The spec's planning and final review threads are not included.
  Ting reads the session logs of Claude Code and Codex when a turn ends, sub-agents included, and keeps only each message's ID, time, model and usage.
  Other providers keep no numbers for a whole thread, so their part and the totals with it are unknown.
- **Changed lines:** added plus deleted in the ticket's own commits, without merges, lockfiles, generated files and files marked `linguist-generated`.
  A line that a fix changes again counts again.
- **Escaped bugs:** proven bugs found after the ticket was Done. A final review saves the ones it finds. Save others with
  `bb wkng-ting escaped-bug --ticket N --source final-review|ci|user|spot-check|after-merge --severity serious|normal --proof "<text>"`.
  This does not change the ticket.
- **Bugs in reviews**, only in the total: why each bug got as far as a review. `unclear-ticket`, `missed-case`, `broke-existing`, `access-data` or
  `failed-check`, and `unknown` for reviews from before Ting asked. A bug that a later review repeats counts again.
- **False alarms:** findings that the implementer called wrong, with a reason, and the next review agreed about.
- **Corrections:** how often you sent the ticket back with **Request changes** or **Fix these**. Unknown for tickets that were Done before Ting counted them.

A number is unknown when any part of it is, for example when a log is gone or the thread ran on another machine than bb's server. Totals
say which tickets they leave out, and are unknown themselves when a thread on another provider than Claude Code can't be counted. Within about five minutes of starting, Ting fills in older tickets whose logs still exist.

### Changes to finished work

**Request changes** on a Done ticket sends it back with your note. It continues from the spec's latest code, is reviewed and becomes Done again,
and then the final review and the checks run again. Tickets that depend on it stay Done. A merged spec doesn't offer it.

When someone who can write to the repository requests changes on the spec's PR and it has a ticket's work in it, the spec shows as Needs you with the comments. Leave out the ones you don't want,
change which ticket each goes to, and choose **Fix these**. A comment on a ticket that is still being fixed waits until that one is Done, unless you choose another ticket or leave it out. No comment reaches an agent before that, and then it is marked as untrusted. Comments from people
who can't write to the repository are shown but never sent, and their requests don't hold up the spec. The request stays open until you choose **Fix these**, the same person approves or
dismisses it, or someone trusted approves a newer commit. In a spec with one PR per ticket, requested changes hold up the ticket instead.

### Checks and conflicts

Every five minutes, and after each ticket, Ting asks GitHub about the latest commit of each open PR. A spec is **Ready to merge** when all its
tickets are Done, a required final review passed, and every PR passes its checks without conflicts. What GitHub has not said yet does
not count as passing. A new commit waits at least two minutes, so that all its checks have time to show up. Ting notifies you
once per commit.

When a check fails or a PR conflicts, the last ticket on that PR goes back to be fixed and reviewed as usual. This happens once. If the problem
stays, the spec needs you and names the check. Once the PR is good again, also without the
fix, the ticket is Done again and a new problem gets a new try. A fix waits for a running
final review, and starts nothing on a paused spec. With one PR per ticket, a problem on the spec PR goes straight to you.

A PR that another repository waits for must pass its own checks before Ting asks you to merge it, but not the final review.

The GitHub account in the project's settings needs read access to checks and commit statuses. A classic token needs the `repo` scope for
a private repository. Without that access the spec needs you and says so. Ting never merges, force pushes or approves a PR.

### Approval and restarts

Only a click on the Ting page approves work. A new spec opens on a page with its text and its tickets, and **Approve** covers both. It starts nothing.
**Run** then starts one ticket or the whole spec. Commands and RPC calls can start approved work, but never approve it.
bb cannot tell a program on this Mac that imitates a browser from the page itself.

Approval holds for the exact revisions you saw. After the spec's text changes, running tickets finish and nothing new starts
until you choose **Continue with the new text**. **See what changed** compares it with the text you approved. A ticket that was added or changed waits for its own
**Approve**, and the rest of the run goes on. You can add tickets until the spec is merged. A spec that was ready to merge then goes back to Ready to run.

When bb or the plugin restarts, a run continues by itself if nothing changed. A ticket that was cut off goes on in the
same thread and worktree. If the spec or a ticket changed, the spec needs you and says why. If GitHub
can't be reached, Ting tries again every minute, up to ten times, before it shows the failure. Paused and stopped
specs stay that way, and a paused one still finishes its running tickets. A ticket stays stopped if Ting can't tell whether its worker had started. A re-review that was cut off does too.

### One spec PR with a PR per ticket

Choose **Spec PR + ticket PRs** in New idea, or use `bb wkng-ting create-plan --stacked`.
Single PR remains the default.

Each repository gets one draft spec PR into the configured base. A planning PR or linked PR is used
when present. Otherwise Ting opens one when the first ticket starts. GitHub needs a commit to open
a PR, so that branch starts with an empty one.

Tickets in a project run one at a time. Each passing ticket opens a draft PR into the spec PR. Ting does not
register a GitHub stack, because merging a stacked PR also merges the spec PR into the base. Merge the ticket PR into the spec PR to finish the ticket. A run of the
whole spec then starts the next one after the next sync. Setting a ticket to Done checks GitHub right away.
When every ticket is in, merge the spec PR into the base. Ting never merges.

If a ticket owns the spec PR, for example after linking a PR, it is Done with the note **Spec PR open**
once it is approved. A dependency in another repository always waits for the spec PR to merge.

If opening the spec PR or a ticket PR fails, start or **Retry** the ticket again and Ting continues from the
saved commit. If a PR closed without merging or a branch diverged, check it on GitHub.
Deleting a ticket leaves its published branch in the spec’s history.

### Deleting shared backlog items

Choose **⋯ → Delete** on a ticket, or on a spec
to remove a whole spec and all its tickets. Check the ID, title and ticket count before
**Confirm delete**. This affects the shared backlog in every project and cannot be undone.
Use **Export Markdown** first if you need a copy.

Stop queued or running work first. Change dependencies on other tickets before removing an
individual prerequisite. Deleting a spec leaves bb threads, worktrees, GitHub PRs and source
files intact. An imported spec can be imported again from its original files.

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

## GitHub Issues and legacy boards

- `bb wkng-ting plan | run | status | stop | version`.
- For each eligible issue (at most 3 at once, the rest queued): a fresh Claude Code thread implements
  and verifies it in its own worktree (from a remote branch, which Ting fetches with its
  own token first, so local unpushed commits never reach a PR), a fresh Claude Code thread reviews it (up to 5
  rounds, bugs go back to the implementer), then a PR that closes the issue, or a
  `needs-human` label with a comment explaining why.
- For GitHub issues, choose one pull request per ticket (default) or one per spec.
  In spec mode, tickets with a parent share a PR from `ting/spec-<spec>` and run one at a time.
  Each ticket adds its commits and a section with `Closes #n`. GitHub issues target `main`.
- On a managed markdown ticket, **Grill this ticket** and **Split ticket** send the request
  to the spec thread. **Triage this ticket** appears for `needs-triage` and `needs-info`.
  The thread records the outcome in the ticket’s `Status:` line and commits the edit.
  Ting pushes committed changes when the thread goes idle. **Grill again** uses the same thread.
- Choose **Implement** or run `bb wkng-ting run --ticket 02` inside the spec thread.
  Ting runs one ticket per spec at a time, checks the remote tip before landing it,
  and sends the result to the thread. It fast-forwards the clean worktree and leaves
  uncommitted edits alone.
- An optional nightly run at 02:00, switched on per project.
- In the plugin's settings, the gh accounts logged in on this Mac, with the active one marked and
  a button to make another active (`gh auth switch`, for the whole Mac).
- A **Ting** page: it opens on the shared backlog. Pick a bb project in the sidebar for its GitHub Issues or markdown board, with its specs in the
  sidebar under Active / Drafts (managed markdown threads and unfinished GitHub ideas) / Done (every ticket merged or closed),
  with a search over the tracker's specs and tickets by title or number, each spec's tickets grouped by what needs you (a PR's size, or "too big, split?" past 50 files; running work against Ting's 3 slots), and a ticket's details,
  blockers and PR beside them. These boards read GitHub issues (a spec is an issue with sub-issues) or legacy markdown files in the
  repository (`<folder>/<spec>/spec.md` and `issues/NN-*.md`, status from `Status:`). Ting reads
  managed specs from their open PRs on GitHub and other specs from the base branch.
  On these boards a ticket's Code tab takes the page: the reviewer's Where to look (up to 5 `file:line — note`
  lines from the last review round; each opens its file at that line), its changed files as a
  folder tree under flagged (the files Where to look names), source, tests ("all pass" when the
  run's last test command passed) and generated (hidden), each diff in bb's viewer, "1 of N flagged"
  previous / next, Viewed marks and j / k / v keys, and Open PR, Open implementer thread and Split
  ticket. Code shows the PR
  that closes a GitHub ticket, or for a markdown ticket the GitHub commit that set
  it `Status: resolved` (and that commit's PR), which may cover sibling tickets.
  Lines selected in a diff go to a Chat pane with Add to chat: quoted into a new
  thread in the project, or into the composer of one of the project's threads.
  A spec's Spec tab shows its Problem, Solution, User stories (each with chips for the tickets whose
  `Story: N` line names it) and Out of scope, warns when the spec was edited after unfinished tickets
  were made, and offers Grill again. On GitHub trackers, the
  Grilling log tab shows the New idea thread's questions and answers.
  A ticket's Details tab shows its status and labels, What to build, its acceptance criteria as a
  read-only checklist with how many are done, links to its spec (and story), the tickets it blocks and
  waits on, and its history from the GitHub timeline (gate labels, PR opened, closed), with Implement,
  Grill this ticket and a link to GitHub.
  Implement queues ready tickets through the same implement → review → PR run. A markdown
  ticket's implementer commits the change with the ticket's `Status: resolved` and its PR names the
  ticket file; Ting writes nothing to the checkout, and the page reads the ticket's run
  (running, failed) and that PR (to review, merged; closed unmerged makes it ready again). A failed
  run's ticket follows a PR from the run's branch (open: to review, merged: done), or Mark resolved.
  The Run tab follows a run live (the implementer's latest steps, the command it is running, files touched) and records its last test command's passed count and result, read from the output, and
  the Review tab shows its review rounds (verdict, files, time, reason) under a banner saying how it ended; a failed one
  offers notes for Retry with notes, Mark resolved (markdown tickets, for work that landed some other
  way; the ticket then reads done), and Continue in thread opens the implementer thread.
- **Docs** starts on for new ideas, planning a shared spec and regrilling. It selects
  `/mattpocock-skills:grill-with-docs` to update the glossary and ADRs. Turn it off for `/grill-me`.
  Shared planning leaves documentation changes in the planning worktree for review.
- For GitHub issues, **New idea** starts a Claude Code thread in the project checkout.
  Write spec under its header sends `/to-spec`.
- A stage row under the header of any thread in a GitHub-tracked project where `/to-spec` (or `/to-tickets #<spec>`) is sent,
  spotted by a `message.dispatch` hook that never holds or changes a message: Spec → Tickets → Build,
  each running or done, with one next step: none while writing, Read spec and Make tickets
  (`/to-tickets #<spec>`) once the spec is published, then "N running · M of K merged" from the
  board (re-read every 30 s; tickets closed without merging don't count) and Open in Ting once tickets exist.
  A typed command's spec or tickets are the linked issue or the spec's sub-issues made since it was sent.

## Rules enforced in code

Ting never merges a PR or pushes to `main` or `master`. It discards a review if the reviewer
changes files. Infrastructure code under `infra/`, Terraform configuration and environment
variable definitions follow the normal ticket review process. Ting rejects paths containing
`.tfstate` (case-insensitive), including backups and files removed by a later commit.

Each ticket's part of a pull request starts with **To know**: decisions made without you, what was not tested for real, known gaps, and every
changed file with check settings, such as lint, TypeScript or CI. Ting finds those files by name itself. A part that the builder left out says
"not reported". Builders may not loosen a check, and a review fails one that did, unless the ticket asks for it. That rule is an instruction. The list is not.

When a change adds or changes tests, the reviewer breaks the behaviour behind the most important one, in a copy outside the worktree. A test that stays green is a bug.

## Deployment approval

Unattended workers must leave live operations such as deployment, apply and destroy for a
separate, explicitly approved step. They report the required steps and keep secret values out
of commits. These are worker instructions. Ting does not intercept shell commands. Configure
deployment credentials and CI approval gates in the target project accordingly.

## Setup

Open the Ting page, pick a project in the sidebar and choose Ting or GitHub Issues in settings.
Set the repository and gh account. GitHub access uses your `gh` login for that account, read fresh each run;
the token stays on the server and is never given to an agent.

## Move a markdown project to Ting

Open **Shared backlog → Set up skills and import .scratch**. Copy the prompt into a bb thread in
the source project. It calls `/setup-matt-pocock-skills` and asks for a preview before any import.
If the repo uses an older copy of the skill, choose **Other** and supply the workflow in the prompt.

`bb wkng-ting import-scratch` previews the default checkout, including local files. It reads
`.scratch/<slug>/spec.md` (or `map.md`) and `issues/NN-name.md`. Review the output and the source
for material you don't want shared. Apply the printed command only after approval. Changes to the
source or project invalidate the preview. Each project and slug imports once. Repeating the import
skips previous copies, including edited specs. Compare subsequent changes manually.

The import keeps the original text, assigns tickets to the source project, maps a single dependency
to the new ID and leaves ambiguous open tickets in To do. Review multiple or missing dependencies
before marking Ready. Duplicate ticket numbers, cycles and validation errors roll back the batch.
Ting never deletes source files. Other checkout branches and notes outside this layout stay separate.

## PR evidence

Project settings → PR evidence starts on **Automatic** for a new project. A project set up before keeps
its setting, and one without a setting stays **Off**. **Manual** enables capture on an open ticket PR.
**Automatic** has each implementer save its screenshots and evidence report while it works, so no
extra thread runs. Ting checks the report before each review and asks the implementer once to correct one it
cannot use. A report that is still wrong does not stop the ticket. Capturing from a ticket's Evidence page, in either mode, starts a separate Claude Code
thread in a managed worktree. A capture that ended without a report leaves the implementer's in place. Use it for video, a demo, or when the implementer left no report.
Use the target project's setup prompt to document its mock commands and supported states.

The Evidence page reads a local preview from the storage of the thread that made it. Keep a capture
thread and its checkout until publication. An implementer's report covers its ticket's own commits;
a separate capture compares the PR base and head, and the ticket title narrows what to demonstrate.
Evidence stays valid when later tickets add commits to a shared PR. It is out of date when Ting passes a
new commit for the same ticket, when its commit leaves the branch, when a failed check was fixed on the PR
without a passed review, or when an implementer's report is older than the review that its last code answers. Nothing can be published to a closed PR.

**Look through and publish** on a spec that is ready to merge lists the evidence of all its tickets.
What is ready is chosen, and what is out of date can't be. If one can't be published, the others still
are, and Publish tries it again. Ting asks once whether everything chosen is made-up data, and asks again when
you choose something else. The server refuses to publish without that confirmation. Publishing the same evidence twice changes nothing on the PR.
There is no RPC method or command that publishes, so an agent can't ask for it.

**Publish without asking, if the repository is private** is off until the user turns it on in project settings, and only the
page can do that. With it, in **Automatic**, Ting publishes an implementer's valid report itself when the ticket passes, if
GitHub says the repository is private. Nobody looks for private data first, and what is published becomes public if the
repository does. The choice counts for that repository only. Public and internal repositories and separate captures
always wait for the click. If Ting can't read the repository's visibility or the upload fails, it logs why and
the evidence waits for the click.

Review the text, media and any HTML source for private data. The worker's mock-data declaration
is not a privacy scan. Only confirm publication after checking the preview. Ting checks the
content digest, a separate capture's worktree and the PR again, publishes ticket-specific artifacts with the selected
GitHub account and updates its own block in the PR body. The GitHub CLI extension
`github/gh-pr-artifact` is required for publication. Check both the artifact and PR body
after any upload error. Uploads and body edits are separate GitHub operations.

The capture contract is a UTF-8 evidence.json at the root of BB_THREAD_STORAGE with plain text
summary, before, after, verified and unverified, plus mockOnly set to true. A change without anything
to see can add beforeOutput and afterOutput: what the program really printed. Optional files
are before.png, after.png, before.mp4, after.mp4 and demo.html. Total limit is 6 MiB,
including up to 512,000 bytes for the standalone HTML demo. Ting displays HTML as source
until published and links the interactive GitHub artifact afterward.
