import { defaultSkills, invokeSkill, noSpecialists } from "./execution-skills.ts";
import { shellGuidance } from "./skill-thread.ts";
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
  if (ticket.kind === "ting") return `4. Commit the implementation referencing Ting ${ticket.ticket}. Leave the working tree clean. On later follow-ups after the automated run ends, request verification with \`bb wkng-ting sync-ticket --ticket ${ticket.ticket.slice(2)}\` after committing fixes.`;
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

const infrastructureRules = "Infrastructure code, Terraform configuration and environment variable definitions are allowed. Never include secret values or modify Terraform state. Deployments, applies, destroys and other live infrastructure changes require separate explicit human approval. Do not execute them in this unattended run, including through scripts. Report any required operator steps.";

const checkRules = shellGuidance + " Run checks directly using the repository’s documented commands. Never source temporary shell scripts with dot or source, or use eval to set up tests. Use inherited settings, the project’s documented environment loader, or inline assignments for non-secret local test settings only. Keep secrets out of commands and logs. If a check needs approval, do not repeat the blocked command or bypass Safety Net. Report any check you could not run.";

const commitRules = "Check your Git instructions before committing, including any restrictions on Co-Authored-By trailers. Verify the commit message with git log -1 --format=%B.";

/** For changes a user can see. The reviewer opens the app too, so the check does not rest on the implementer's word. */
const browserRules = "If the change affects what a user sees or does in a web UI, check it in bb's built-in browser. Load the `browser-automation` skill and open a local headless session. Do not use another browser tool, or a desktop session, which carries the user's sign-ins. Start the app the way the repository documents, with seeded data and its documented test sign-in only. Go through the changed flow, and check it at phone and desktop width. Look for console errors. Close the session and stop only the servers you started. Say what you checked and what you saw. If the app cannot run or needs a sign-in you do not have, say exactly what was not checked. Never claim an unchecked result.";

const workerRole = "Use the supplied ticket as the tracker record. Ting runs the independent review after your commit. Do not start another review, spawn workers, push or open PRs.";

const listSkills = (names: string[]) => names.map(name => `\`${name}\``).join(", ");

export function implementerPrompt(ticket: Ticket, notes?: string, skill = defaultSkills.ticketSkill, specialists = noSpecialists.implement): string {
  const retry = notes?.trim()
    ? `
An earlier attempt stopped or failed. Follow these notes for this attempt:

<notes>
${notes.trim()}
</notes>
`
    : "";
  return invokeSkill(skill, `Implement ${what(ticket)} in this worktree. This run is unattended. Use the approved scope and test seams in the supplied context.
If an unresolved product decision blocks work, report it and stop. Ting handles review and publication. Return results in your final response only. Do not message the parent thread.

${workerRole}

Do this:

1. Read \`AGENTS.md\` and the docs it points to for the area you touch.
2. Use the supplied ticket as the source of truth. Keep the existing UI unless a change is requested.
${specialists.length ? `   Before editing, load these specialist skills with the Skill tool: ${listSkills(specialists)}.
   Apply them only within the ticket's scope. The ticket, repository rules and Ting's workflow win over their
   advice. If one cannot be loaded, stop without committing. Explain why, then end with exactly this line, using
   the name above: SPECIALIST UNAVAILABLE: <name>
` : ""}3. Run the checks in \`AGENTS.md\` (\`## Checks\`) for every package you changed. All must pass.
${commitStep(ticket)}
   ${commitRules}

Rules:

- Do not push, open PRs, or call \`gh\`. Ting does that.
- Never commit to or check out \`main\`. Stay on the branch you were given.
- ${infrastructureRules}
- ${checkRules}
- ${browserRules}
- Never use \`--no-verify\`.
- Keep the change to what the issue asks for.

Finish with a short summary: what changed, tests added, checks run and their result,
what you saw in the browser, and any decision you made without asking.`, `<issue>
${ticketBlock(ticket)}
</issue>${retry}`);
}

/** `base`: the commit the implementer started from; the change is `base..HEAD`. */
export function reviewerPrompt(ticket: Ticket, branch: string, base: string, round: number, maxRounds: number, skill = defaultSkills.reviewSkill, specialists = noSpecialists.review): string {
  return invokeSkill(skill, `Review against \`${base}\` using the supplied ticket as the spec. You must NOT change, create, delete, stage or commit
any file, and must not push or call \`gh\`. Read and run checks only.

Return your review only in your final response. Do not message the parent thread,
even if bb suggests it. Ting reads your response and handles feedback.

This worktree starts at the implementer's branch \`${branch}\`. Review round ${round} of ${maxRounds}.

${ticket.kind === "markdown" ? `\n\nThe change is expected to set \`${ticket.path}\` to \`Status: resolved\`; that is how this tracker closes a ticket.` : ""}

Ting review constraints:
- Scope: \`git --no-pager diff ${base}...HEAD\`. Commits below \`${base}\` are not part of this change.
- Run the checks in \`AGENTS.md\` for every package the diff touches. Install dependencies only
  into ignored paths. Leave \`git status --porcelain\` empty.
- ${infrastructureRules}
- ${checkRules}
- ${browserRules} Save screenshots outside the worktree. A UI you could not open is not a reason for
  VERDICT: INTERRUPTED. Report it above the findings.
- If required checks or either review axis cannot be completed, explain why and end with VERDICT: INTERRUPTED.
- Request changes for broken checks, Terraform state or secret values.
${specialists.length ? `- Also review the diff with these specialist skills, loaded with the Skill tool: ${listSkills(specialists)}.
  Report only problems this change introduced or made worse. Use Ting's output and verdict format in place of
  theirs. Start each of their findings with the skill name. If one cannot be loaded or completed, end with
  VERDICT: INTERRUPTED.
` : ""}
Output: a numbered list of findings, each with file:line, what is wrong, and why it
matters. Only list problems that must be fixed before merge. Then a line \`WHERE TO LOOK:\`
followed by up to 5 lines, one per spot a human reviewer should read first, each exactly
\`path/from/repo/root:line — one-line note\` (leave the lines out if nothing stands out).
Then, as the very last line, exactly one of:

VERDICT: PASS
VERDICT: FAIL
VERDICT: INTERRUPTED`, `<issue>
${ticketBlock(ticket)}
</issue>`);
}

export function reconcilePrompt(commit: string) {
  return `The spec advanced while you worked. Merge commit ${commit} into your current ticket branch with git merge --no-edit ${commit}. Preserve both tickets. Resolve conflicts only within the approved scope. If blocked, leave the worktree intact and report why. Run the required checks again and leave clean commits. No push, reset, rebase or gh. Ting reviews the combined result. ${checkRules} ${infrastructureRules} ${commitRules}`;
}

export function fixPrompt(findings: string, skill = defaultSkills.ticketSkill): string {
  return invokeSkill(skill, `Fix the review findings below, commit, run the
checks in AGENTS.md, leave the working tree clean, and reply with a short summary. ${commitRules}
${infrastructureRules}
${checkRules}
${browserRules}
${workerRole}`, `<findings>
${findings}
</findings>`);
}

export function commitNudgePrompt(): string {
  return "Your working tree is not clean or has no commits on this branch. Commit your finished work to the current branch (never main, never --no-verify), leave the working tree clean, and reply with a one-line summary. " + commitRules + " " + infrastructureRules + " " + checkRules;
}
