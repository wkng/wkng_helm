import { test } from "node:test";
import assert from "node:assert/strict";
import { catalog, defaultSkills, providerCommands, isLoadable, resolveSkills, resolveSpecialists, trialPrompt } from "../execution-skills.ts";
import { trackerConfig } from "../rpc.ts";

const installed = catalog([
  { name: "example:polish", providers: ["codex"], description: null },
  { name: "example:polish", providers: ["claude-code"], description: "Polish" },
  { name: "review", providers: ["codex"], description: null },
  { name: "bad args", providers: ["claude-code"], description: null },
]);

test("catalog combines provider availability and drops invalid commands", () => {
  assert.deepEqual(installed.map(s => s.name), ["example:polish", "review"]);
  assert.deepEqual(installed[0]?.providers, ["codex", "claude-code"]);
  assert.equal(installed[0]?.description, "Polish");
});

test("project overrides preserve inherited roles and never mutate settings", () => {
  const tracker = { kind: "ting", code: null, pullRequests: "spec" };
  assert.deepEqual(trackerConfig.parse(tracker), tracker);
  const skills = trackerConfig.parse({ ...tracker, skills: { ticketSkill: "/example:polish" } }).skills;
  const result = resolveSkills(defaultSkills, skills, installed, ["ticketSkill"], "claude-code");
  assert.deepEqual(result, { ...defaultSkills, ticketSkill: "/example:polish" });
  assert.notEqual(result.ticketSkill, defaultSkills.ticketSkill);
  assert.throws(() => trackerConfig.parse({ ...tracker, skills: { reviewSkill: "review args" } }));
});

test("project settings saved with the retired spec skill still load", () => {
  const { skills } = trackerConfig.parse({ kind: "ting", code: null, pullRequests: "spec", skills: { specSkill: "team:spec", reviewSkill: "review" } });
  assert.deepEqual(skills, { reviewSkill: "review" });
});

test("missing commands and unsupported providers stop only the affected role", () => {
  for (const reviewSkill of ["missing", "review", "polish"]) {
    assert.throws(() => resolveSkills(defaultSkills, { reviewSkill }, installed, ["reviewSkill"], "claude-code"), /unavailable/);
  }
  assert.equal(resolveSkills(defaultSkills, { reviewSkill: "review" }, installed, ["reviewSkill"], "codex").reviewSkill, "review");
});

test("manual trials keep commands first with an advisory scope", () => {
  for (const provider of ["codex", "claude-code"] as const) {
    const prompt = trialPrompt("/example:polish", provider, "Check hover");
    assert.ok(prompt.startsWith((provider === "codex" ? "$" : "/") + "example:polish <ting>"));
    assert.match(prompt, /Advisory feedback only/);
    assert.ok(prompt.endsWith("</ting>\n\nCheck hover"));
  }
});

test("ticket specialists split by stage and must be approved for the project", () => {
  const { specialists } = trackerConfig.parse({ kind: "ting", code: null, pullRequests: "spec", specialists: {
    mode: "suggest", skills: [{ name: "team:polish", stage: "implement" }, { name: "audit", stage: "review" }],
  } });
  assert.deepEqual(resolveSpecialists(specialists, ["audit", "team:polish"]), { implement: ["team:polish"], review: ["audit"] });
  assert.throws(() => resolveSpecialists(specialists, ["other"]), /not an approved specialist/);
  assert.throws(() => resolveSpecialists(undefined, ["audit"]), /not an approved specialist/);
});

test("any ticket can name the interface check, and it never runs as an ordinary specialist", () => {
  const name = "interfaces:better-interface";
  assert.deepEqual(resolveSpecialists(undefined, [name]), { implement: [], review: [] });
  for (const stage of ["implement", "review"] as const)
    assert.deepEqual(resolveSpecialists({ mode: "suggest", skills: [{ name, stage }, { name: "audit", stage: "review" }] }, [name, "audit"]),
      { implement: [], review: ["audit"] });
});

test("project settings saved with the first interface check setting still load", () => {
  for (const interfaceCheck of ["automatic", "off"]) {
    const specialists = { mode: "suggest", skills: [{ name: "interfaces:better-interface", stage: "review" }], interfaceCheck };
    assert.deepEqual(trackerConfig.parse({ kind: "ting", code: null, pullRequests: "spec", specialists }).specialists, specialists);
  }
});

test("skills reserved for a person cannot be specialists", () => {
  assert.equal(isLoadable("---\nname: audit\ndisable-model-invocation: true\n---\nBody"), false);
  assert.equal(isLoadable("---\nname: audit\n---\ndisable-model-invocation: true"), true);
});

test("bb skills are available to each provider under the name it uses", () => {
  const skills = catalog(providerCommands([
    { name: "polish", scope: "bb-project", providers: [], description: "Polish" },
    { name: "team:build", scope: "plugin", providers: ["claude-code"], description: null },
  ]));
  assert.deepEqual(skills.map(s => [s.name, s.providers]), [
    ["bb-global-skills:polish", ["claude-code"]], ["polish", ["codex"]], ["team:build", ["claude-code"]],
  ]);
});
