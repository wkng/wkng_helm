import { test } from "node:test";
import assert from "node:assert/strict";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { defaultSkills } from "../execution-skills.ts";
import { trackerConfig, type TrackerConfig } from "../rpc.ts";
import { skillsService } from "../skills-service.ts";

const CHECK = "interfaces:better-interface";
const IMPLEMENT = defaultSkills.ticketSkill;
const REVIEW = defaultSkills.reviewSkill;
const standard = [IMPLEMENT, REVIEW, CHECK, "tdd", "polish", "audit"];

/** `installed`: the skills of each project. A name that starts with "!" can only be started by a person. */
function fixture(installed: Record<string, string[]>, trackers: Record<string, Partial<TrackerConfig> | null> = {}) {
  const kv = new Map<string, unknown>();
  for (const project of Object.keys(installed)) if (trackers[project] !== null)
    kv.set(`tracker:${project}`, trackerConfig.parse({ kind: "ting", code: null, pullRequests: "spec", ...trackers[project] }));
  const offline = new Set<string>();
  let now = new Date("2030-01-01T10:00:00Z");
  const bb = {
    storage: { kv: { get: async (key: string) => structuredClone(kv.get(key)), set: async (key: string, value: unknown) => { kv.set(key, structuredClone(value)); } } },
    rpc: { experimental_invalidate() {} }, log: { warn() {} },
    sdk: {
      projects: { list: async () => Object.keys(installed).map(id => ({ id, name: id.replace("proj_", "") })), get: async () => ({}) },
      skills: {
        list: async ({ projectId }: { projectId: string }) => {
          if (offline.has(projectId)) throw Error("Machine is offline");
          return { skills: installed[projectId]!.map(name => ({ id: name, name: name.replace("!", ""), description: `About ${name.replace("!", "")}`, scope: "plugin", providers: ["claude-code"] })) };
        },
        getContent: async ({ skillId }: { skillId: string }) => ({ content: `---\nname: x\n${skillId.startsWith("!") ? "disable-model-invocation: true\n" : ""}---\n` }),
      },
    },
  };
  const { handlers, workerSkills, planningCommands } = skillsService(bb as unknown as BbPluginApi, {
    defaults: async () => defaultSkills,
    trackerKey: project => `tracker:${project}`,
    savedTracker: async project => { const raw = kv.get(`tracker:${project}`); return raw ? trackerConfig.parse(raw) : null; },
    now: () => now,
  });
  const row = async (project: string, name: string) => (await handlers.skills({ project })).skills.find(s => s.name === name);
  const used = async (project: string) => (await handlers.skills({ project })).skills
    .flatMap(s => [s.implement.on && `build ${s.name}`, s.review.on && `review ${s.name}`]).filter(Boolean).sort();
  const saved = (project: string) => kv.get(`tracker:${project}`) as TrackerConfig | undefined;
  return { handlers, workerSkills, planningCommands, row, used, saved, offline, later: (days: number) => { now = new Date(now.getTime() + days * 86_400_000); } };
}

const chosen = { skills: { reviewSkill: "audit" }, specialists: { mode: "manual" as const, interfaceCheck: "off" as const,
  skills: [{ name: "tdd", stage: "implement" as const }, { name: "polish", stage: "review" as const }] } };

test("the list shows what a project already uses, and a change keeps the rest", async () => {
  const { handlers, used } = fixture({ proj_a: standard }, { proj_a: chosen });
  assert.deepEqual(await used("proj_a"), [`build ${IMPLEMENT}`, "build tdd", "review audit", "review polish"]);
  await handlers.chooseSkill({ project: "proj_a", name: "tdd", stage: "review", on: true });
  await handlers.chooseSkill({ project: "proj_a", name: "polish", stage: "review", on: false });
  await handlers.chooseSkill({ project: "proj_a", name: CHECK, stage: "review", on: true });
  assert.deepEqual(await used("proj_a"), [`build ${IMPLEMENT}`, "build tdd", "review audit", `review ${CHECK}`, "review tdd"].sort());
});

test("a project that chose nothing uses the default skills and the interface check", async () => {
  const { used } = fixture({ proj_a: standard });
  assert.deepEqual(await used("proj_a"), [`build ${IMPLEMENT}`, `review ${REVIEW}`, `review ${CHECK}`].sort());
});

