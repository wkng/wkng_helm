# How Matt Pocock uses agent skills

## What he demonstrates

In [a feature build on his course video manager](https://www.aihero.dev/real-world-feature-build-with-claude-code), Pocock starts with a concrete ambiguity. A lesson can exist only in the database or also have files on disk. He uses `/grill-me` to explore how transitions should work, captures the decisions in a PRD, then splits the work into GitHub issues. He hands implementation to an unattended Ralph loop and checks the results through QA.

The vocabulary survives that session. In [his example from the same project](https://github.com/mattpocock/skills/blob/main/README.md), “materialization cascade” names what happens when a lesson gets a place on disk. A later bug report can use that term without explaining the course hierarchy again.

## What he recommends

Pocock’s [v1.1 workflow](https://www.aihero.dev/skills/skills-changelog-v1-1-wayfinder-to-spec-to-tickets-grilling-improvements) gives the human a decision point after the interview. Confirm the shared understanding before proceeding. Then use `/to-spec` to describe the outcome and `/to-tickets` to split it into independently testable slices with explicit dependencies. Each ready ticket can have its own implementation session. His [skill reference](https://github.com/mattpocock/skills/blob/main/README.md#reference) describes how `/implement` brings in test-driven development and code review.

Older walkthroughs use different names. In v1.1, `/to-prd` became `/to-spec`, and `/to-plan` and `/to-issues` merged into `/to-tickets`. The [upstream changelog](https://github.com/mattpocock/skills/blob/main/CHANGELOG.md) also records the switch from `CONTEXT.md` to `GLOSSARY.md`.

## Applying it here

Follow the [local tracker guide](../agents/issue-tracker.md). Keep the interview in the Ting planning thread, save the approved spec there and record prerequisites when creating tickets. A ticket with cleared dependencies still needs [human approval for unattended work](../agents/triage-labels.md). Check the [pinned skill copies](../../skills-lock.json) when comparing this checkout with upstream.

## Current workflow and sources

Matt’s [workflow guide](https://github.com/mattpocock/skills/blob/main/skills/engineering/ask-matt/SKILL.md) recommends Docs on in a repository. The [interview](https://github.com/mattpocock/skills/blob/main/skills/productivity/grilling/SKILL.md) groups independent questions with recommendations and waits for confirmation. [Domain modeling](https://github.com/mattpocock/skills/blob/main/skills/engineering/domain-modeling/SKILL.md) records agreed terminology and decisions. Prototype uncertain behavior when seeing it run would answer the question.

Small changes can go straight to implementation. For larger builds keep the interview, [spec](https://github.com/mattpocock/skills/blob/main/skills/engineering/to-spec/SKILL.md) and [ticket breakdown](https://github.com/mattpocock/skills/blob/main/skills/engineering/to-tickets/SKILL.md) together, then start fresh workers. [Whole-spec implementation](https://github.com/mattpocock/skills/blob/main/skills/engineering/implement-spec/SKILL.md) integrates completed work and reviews the combined branch. The [PR skill](https://github.com/mattpocock/skills/blob/main/skills/engineering/pr/SKILL.md) asks for evidence and a risk assessment. The workflow guide reserves triage for incoming work and recommends a retrospective after shipping.

## What I would change in Ting

I compared the shared tracker at [1201e7e](https://github.com/wkng/wkng_helm/tree/1201e7e/plugins/wkng-ting) with the workflow above. These are proposals for Ting. They preserve the original board, the Docs switch and the existing human approval rules.

### 1. Carry decisions into implementation

[Planning](../../plugins/wkng-ting/backlog-service.ts) runs in its own worktree. The [docs prompt](../../plugins/wkng-ting/skill-thread.ts) allows glossary and ADR edits there. [Workers](../../plugins/wkng-ting/prompts.ts) get the ticket and spec text and start from [a Git branch](../../plugins/wkng-ting/ting.ts). Uncommitted planning edits can be invisible to them.

At Write spec, summarize decisions, proposed documentation changes and outstanding questions in the planning thread. Let the user review the changes. Copy approved decisions into the spec and attach documentation patches to the appropriate repository for review. Keep unapproved changes out of worker branches.

Verify this by defining a term during grilling and opening a fresh worker in another project. It should know what the term means from the approved spec alone. With Docs off, no glossary or ADR patch should appear.

### 2. Make changes to the interface explicit

The [unattended prompt](../../plugins/wkng-ting/prompts.ts) permits judgment calls. Give the worker a clear default when a ticket changes storage or behavior. Preserve the existing screens, controls and interaction patterns. For an unresolved visual choice, request a prototype and the user's decision before marking the ticket Ready. Capture the agreed result as an acceptance criterion, then include before-and-after evidence in the PR.

For the backlog migration, a suitable criterion would have been “Open the same ticket from the original grouped list and inspect Details, Code, Review and Run without switching to a separate board.”

### 3. Support every prerequisite and distinguish integration from release

[SQLite](../../plugins/wkng-ting/backlog.ts) stores one prerequisite. [The tracker guide](../agents/issue-tracker.md) puts additional blockers in prose and keeps those tickets in To do. A passing run enters Review, and [Done follows merge](../agents/issue-tracker.md). This can force an early merge even when the next ticket is meant to build on the same open spec PR.

- Store every dependency as a separate link. Detect cycles, preserve existing links and use the same eligibility check in the UI and at dispatch.
- For one repository, allow a reviewed prerequisite to count as integrated only while its verified commit is present on the same spec branch. Keep Done for merged work. Recheck after a branch change.
- Across repositories, default to waiting for the prerequisite to merge. Require an explicit release check when a deployed API is needed. A merged change alone cannot establish deployment.

Test a ticket that depends on both an API and a client library. Completing either one alone must leave it blocked. Start with manual launches. The [queue](../../plugins/wkng-ting/run-queue.ts) already serializes writes to a shared branch.

### 4. Keep approval separate from ticket quality

Use the existing planning thread for Grill → Write spec → Make tickets. Bring the [existing stage controls](../../plugins/wkng-ting/ui/DraftRow.tsx) to shared planning. Offer a short path for a small, well-understood change. For larger work, review the proposed slices, targets, blockers and tests together before publishing. Skip repeat triage on approved generated tickets. Preserve the [human gate](../agents/triage-labels.md) on unattended execution.

### 5. Review the combined result

Ting already asks for TDD and a review against both the spec and engineering standards. Its [PR generator](../../plugins/wkng-ting/ting.ts) appends per-ticket summaries. Add a final check against the complete spec and the combined diff for each repository. Record tests passed, failed or skipped, visual evidence where relevant, and rollback risk. Offer a short retrospective when the user has to correct an assumption. Turn repeated mistakes into checks or project guidance.
