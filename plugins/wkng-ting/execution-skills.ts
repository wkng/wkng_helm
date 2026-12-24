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

export const executionSchema = z.object({ specSkill: skillName, ticketSkill: skillName, reviewSkill: skillName }).strict();
export type Role = keyof ExecutionSkills;
export type InstalledSkill = { name: string; providers: string[]; description: string | null };

const BB_PREFIX = "bb-global-skills:";
/** bb injects its own skills into every provider and lists no providers for them. Claude Code sees them under a prefix. */
export function providerCommands<T extends InstalledSkill & { scope: string }>(skills: T[]): T[] {
  return skills.flatMap(s => s.scope.startsWith("bb-")
    ? [{ ...s, name: BB_PREFIX + s.name, providers: ["claude-code"] }, { ...s, providers: ["codex"] }] : [s]);
}

/** Provider plugins live outside the worktree. Other skills can come from the branch under review. */
export function mayLoadFromBranch(name: string) {
  return !name.includes(":") || name.replace(/^\//, "").startsWith(BB_PREFIX);
}

const specialistName = skillName.refine(name => !name.startsWith("/"), "Omit the leading slash.");
export const specialistNames = z.array(specialistName).max(5).refine(names => new Set(names).size === names.length, "Choose each specialist once.");
/** The skills a project lets tickets add to the worker that runs each stage. */
export const specialistConfig = z.object({
  mode: z.enum(["manual", "suggest", "automatic"]),
  skills: z.array(z.object({ name: specialistName, stage: z.enum(["implement", "review"]) }).strict()).max(20)
    .refine(skills => new Set(skills.map(s => s.name)).size === skills.length, "Add each specialist once."),
}).strict();
export type SpecialistConfig = z.infer<typeof specialistConfig>;
export type Specialists = Record<SpecialistConfig["skills"][number]["stage"], string[]>;
export const noSpecialists: Specialists = { implement: [], review: [] };

export function resolveSpecialists(config: SpecialistConfig | undefined, names: string[]): Specialists {
  const chosen = names.map(name => {
    const found = config?.skills.find(s => s.name === name);
    if (!found) throw Error(`/${name} is not an approved specialist in this project. Edit the ticket or check Ting project skills.`);
    return found;
  });
  return {
    implement: chosen.filter(s => s.stage === "implement").map(s => s.name),
    review: chosen.filter(s => s.stage === "review").map(s => s.name),
  };
}

/** Workers load specialists through the Skill tool, which refuses skills reserved for a person. */
export function requireLoadable(name: string, content: string) {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content)?.[1] ?? "";
  if (/^disable-model-invocation:\s*true\s*$/m.test(frontmatter))
    throw Error(`/${name} can only be started by a person, so Ting cannot use it as a specialist.`);
}

export function selectionGuidance(mode: SpecialistConfig["mode"]) {
  const pick = "Match each ticket's acceptance criteria to the descriptions. Most tickets need none. Each specialist costs extra tokens.";
  switch (mode) {
    case "manual": return "The user assigns specialists in Ting. Do not choose any.";
    case "suggest": return `${pick} Show the suggested specialists with the ticket breakdown. Pass --specialists only for choices the user approved.`;
    case "automatic": return `${pick} Pass your choices with --specialists and report them with the ticket IDs.`;
  }
}

export function catalog(entries: InstalledSkill[]) {
  const commands = new Map<string, InstalledSkill>();
  for (const { name, description, providers } of entries) {
    if (!skillName.safeParse(name).success || name.startsWith("/")) continue;
    const existing = commands.get(name);
    commands.set(name, { name, description: existing?.description ?? description,
      providers: [...new Set([...(existing?.providers ?? []), ...providers])] });
  }
  return [...commands.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function resolveSkills(defaults: ExecutionSkills, overrides: Partial<ExecutionSkills> | undefined,
  installed: InstalledSkill[], roles: Role[], provider: string) {
  const result = executionSchema.parse({ ...executionSchema.strip().parse(defaults), ...overrides });
  for (const role of roles) {
    const name = result[role].replace(/^\//, "");
    if (!installed.some(s => s.name === name && s.providers.includes(provider)))
      throw Error(`/${name} is unavailable for ${provider} in this project. Check Ting project skills or enable the skill.`);
  }
  return result;
}

export function trialPrompt(name: string, provider: "claude-code" | "codex", task: string) {
  const prompt = invokeSkill(name, "Advisory feedback only. Do not edit files, delegate, publish, or change ticket or PR state. If the skill needs those actions, explain the limitation and stop.", task.trim());
  return provider === "codex" ? "$" + prompt.slice(1) : prompt;
}
