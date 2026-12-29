import { z } from "zod";

// Only command names belong in settings. Workflow and ticket data stay separate.
export const skillName = z.string().regex(/^\/?[a-zA-Z0-9_-]+(?::[a-zA-Z0-9_-]+)*$/, "Enter one skill name without arguments.");
export const defaultSkills = {
  ticketSkill: "mattpocock-skills:implement",
  reviewSkill: "mattpocock-skills:code-review",
};
export type ExecutionSkills = typeof defaultSkills;

export function invokeSkill(name: string, workflow: string, context = "") {
  const command = skillName.parse(name).replace(/^\//, "");
  // Claude expands user-only skills only when the slash command leads the turn.
  return `/${command} <ting>\n${workflow.trim()}\n</ting>` + (context ? "\n\n" + context : "");
}

// Unknown keys are dropped: saved project settings can still hold the retired specSkill.
export const executionSchema = z.object({ ticketSkill: skillName, reviewSkill: skillName });
export type Role = keyof ExecutionSkills;
export type InstalledSkill = { name: string; providers: string[]; description: string | null };

const BB_PREFIX = "bb-global-skills:";
/** bb injects its own skills into every provider and lists no providers for them. Claude Code sees them under a prefix. */
export function providerCommands<T extends InstalledSkill & { scope: string }>(skills: T[]): T[] {
  return skills.flatMap(s => s.scope.startsWith("bb-")
    ? [{ ...s, name: BB_PREFIX + s.name, providers: ["claude-code"] }, { ...s, providers: ["codex"] }] : [s]);
}

/** Ting itself adds this to one review of each ticket that changes the interface. */
export const INTERFACE_SKILL = "interfaces:better-interface";

const specialistName = skillName.refine(name => !name.startsWith("/"), "Omit the leading slash.");
export const specialistNames = z.array(specialistName).max(5).refine(names => new Set(names).size === names.length, "Choose each specialist once.");
/** The skills a project lets tickets add to the worker that runs each stage. */
export const specialistConfig = z.object({
  mode: z.enum(["manual", "suggest", "automatic"]),
  skills: z.array(z.object({ name: specialistName, stage: z.enum(["implement", "review"]) }).strict()).max(20)
    .refine(skills => new Set(skills.map(s => s.name)).size === skills.length, "Add each specialist once."),
  /** One review of a ticket that changes the interface also runs INTERFACE_SKILL. Unset: automatic. */
  interfaceCheck: z.enum(["automatic", "off"]).optional(),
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
    // Ting decides when a review runs INTERFACE_SKILL, also when a ticket names it.
    review: chosen.filter(s => s.stage === "review" && s.name !== INTERFACE_SKILL).map(s => s.name),
  };
}

/** Workers load specialists through the Skill tool, which refuses skills reserved for a person. */
export function isLoadable(content: string) {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content)?.[1] ?? "";
  return !/^disable-model-invocation:\s*true\s*$/m.test(frontmatter);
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
  const result = executionSchema.parse({ ...executionSchema.parse(defaults), ...overrides });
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