test("switches that are flipped at the same time are all saved", async () => {
  const { handlers, used } = fixture({ proj_a: standard }, { proj_a: { specialists: { mode: "suggest", skills: [], interfaceCheck: "off" } } });
  await Promise.all(["tdd", "polish", "audit"].map(name => handlers.chooseSkill({ project: "proj_a", name, stage: "implement", on: true })));
  assert.deepEqual(await used("proj_a"), ["build audit", `build ${IMPLEMENT}`, "build polish", "build tdd", `review ${REVIEW}`]);
});

test("saving the settings form without skills keeps the choices from the list", async () => {
  const { handlers, used } = fixture({ proj_a: standard }, { proj_a: chosen });
  const before = await used("proj_a");
  await handlers.setTracker({ project: "proj_a", tracker: trackerConfig.parse({ kind: "github", repository: "example/repo", githubUser: "someone" }) });
  assert.deepEqual(await used("proj_a"), before);
});

test("a new project collects evidence with every ticket, and an existing one keeps its setting", async () => {
  const github = () => trackerConfig.parse({ kind: "github", repository: "example/repo", githubUser: "someone" });
  const { handlers, saved } = fixture({ proj_new: standard, proj_old: standard, proj_manual: standard, proj_off: standard },
    { proj_new: null, proj_off: null, proj_old: {}, proj_manual: { evidence: "manual" } });
  for (const project of ["proj_new", "proj_old", "proj_manual"]) await handlers.setTracker({ project, tracker: github() });
  await handlers.setTracker({ project: "proj_off", tracker: { ...github(), evidence: "off" } });
  assert.deepEqual(["proj_new", "proj_old", "proj_manual", "proj_off"].map(p => saved(p)?.evidence), ["automatic", "off", "manual", "off"]);
});

test("the skill that leads a stage cannot be switched off from the list", async () => {
  const { handlers, row, used } = fixture({ proj_a: standard });
  assert.ok((await row("proj_a", REVIEW))?.review.locked);
  await assert.rejects(handlers.chooseSkill({ project: "proj_a", name: REVIEW, stage: "review", on: false }), /Settings/);
  assert.ok((await used("proj_a")).includes(`review ${REVIEW}`));
  // Ting loads the shared coding rules by itself, where they are installed.
  const shared = fixture({ proj_a: [...standard, "coding-standards"], proj_b: standard });
  await assert.rejects(shared.handlers.chooseSkill({ project: "proj_a", name: "coding-standards", stage: "implement", on: false }), /loads this skill/);
  assert.equal(await shared.row("proj_b", "coding-standards"), undefined);
});

test("the interface check only works in review", async () => {
  const { handlers } = fixture({ proj_a: standard });
  await assert.rejects(handlers.chooseSkill({ project: "proj_a", name: CHECK, stage: "implement", on: true }), /only.*review/i);
});

test("a skill that only a person may start says so and cannot be chosen", async () => {
  const { handlers, row } = fixture({ proj_a: [...standard, "!deploy"] });
  const deploy = await row("proj_a", "deploy");
  assert.match(deploy?.note ?? "", /only you can start/i);
  assert.ok(deploy?.implement.locked && deploy.review.locked);
  await assert.rejects(handlers.chooseSkill({ project: "proj_a", name: "deploy", stage: "implement", on: true }), /only you can start/i);
});

test("a newly installed skill shows up as new and off, until a week has passed", async () => {
  const skills = [...standard];
  const { row, later } = fixture({ proj_a: skills });
  assert.equal((await row("proj_a", "tdd"))?.note, null);
  skills.push("how");
  const how = await row("proj_a", "how");
  assert.deepEqual([how?.note, how?.implement.on, how?.review.on], ["New", false, false]);
  later(8);
  assert.equal((await row("proj_a", "how"))?.note, null);
});

test("a chosen skill that was uninstalled shows as missing and can only be switched off", async () => {
  const { handlers, row } = fixture({ proj_a: [IMPLEMENT, "audit", CHECK, "tdd"] }, { proj_a: chosen });
  const polish = await row("proj_a", "polish");
  assert.deepEqual([polish?.missing, polish?.review.on], [true, true]);
  await assert.rejects(handlers.chooseSkill({ project: "proj_a", name: "polish", stage: "implement", on: true }), /not installed/);
  await handlers.chooseSkill({ project: "proj_a", name: "polish", stage: "review", on: false });
  assert.equal(await row("proj_a", "polish"), undefined);
});

