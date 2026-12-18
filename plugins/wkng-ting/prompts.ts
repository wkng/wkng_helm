import type { Issue, Ticket } from "./ting.ts";

function ticketBlock(ticket: Ticket): string {
  if (ticket.kind === "github") return issueBlock(ticket);
  if (ticket.kind === "ting") return [
    `Ting ${ticket.spec}/${ticket.ticket}: ${ticket.title}`, ticket.text, "Spec", ticket.specText,
    "Ting stores this plan in bb. Do not write tracker files, update GitHub issues or change ticket status.",
  ].join("\n");
  return [
    `Ticket ${ticket.spec}/${ticket.ticket}: ${ticket.title}`,
    `File: \`${ticket.path}\`. Its spec: \`${ticket.specPath}\`.`,
    "",
    ticket.text.trim(),
    ...(ticket.specText === null
      ? []
      : ["", "The spec, as the project's checkout has it (it may not be in this worktree yet):", "", "<spec>", ticket.specText.trim(), "</spec>"]),
  ].join("\n");
}

/** What the agent is working on, as the prompt's opening names it. */
const what = (ticket: Ticket) => (ticket.kind === "github" ? "one GitHub issue" : ticket.kind === "ting" ? "one Ting ticket" : "one ticket from this project's markdown tracker");

/** How the implementer's commit names and closes the ticket. */
function commitStep(ticket: Ticket): string {
  if (ticket.kind === "github") return `4. Commit to the current branch with a message that references #${ticket.number}.
   Leave the working tree clean.`;
  if (ticket.kind === "ting") return `4. Commit the implementation referencing Ting ${ticket.ticket}. Leave the working tree clean.`;
  return `4. Commit to the current branch with a message that references ${ticket.spec}/${ticket.ticket}.
   In that commit, also set the \`Status:\` line of \`${ticket.path}\` to \`resolved\`: that is how
   this tracker closes a ticket. If the file is not in this worktree yet, add it as shown above
   with that Status. Leave the working tree clean.`;
}

function issueBlock(issue: Issue): string {
  const comments = issue.comments.length
    ? issue.comments.map((c, i) => `Comment ${i + 1}:\n${c}`).join("\n\n")
    : "(no comments)";
  return [
    `Issue #${issue.number}: ${issue.title}`,
    "",
    issue.body.trim() || "(no description)",
    "",
    comments,
  ].join("\n");
}

export function implementerPrompt(ticket: Ticket, notes?: string): string {
  const retry = notes?.trim()
    ? `
An earlier attempt failed review. A human read the review and left these notes for
this attempt; follow them:

<notes>
${notes.trim()}
</notes>
`
    : "";
  return `You are implementing ${what(ticket)} in this worktree. You are unattended: nobody
will answer questions, so make reasonable decisions and record them in your summary.

<issue>
${ticketBlock(ticket)}
</issue>
${retry}
Do this:

1. Read \`AGENTS.md\` and the docs it points to for the area you touch.
2. Implement the issue test-first with the \`/tdd\` skill.
3. Run the checks in \`AGENTS.md\` (\`## Checks\`) for every package you changed. All must pass.
${commitStep(ticket)}

Rules:

- Do not push, open PRs, or call \`gh\`. Ting does that.
- Never commit to or check out \`main\`. Stay on the branch you were given.
- Never touch \`infra/\` or Terraform state. If the issue needs that, stop and say so.
- Never use \`--no-verify\`.
- Keep the change to what the issue asks for.

Finish with a short summary: what changed, tests added, checks run and their result,
and any decision you made without asking.`;
}

/** `base`: the commit the implementer started from; the change is `base..HEAD`. */
export function reviewerPrompt(ticket: Ticket, branch: string, base: string, round: number, maxRounds: number): string {
  return `You are reviewing one change. You must NOT change, create, delete, stage or commit
any file, and must not push or call \`gh\`. Read and run checks only.

Return your review only in your final response. Do not message the parent thread,
even if bb suggests it. Ting reads your response and handles feedback.

This worktree starts at the implementer's branch \`${branch}\`. Review round ${round} of ${maxRounds}.

The ${ticket.kind === "github" ? "issue" : "ticket"} it implements:

<issue>
${ticketBlock(ticket)}
</issue>${ticket.kind === "markdown" ? `\n\nThe change is expected to set \`${ticket.path}\` to \`Status: resolved\`; that is how this tracker closes a ticket.` : ""}

Do this:

1. Read \`AGENTS.md\` and any \`CLAUDE.md\`, and the docs they point to for the touched area.
2. Read the change: \`git --no-pager log --oneline ${base}..HEAD\` and \`git --no-pager diff ${base}...HEAD\`.
   Commits below \`${base}\` are not part of this change.
3. Review it with the \`/code-review\` skill against \`${base}\`, on both axes: our standards
   (AGENTS.md / CLAUDE.md) and the issue (does it do what the issue asks, no more?).
4. Run the checks in \`AGENTS.md\` (\`## Checks\`) for every package the diff touches.
   Installing dependencies is fine only into gitignored paths; \`git status --porcelain\`
   must be empty when you finish.
5. Fail the change if it touches \`infra/\` or Terraform state.

Output: a numbered list of findings, each with file:line, what is wrong, and why it
matters. Only list problems that must be fixed before merge. Then a line \`WHERE TO LOOK:\`
followed by up to 5 lines, one per spot a human reviewer should read first, each exactly
\`path/from/repo/root:line — one-line note\` (leave the lines out if nothing stands out).
Then, as the very last line, exactly one of:

VERDICT: PASS
VERDICT: FAIL`;
}

export function fixPrompt(findings: string): string {
  return `A reviewer found the problems below. Fix them test-first with /tdd, commit, run the
checks in AGENTS.md, leave the working tree clean, and reply with a short summary.

<findings>
${findings}
</findings>`;
}

export function commitNudgePrompt(): string {
  return "Your working tree is not clean or has no commits on this branch. Commit your finished work to the current branch (never main, never --no-verify), leave the working tree clean, and reply with a one-line summary.";
}
