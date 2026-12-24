import { z } from "zod";
import { shellGuidance } from "./skill-thread.ts";

// Only command names belong in settings. Workflow and ticket data stay separate.
export const skillName = z.string().regex(/^\/?[a-zA-Z0-9_-]+(?::[a-zA-Z0-9_-]+)*$/, "Enter one skill name without arguments.");
export const defaultSkills = {
  ticketSkill: "mattpocock-skills:implement",
  specSkill: "mattpocock-skills:implement-spec",
  reviewSkill: "mattpocock-skills:code-review",
};
export type ExecutionSkills = typeof defaultSkills;

export function invokeSkill(name: string, workflow: string, context = "") {
  const command = skillName.parse(name).replace(/^\//, "");
  // Claude expands user-only skills only when the slash command leads the turn.
  return `/${command} <ting>\n${workflow.trim()}\n</ting>` + (context ? "\n\n" + context : "");
}

export function specExecutionPrompt(skill: string, plan: { id: number; revision: number; strategy: string },
  tickets: number[], limit: number, run: string) {
  return invokeSkill(skill, `Coordinate Ting S-${plan.id} revision ${plan.revision} in this spec thread.
Read bb wkng-ting show-plan. Check the dependency graph and identify the first runnable tickets within the approved selection: ${tickets.map(n => "T-" + n).join(", ")}. Maximum concurrent tickets: ${limit}.
Ting is the tracker and executor for this skill. Its queue provides fresh workers, isolated worktrees, integration, independent review, fixes, publication and cleanup. Use the existing ${plan.strategy === "stacked" ? "stacked PRs" : "shared spec PR per repository"} strategy.
Do not start subagents, run spec-workflow again, edit files, reset branches, push, change tracker status, mark PRs ready, approve, merge or deploy.
If the selection and scope are sound, delegate the approved graph exactly once with:
bb wkng-ting dispatch-spec --run ${run}
If blocked, use bb wkng-ting dispatch-spec --run ${run} --blocked and explain what decision is needed. A stale or cancelled run must stay stopped.
Return a short summary and end this turn. Ting will report back to this thread.
${shellGuidance}`);
}