test("a missing skill that leads a stage is shown", async () => {
  const { row } = fixture({ proj_a: [IMPLEMENT] });
  assert.equal((await row("proj_a", REVIEW))?.missing, true);
});

test("the interface check can be seen and changed while its skill is not installed", async () => {
  const { handlers, row } = fixture({ proj_a: [IMPLEMENT, REVIEW], proj_off: [IMPLEMENT, REVIEW] }, { proj_off: chosen });
  assert.equal((await row("proj_off", CHECK))?.review.on, false);
  const check = async () => { const s = await row("proj_a", CHECK); return [s?.missing, s?.review.on, s?.review.locked]; };
  // Nobody asked for the default, so it is not a chosen skill that went missing.
  assert.deepEqual(await check(), [false, true, null]);
  await handlers.chooseSkill({ project: "proj_a", name: CHECK, stage: "review", on: false });
  assert.deepEqual(await check(), [false, false, null]);
  await handlers.chooseSkill({ project: "proj_a", name: CHECK, stage: "review", on: true });
  assert.deepEqual(await check(), [true, true, null]);
});

test("a project can use 20 extra skills, and one in both stages counts once", async () => {
  const extra = Array.from({ length: 21 }, (_, i) => `skill-${i}`);
  const { handlers, row } = fixture({ proj_a: [...standard, ...extra] });
  const turnOn = (name: string, stage: "implement" | "review" = "implement") => handlers.chooseSkill({ project: "proj_a", name, stage, on: true });
  for (const name of extra.slice(0, 20)) await turnOn(name);
  await turnOn("skill-0", "review");
  await assert.rejects(turnOn("skill-20"), /at most 20 extra skills/);
  assert.equal((await row("proj_a", "skill-20"))?.implement.on, false);
});

test("adding a skill by link is only offered when manage-skills is installed", async () => {
  const { handlers } = fixture({ proj_a: standard, proj_b: [...standard, "manage-skills"] });
  assert.equal((await handlers.skills({ project: "proj_a" })).canAdd, false);
  assert.equal((await handlers.skills({ project: "proj_b" })).canAdd, true);
});

test("Use in all projects shows whose choices it replaces and changes nothing until it is confirmed", async () => {
  const { handlers, used } = fixture({ proj_a: standard, proj_own: standard, proj_plain: standard, proj_same: standard, proj_new: standard }, {
    proj_a: chosen, proj_same: chosen, proj_new: null,
    proj_own: { skills: { ticketSkill: "tdd" }, specialists: { mode: "automatic", skills: [{ name: "audit", stage: "review" }] } },
  });
  const before = [await used("proj_own"), await used("proj_plain")];
  const plan = await handlers.skillsForAll({ project: "proj_a" });
  assert.deepEqual(plan.projects, [
    { id: "proj_own", name: "own", own: ["audit", "tdd"], leftOut: [] },
    { id: "proj_plain", name: "plain", own: [], leftOut: [] },
  ]);
  assert.deepEqual([plan.notSetUp, plan.unread], [["new"], []]);
  assert.deepEqual([await used("proj_own"), await used("proj_plain")], before);

  await handlers.useSkillsInAll({ project: "proj_a", digest: plan.digest });
  assert.deepEqual(await used("proj_own"), await used("proj_a"));
  assert.deepEqual(await used("proj_plain"), await used("proj_a"));
  assert.deepEqual((await handlers.skillsForAll({ project: "proj_a" })).projects, []);
});

test("confirming is refused when a project's choices changed after they were shown", async () => {
  const { handlers, used } = fixture({ proj_a: standard, proj_b: standard }, { proj_a: chosen });
  const { digest } = await handlers.skillsForAll({ project: "proj_a" });
  await handlers.chooseSkill({ project: "proj_b", name: "tdd", stage: "review", on: true });
  const before = await used("proj_b");
  await assert.rejects(handlers.useSkillsInAll({ project: "proj_a", digest }), /changed/);
  assert.deepEqual(await used("proj_b"), before);
});

