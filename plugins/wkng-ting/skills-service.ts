// Which skills each project uses. The choices live in the project's tracker settings, as the main
// skills and the specialists; this file only reads and changes them there.
import { createHash } from "node:crypto";
import { experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import {
  approvedSpecialists, byInstalledName, catalog, defaultSpecialists, installedName, INTERFACE_SKILL, isInterfaceSkill, isLoadable, providerCommands, resolveSkills, resolveSpecialists, shortName, STANDARDS_SKILL, TOO_MANY, tooMany,
  type ExecutionSkills, type InstalledSkill, type Role, type SpecialistConfig, type WorkerSkills,
} from "./execution-skills.ts";
import { boardTag, trackerConfig, trackersTag, type SkillRow, type TrackerConfig } from "./rpc.ts";
import { command, PROVIDER, type PlanningSkill } from "./skill-thread.ts";

type Stage = SpecialistConfig["skills"][number]["stage"];
type Choices = Pick<TrackerConfig, "skills" | "specialists">;
type ProjectRef = { project: string };

const stages = ["implement", "review"] as const;
const roleOf: Record<Stage, Role> = { implement: "ticketSkill", review: "reviewSkill" };
const NEW_DAYS = 7;
const PERSON_ONLY = "Only you can start this one, so Ting can’t use it";
const refuse = (code: "conflict" | "invalid" | "not_found", message: string) => new experimental_PluginRpcRefusal({ code, message });
const bare = (name: string) => name.replace(/^\//, "");
const checkIsOn = (config: SpecialistConfig) => config.interfaceCheck !== "off";

/** Every skill a project can use or has chosen. `reserved`: the ones only a person may start. */
function rows(tracker: Choices, defaults: ExecutionSkills, installed: InstalledSkill[], reserved: Set<string>): SkillRow[] {
  const config = tracker.specialists ?? defaultSpecialists;
  const has = (name: string) => installed.some(s => s.name === name);
  const called = (name: string) => installedName(name, has) ?? name;
  const chosen = approvedSpecialists(byInstalledName(config.skills, has));
  const main = { ...defaults, ...tracker.skills };
  const leads = (name: string, stage: Stage) => called(bare(main[roleOf[stage]])) === name;
  // The interface check is a setting of its own, so it has a row whether or not its skill is installed.
  const wanted = [...stages.map(stage => called(bare(main[roleOf[stage]]))), ...chosen.map(s => s.name), called(INTERFACE_SKILL)];
  const missing = [...new Set(wanted)].filter(name => !installed.some(s => s.name === name));

  return [...installed, ...missing.map(name => ({ name, description: null }))].map(({ name, description }) => {
    const isCheck = isInterfaceSkill(name);
    const gone = missing.includes(name);
    const [implement, review] = stages.map(stage => {
      if (leads(name, stage)) return { on: true, locked: `Every ${stage === "implement" ? "build" : "review"} runs this skill. Choose another one in Settings.` };
      if (name === STANDARDS_SKILL) return { on: true, locked: "Every build and review loads this skill while it is installed." };
      const on = isCheck ? stage === "review" && checkIsOn(config) : chosen.some(s => s.name === name && s.stage === stage);
      // What is on can always be turned off.
      const locked = on || (isCheck && stage === "review") ? null
        : isCheck && stage === "implement" ? "This skill checks changed screens, so it only works in review."
        : gone ? "This skill is not installed in this project."
        : reserved.has(name) ? `${PERSON_ONLY}.` : null;
      return { on, locked };
    }) as [SkillRow["implement"], SkillRow["review"]];
    const led = stages.filter(stage => leads(name, stage)).map(stage => stage === "implement" ? "build" : "review");
    const note = gone ? led.length ? "Missing, so runs stop" : isCheck ? checkIsOn(config) ? "Not installed, so the check is skipped" : "Not installed" : "Missing, so tickets that use it stop"
      : led.length ? `Runs every ${led.join(" and ")}`
      : reserved.has(name) ? PERSON_ONLY
      : isCheck ? "UI tickets only"
      : name === STANDARDS_SKILL ? "Used in every build and review" : null;
    return { name, description, missing: gone && (!isCheck || led.length > 0 || config.interfaceCheck === "automatic"), note, implement, review };
  });
}

/** The same for two projects that use the same skills. */
function fingerprint({ skills = {}, specialists = defaultSpecialists }: Choices) {
  return JSON.stringify([
    skills.ticketSkill && bare(skills.ticketSkill), skills.reviewSkill && bare(skills.reviewSkill),
    approvedSpecialists(specialists.skills).map(s => `${s.stage} ${s.name}`).sort(), checkIsOn(specialists),
  ]);
}

/** The short names of what a project chose itself. */
function ownChoices({ skills = {}, specialists = defaultSpecialists }: Choices) {
  const names = [...Object.values(skills).map(bare), ...approvedSpecialists(specialists.skills).map(s => s.name)].map(shortName);
  return [...new Set(names)].sort().concat(checkIsOn(specialists) ? [] : [`${shortName(INTERFACE_SKILL)} off`]);
}

export function skillsService(bb: BbPluginApi, ops: {
  defaults(): Promise<ExecutionSkills>;
  trackerKey(project: string): string;
  savedTracker(project: string): Promise<TrackerConfig | null>;
  now(): Date;
}) {
  // Every change reads the saved settings first, so changes wait for each other.
  let tail: Promise<unknown> = Promise.resolve();
  function inTurn<T>(task: () => Promise<T>): Promise<T> {
    const next = tail.then(task);
    tail = next.catch(() => undefined);
    return next;
  }

  const listed = async (project: string) => providerCommands((await bb.sdk.skills.list({ projectId: project, environmentId: null })).skills);
  type Listed = Awaited<ReturnType<typeof listed>>;
  const forWorkers = (skills: Listed) => skills.filter(s => s.providers.includes(PROVIDER));

  /** Which of these skills a worker may not load itself. */
  async function reservedIn(project: string, skills: Listed) {
    const names = await Promise.all(skills.map(async s => {
      const { content } = await bb.sdk.skills.getContent({ projectId: project, environmentId: null, skillId: s.id, path: "SKILL.md" });
      return isLoadable(content) ? [] : [s.name];
    }));
    return new Set(names.flat());
  }

  async function requireTracker(project: string) {
    const tracker = await ops.savedTracker(project);
    if (!tracker) throw refuse("not_found", "Set up this project in Ting first.");
    return tracker;
  }

  async function save(project: string, tracker: TrackerConfig) {
    // Settings that do not parse could never be read again, nor repaired in Ting.
    await bb.storage.kv.set(ops.trackerKey(project), trackerConfig.parse(tracker));
    bb.rpc.experimental_invalidate([trackersTag, ...boardTag({ project })]);
  }

  async function requireSpecialists(project: string, names: string[]) {
    if (!names.length) return [];
    const installed = forWorkers(await listed(project));
    const known = names.map(name => {
      const found = installedName(name, name => installed.some(s => s.name === name));
      if (!found) throw Error(`/${name} is unavailable for ${PROVIDER} in this project. Check Ting project skills or enable the skill.`);
      return found;
    });
    const [reserved] = await reservedIn(project, installed.filter(s => known.includes(s.name)));
    if (reserved) throw Error(`/${reserved} can only be started by a person, so Ting cannot use it as a specialist.`);
    return [...new Set(known)];
  }

  /** Finds the name that a provider uses for a skill. */
  async function knownTo(project: string, provider: string) {
    const names = new Set(provider === PROVIDER ? forWorkers(await listed(project)).map(s => s.name)
      : (await bb.sdk.projects.commands({ projectId: project, provider })).commands.filter(c => c.source === "skill").map(c => c.name));
    return (name: string) => installedName(name, n => names.has(n));
  }
  function lacks(provider: { name: string }, skill: string, role: string): never {
    throw Error(`${provider.name} does not have the skill /${skill} in this project, so nothing was started. Add the skill for ${provider.name}, or choose another ${role} in Edit spec.`);
  }
  /** The commands of these planning skills on the provider of a spec's boss. Throws when it lacks one. */
  async function planningCommands(project: string, provider: { id: string; name: string }, skills: PlanningSkill[]) {
    const known = await knownTo(project, provider.id);
    return skills.map(skill => {
      const name = bare(command(skill));
      return `/${known(name) ?? lacks(provider, name, "Boss")}`;
    });
  }

  /**
   * What a worker on this provider has to load, by the names it knows them under. Throws when it lacks one.
   * `specialists`: those of the ticket. The settings can name a skill with its plugin, and the provider can know it without.
   */
  async function workerSkills(project: string, stage: Stage, provider: { id: string; name: string }, specialists: string[]): Promise<WorkerSkills> {
    const tracker = await ops.savedTracker(project);
    const own = resolveSpecialists(tracker?.specialists, specialists)[stage];
    if (provider.id === PROVIDER) {
      const { defaults, skills } = await skillCatalog({ project });
      const role = roleOf[stage];
      const skill = bare(resolveSkills(defaults, tracker?.skills, skills, [role], PROVIDER)[role]);
      const has = (name: string) => skills.some(s => s.name === name && s.providers.includes(PROVIDER));
      return { skill, specialists: await requireSpecialists(project, own), interfaceSkill: installedName(INTERFACE_SKILL, has) ?? INTERFACE_SKILL, standardsSkill: has(STANDARDS_SKILL) ? STANDARDS_SKILL : undefined };
    }
    const main = bare({ ...await ops.defaults(), ...tracker?.skills }[roleOf[stage]]);
    const known = await knownTo(project, provider.id);
    const called = (name: string) => known(name) ?? lacks(provider, name, stage === "implement" ? "Builder" : "Reviewer");
    const result = { skill: called(main), specialists: [...new Set(own.map(called))], interfaceSkill: known(INTERFACE_SKILL) ?? INTERFACE_SKILL, standardsSkill: known(STANDARDS_SKILL) };
    if (own.length) {
      // bb lists no providers for its own skills, which every provider gets.
      const installed = (await bb.sdk.skills.list({ projectId: project, environmentId: null })).skills.filter(s => !s.providers.length || s.providers.includes(provider.id));
      const unlisted = result.specialists.find(name => !installed.some(s => s.name === name));
      if (unlisted) throw Error(`Ting could not check whether ${provider.name} may start the skill /${unlisted} itself, so nothing was started. Remove it from the ticket, or choose another ${stage === "implement" ? "Builder" : "Reviewer"} in Edit spec.`);
      const [reserved] = await reservedIn(project, installed.filter(s => result.specialists.includes(s.name)));
      if (reserved) throw Error(`/${reserved} can only be started by a person, so Ting cannot use it as a specialist.`);
    }
    return result;
  }

  async function skillCatalog({ project }: ProjectRef) {
    const skills = await listed(project);
    return { defaults: await ops.defaults(), skills: catalog(skills) };
  }

  /** The skills that appeared in the last week. What was there at the first look is not new. */
  async function recent(project: string, names: string[]) {
    const key = `skills-seen:${project}`;
    const seen = await bb.storage.kv.get<Record<string, string>>(key);
    const now = ops.now();
    const added = names.filter(name => seen?.[name] === undefined);
    const all = { ...seen, ...Object.fromEntries(added.map(name => [name, seen ? now.toISOString() : ""])) };
    if (added.length) await bb.storage.kv.set(key, all);
    return new Set(names.filter(name => all[name] && now.getTime() - Date.parse(all[name]) < NEW_DAYS * 86_400_000));
  }

  /** What another project gets, or null when it has the same choices already. It keeps who picks specialists for a ticket. */
  async function copyTo(project: string, current: TrackerConfig, source: TrackerConfig, defaults: ExecutionSkills) {
    const installed = forWorkers(await listed(project));
    const has = (name: string) => installed.some(s => s.name === name);
    const called = (name: string) => installedName(name, has) ?? name;
    const wanted = approvedSpecialists(byInstalledName(source.specialists?.skills ?? [], has));
    const reserved = await reservedIn(project, installed.filter(s => wanted.some(w => w.name === s.name)));
    const usable = (name: string) => has(name) && !reserved.has(name);
    const leftOut = wanted.filter(s => !usable(s.name)).map(s => s.name);
    const skills: Partial<ExecutionSkills> = {};
    for (const role of Object.values(roleOf)) {
      const name = bare(source.skills?.[role] ?? defaults[role]);
      if (!has(called(name))) leftOut.push(name);
      // Without its main skill a project cannot run, so it keeps its own.
      const next = has(called(name)) ? source.skills?.[role] : current.skills?.[role];
      if (next) skills[role] = next;
    }
    const { interfaceCheck: _, ...kept } = current.specialists ?? defaultSpecialists;
    const interfaceCheck = source.specialists?.interfaceCheck;
    const tracker: TrackerConfig = { ...current, skills, specialists: { ...kept, skills: wanted.filter(s => usable(s.name)), ...(interfaceCheck && { interfaceCheck }) } };
    return fingerprint(tracker) === fingerprint(current) ? null
      : { tracker, own: ownChoices(current), leftOut: [...new Set(leftOut.map(shortName))].sort() };
  }

  async function planForAll(project: string) {
    const source = await requireTracker(project);
    const defaults = await ops.defaults();
    const others = (await bb.sdk.projects.list({})).filter(p => p.id !== project);
    const plans = await Promise.all(others.map(async ({ id, name }) => {
      const current = await ops.savedTracker(id);
      if (!current) return { id, name, state: "notSetUp" as const };
      try {
        const copy = await copyTo(id, current, source, defaults);
        return copy ? { id, name, state: "changes" as const, before: current, ...copy } : { id, name, state: "same" as const };
      } catch (error) {
        // The user sees which project this is, and the others can still go on.
        bb.log.warn(`Could not read the skills of project ${id}: ${String(error)}`);
        return { id, name, state: "unread" as const };
      }
    }));
    return { plans, digest: createHash("sha256").update(JSON.stringify([source.skills, source.specialists, plans])).digest("hex") };
  }

  const handlers = {
    skillCatalog,
    async skills({ project }: ProjectRef) {
      const tracker = await requireTracker(project);
      const all = await listed(project);
      const usable = forWorkers(all);
      const installed = catalog(usable);
      const isNew = await inTurn(() => recent(project, installed.map(s => s.name)));
      const skills = rows(tracker, await ops.defaults(), installed, await reservedIn(project, usable))
        .map(s => !s.note && isNew.has(s.name) && !s.implement.on && !s.review.on ? { ...s, note: "New" } : s);
      return { skills, canAdd: all.some(s => shortName(s.name) === "manage-skills") };
    },
    chooseSkill: ({ project, name, stage, on }: ProjectRef & { name: string; stage: Stage; on: boolean }) => inTurn(async () => {
      const tracker = await requireTracker(project);
      const usable = forWorkers(await listed(project));
      const row = rows(tracker, await ops.defaults(), catalog(usable), await reservedIn(project, usable.filter(s => s.name === name))).find(s => s.name === name);
      if (!row) throw refuse("not_found", "This skill is not installed in this project.");
      if (row[stage].locked) throw refuse("invalid", row[stage].locked);
      if (row[stage].on === on) return null;
      const config = tracker.specialists ?? defaultSpecialists;
      const rest = byInstalledName(config.skills, known => usable.some(s => s.name === known)).filter(s => s.name !== name || s.stage !== stage);
      const specialists: SpecialistConfig = isInterfaceSkill(name) ? { ...config, interfaceCheck: on ? "automatic" : "off" }
        : { ...config, skills: on ? [...rest, { name, stage }] : rest };
      if (tooMany(specialists.skills)) throw refuse("invalid", TOO_MANY);
      await save(project, { ...tracker, specialists });
      return null;
    }),
    /** What "Use in all projects" would do. It changes nothing. */
    async skillsForAll({ project }: ProjectRef) {
      const { plans, digest } = await planForAll(project);
      const named = (state: "notSetUp" | "unread") => plans.filter(p => p.state === state).map(p => p.name);
      return { digest, notSetUp: named("notSetUp"), unread: named("unread"),
        projects: plans.flatMap(p => p.state === "changes" ? [{ id: p.id, name: p.name, own: p.own, leftOut: p.leftOut }] : []) };
    },
    /** Does what `skillsForAll` showed, or nothing when that has changed since. */
    useSkillsInAll: ({ project, digest }: ProjectRef & { digest: string }) => inTurn(async () => {
      const plan = await planForAll(project);
      if (plan.digest !== digest) throw refuse("conflict", "The skills changed after this was shown. Look through it again.");
      for (const p of plan.plans) if (p.state === "changes") await save(p.id, p.tracker);
      return null;
    }),
    setTracker: ({ project, tracker }: ProjectRef & { tracker: TrackerConfig }) => inTurn(async () => {
      await bb.sdk.projects.get({ projectId: project }); // refuses an unknown project
      const previous = await ops.savedTracker(project);
      tracker.skills ??= previous?.skills ?? {};
      const changed = (Object.keys(tracker.skills ?? {}) as Role[]).filter(key => tracker.skills?.[key] !== previous?.skills?.[key]);
      if (changed.length) {
        const { defaults, skills } = await skillCatalog({ project });
        resolveSkills(defaults, tracker.skills, skills, changed, PROVIDER);
      }
      tracker.specialists ??= previous?.specialists;
      // A project saved before this setting existed collects nothing, and stays that way.
      tracker.evidence ??= previous ? previous.evidence ?? "off" : "automatic";
      const known = new Set(previous?.specialists?.skills.map(s => s.name));
      await requireSpecialists(project, (tracker.specialists?.skills ?? []).map(s => s.name).filter(name => !known.has(name)));
      // Keep old board links and cleanup available when editing a legacy project's code target.
      await save(project, previous?.kind === "local" && tracker.kind === "ting"
        ? { ...previous, skills: tracker.skills, specialists: tracker.specialists, code: tracker.code, evidence: tracker.evidence } : tracker);
      return null;
    }),
  };
  return { handlers, skillCatalog, workerSkills, planningCommands };
}
