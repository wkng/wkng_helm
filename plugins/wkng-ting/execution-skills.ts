import { z } from "zod";

// Only command names belong in settings. Workflow and ticket data stay separate.
export const skillName = z.string().regex(/^\/?[a-zA-Z0-9_-]+(?::[a-zA-Z0-9_-]+)*$/, "Enter one skill name without arguments.");
export const defaultSkills = {
  ticketSkill: "mattpocock-skills:tdd",
  reviewSkill: "mattpocock-skills:code-review",
};
export type ExecutionSkills = typeof defaultSkills;

export const shortName = (name: string) => name.split(":").at(-1)!;
/**
 * The name a skill is installed under. Settings and tickets can name it with its plugin ("mattpocock-skills:tdd"),
 * and where it is installed without one it is just "tdd".
 */
export const installedName = (name: string, has: (name: string) => boolean) => [name, shortName(name)].find(has);

export function invokeSkill(name: string, workflow: string, context = "") {
  const command = skillName.parse(name).replace(/^\//, "");
  // Claude expands user-only skills only when the slash command leads the turn.
  // Not every provider expands the command when bb's own instructions come before it in the first message.
  const loaded = `This work follows the \`${command}\` skill. If its instructions are not in this conversation yet, load it first, with your skill tool or by reading its SKILL.md. If you cannot load it, change nothing, explain why and end with exactly this line: SKILL UNAVAILABLE: ${command}`;
  return `/${command} <ting>\n${loaded}\n\n${workflow.trim()}\n</ting>` + (context ? "\n\n" + context : "");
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

/** The skills one worker uses, by the names its provider knows them under. `interfaceSkill`: INTERFACE_SKILL. `standardsSkill`: STANDARDS_SKILL, if it is installed. */
export type WorkerSkills = { skill: string; specialists: string[]; interfaceSkill: string; standardsSkill?: string };

/** The message as bb's composer sends it. The skill it starts with is marked, so that each provider calls it in its own way. */
export const skillInput = (text: string) => marked(text, /^\/(\S+) <ting>\n/.exec(text)?.[1]);
/** The same for a message that always starts with a skill. */
export const commandInput = (text: string) => marked(text, /^\/(\S+) /.exec(text)?.[1]);
function marked(text: string, command: string | undefined) {
  return [{ type: "text" as const, text, mentions: command ? [{ start: 0, end: command.length + 1,
    resource: { kind: "command" as const, trigger: "/" as const, name: command, source: "skill" as const, origin: "user" as const, label: command, argumentHint: null } }] : [] }];
}

/** Any ticket can name this without project approval. Ting runs it once, in a review, if the ticket changes the interface. */
export const INTERFACE_SKILL = "interfaces:better-interface";
export const isInterfaceSkill = (name: string) => name === INTERFACE_SKILL || name === shortName(INTERFACE_SKILL);
/** The coding rules that projects share. Every builder and Standards review loads it where it is installed. */
export const STANDARDS_SKILL = "coding-standards";

const specialistName = skillName.refine(name => !name.startsWith("/"), "Omit the leading slash.");
export const specialistNames = z.array(specialistName).max(5, "A ticket can use at most 5 specialists.").refine(names => new Set(names).size === names.length, "Choose each specialist once.");
/** How many skills a project can approve as specialists. One that is used in both stages counts once. */
const MAX_SPECIALISTS = 20;
const distinct = (skills: { name: string }[]) => new Set(skills.map(s => s.name)).size;
export const tooMany = (skills: { name: string }[]) => distinct(skills) > MAX_SPECIALISTS;
export const TOO_MANY = `A project can use at most ${MAX_SPECIALISTS} extra skills. Turn one off first.`;
/** The skills a project lets tickets add to the worker that runs each stage. A skill can be in both stages. */
export const specialistConfig = z.object({
  mode: z.enum(["manual", "suggest", "automatic"]),
  skills: z.array(z.object({ name: specialistName, stage: z.enum(["implement", "review"]) }).strict())
    .refine(skills => !tooMany(skills), TOO_MANY)
    .refine(skills => new Set(skills.map(s => `${s.stage} ${s.name}`)).size === skills.length, "Add each specialist once per stage."),
  /** `off` skips INTERFACE_SKILL, also when a ticket names it. Unset or `automatic`: it runs when a ticket names it. */
  interfaceCheck: z.enum(["automatic", "off"]).optional(),
}).strict();
export type SpecialistConfig = z.infer<typeof specialistConfig>;
export type Specialists = Record<SpecialistConfig["skills"][number]["stage"], string[]>;
export const noSpecialists: Specialists = { implement: [], review: [] };
/** What a project has until it saves its own choice. */
export const defaultSpecialists: SpecialistConfig = { mode: "suggest", skills: [] };

/** The same choices by the names the skills are installed under. Two names for one skill become one choice. */
export function byInstalledName(skills: SpecialistConfig["skills"], has: (name: string) => boolean) {
  const named = skills.map(s => ({ ...s, name: installedName(s.name, has) ?? s.name }));
  return [...new Map(named.map(s => [`${s.stage} ${s.name}`, s])).values()];
}

/** The specialists a project approved. INTERFACE_SKILL needs no approval and has its own setting. */
export function approvedSpecialists<T extends { name: string }>(skills: T[]) {
  return skills.filter(s => !isInterfaceSkill(s.name));
}

export function resolveSpecialists(config: SpecialistConfig | undefined, names: string[]): Specialists {
  // INTERFACE_SKILL is not loaded like the others, see `interfaceCheck`.
  const chosen = names.filter(name => !isInterfaceSkill(name)).flatMap(name => {
    const approved = installedName(name, known => !!config?.skills.some(s => s.name === known));
    const found = config?.skills.filter(s => s.name === approved) ?? [];
    if (!found.length) throw Error(`/${name} is not an approved specialist in this project. Edit the ticket or check Ting project skills.`);
    return found;
  });
  return {
    implement: chosen.filter(s => s.stage === "implement").map(s => s.name),
    review: chosen.filter(s => s.stage === "review").map(s => s.name),
  };
}

/** `run`: one review checks the changed screens. `note`: reviews only say that the ticket does not name the check. */
export type InterfaceCheck = "run" | "note";
/** What reviews do about a changed interface. `names`: the ticket's specialists, or null when its tracker has none. */
export function interfaceCheck(config: SpecialistConfig | undefined, names: string[] | null): InterfaceCheck | undefined {
  if (!names || config?.interfaceCheck === "off") return undefined;
  return names.some(isInterfaceSkill) ? "run" : "note";
}

/** Workers load specialists themselves, and may not load skills reserved for a person. */
export function isLoadable(content: string) {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content)?.[1] ?? "";
  return !/^disable-model-invocation:\s*true\s*$/m.test(frontmatter);
}

/** How a planner assigns specialists in this project, or null when there are none to assign. */
export function selectionGuidance({ mode, skills, interfaceCheck }: SpecialistConfig) {
  const approved = approvedSpecialists(skills).length > 0;
  const check = interfaceCheck !== "off";
  if (!approved && !check) return null;
  if (mode === "manual") return "The user assigns specialists in Ting. Do not choose any.";
  const pick = "Match each ticket's acceptance criteria to the descriptions. Most tickets need none. Each specialist costs extra tokens.";
  const choose = mode === "suggest"
    ? `${pick} Show the suggested specialists with the ticket breakdown. Pass --specialists only for choices the user approved.`
    : `${pick} Pass your choices with --specialists and report them with the ticket IDs.`;
  const name = `Name ${INTERFACE_SKILL} on each ticket that changes what people see, and leave it off the rest. It needs no approval in the project's settings. One review of the ticket then checks the changed screens, which costs extra tokens. Show which tickets name it with the ticket breakdown, so the user approves that choice, then pass it with --specialists.`;
  return [approved && choose, check && name].filter(Boolean).join(" ");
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
    const known = installedName(name, name => installed.some(s => s.name === name && s.providers.includes(provider)));
    if (known && known !== name) result[role] = known;
    if (!known) throw Error(`/${name} is unavailable for ${provider} in this project. Check Ting project skills or enable the skill.`);
  }
  return result;
}

export function trialPrompt(name: string, provider: "claude-code" | "codex", task: string) {
  const prompt = invokeSkill(name, "Advisory feedback only. Do not edit files, delegate, publish, or change ticket or PR state. If the skill needs those actions, explain the limitation and stop.", task.trim());
  return provider === "codex" ? "$" + prompt.slice(1) : prompt;
}