test("a project without a chosen skill leaves it out and keeps the skill that leads its reviews", async () => {
  const { handlers, used } = fixture({ proj_a: standard, proj_b: [IMPLEMENT, REVIEW, CHECK, "tdd", "!polish"] }, { proj_a: chosen });
  const plan = await handlers.skillsForAll({ project: "proj_a" });
  assert.deepEqual(plan.projects[0]?.leftOut, ["audit", "polish"]);
  await handlers.useSkillsInAll({ project: "proj_a", digest: plan.digest });
  assert.deepEqual(await used("proj_b"), [`build ${IMPLEMENT}`, "build tdd", `review ${REVIEW}`]);
});

test("a project whose skills cannot be read is named and left as it is", async () => {
  const { handlers, used, offline } = fixture({ proj_a: standard, proj_b: standard, proj_c: standard }, { proj_a: chosen });
  const before = await used("proj_b");
  offline.add("proj_b");
  const plan = await handlers.skillsForAll({ project: "proj_a" });
  assert.deepEqual([plan.unread, plan.projects.map(p => p.name)], [["b"], ["c"]]);
  await handlers.useSkillsInAll({ project: "proj_a", digest: plan.digest });
  offline.clear();
  assert.deepEqual(await used("proj_b"), before);
});

test("settings and tickets that name a skill with its plugin work where it is installed without one", async () => {
  const claude = { id: "claude-code", name: "Claude Code" };
  const old = { specialists: { mode: "manual" as const, skills: [{ name: "team:polish", stage: "review" as const }] } };
  const { handlers, workerSkills, planningCommands, used, saved } = fixture(
    { proj_a: ["tdd", "code-review", "better-interface", "polish", "to-spec"], proj_b: [...standard, "code-review", "mattpocock-skills:to-spec", "to-spec"] }, { proj_a: old });
  assert.deepEqual(await used("proj_a"), ["build tdd", "review better-interface", "review code-review", "review polish"]);
  const review = async () => workerSkills("proj_a", "review", claude, ["team:polish", CHECK]);
  const expected = { skill: "code-review", specialists: ["polish"], interfaceSkill: "better-interface", standardsSkill: undefined };
  assert.deepEqual(await review(), expected);
  // A change in the list saves the name it shows. The ticket still has the old one.
  await handlers.chooseSkill({ project: "proj_a", name: "polish", stage: "implement", on: true });
  assert.deepEqual(saved("proj_a")?.specialists?.skills.map(s => s.name), ["polish", "polish"]);
  assert.deepEqual(await review(), expected);
  await handlers.chooseSkill({ project: "proj_a", name: "better-interface", stage: "review", on: false });
  assert.equal(saved("proj_a")?.specialists?.interfaceCheck, "off");
  assert.deepEqual(await planningCommands("proj_a", claude, ["to-spec"]), ["/to-spec"]);
  // An unrelated skill can have the short name, so the plugin's goes first.
  assert.equal((await workerSkills("proj_b", "review", claude, [])).skill, REVIEW);
  assert.deepEqual(await planningCommands("proj_b", claude, ["to-spec"]), ["/mattpocock-skills:to-spec"]);
});

test("a skill that was chosen with and without its plugin is saved once when the plugin is gone", async () => {
  const both = { specialists: { mode: "manual" as const, skills: ["team:polish", "polish"].map(name => ({ name, stage: "review" as const })) } };
  const { handlers, workerSkills, used, saved } = fixture({ proj_a: standard, proj_b: [...standard, "team:polish"], proj_c: standard }, { proj_a: both, proj_b: both });
  const names = (project: string) => saved(project)?.specialists?.skills.map(s => `${s.stage} ${s.name}`).sort();
  assert.deepEqual((await workerSkills("proj_a", "review", { id: "claude-code", name: "Claude Code" }, ["team:polish", "polish"])).specialists, ["polish"]);
  await handlers.chooseSkill({ project: "proj_a", name: "audit", stage: "implement", on: true });
  assert.deepEqual(names("proj_a"), ["implement audit", "review polish"]);
  assert.ok((await used("proj_a")).includes("review polish"));
  const { digest } = await handlers.skillsForAll({ project: "proj_b" });
  await handlers.useSkillsInAll({ project: "proj_b", digest });
  assert.deepEqual(names("proj_c"), ["review polish"]);
  assert.ok((await used("proj_c")).includes("review polish"));
});
