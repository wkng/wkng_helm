import { test } from "node:test";
import assert from "node:assert/strict";
import { catalog, defaultSkills, resolveSkills, trialPrompt } from "./execution-skills.ts";
import { trackerConfig } from "./rpc.ts";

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

test("missing commands and unsupported providers stop only the affected role", () => {
  for (const reviewSkill of ["missing", "review", "polish"]) {
    assert.throws(() => resolveSkills(defaultSkills, { reviewSkill }, installed, ["reviewSkill"], "claude-code"), /unavailable/);
  }
  assert.equal(resolveSkills(defaultSkills, { reviewSkill: "review" }, installed, ["reviewSkill"], "codex").reviewSkill, "review");
});

test("manual trials keep commands first with an advisory scope and no dispatch", () => {
  for (const provider of ["codex", "claude-code"] as const) {
    const prompt = trialPrompt("/example:polish", provider, "Check hover");
    assert.ok(prompt.startsWith((provider === "codex" ? "$" : "/") + "example:polish <ting>"));
    assert.match(prompt, /Advisory feedback only/);
    assert.ok(prompt.endsWith("</ting>\n\nCheck hover"));
    assert.doesNotMatch(prompt, /dispatch-spec/);
  }
});
