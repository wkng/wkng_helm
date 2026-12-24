import assert from "node:assert/strict";
import { test } from "node:test";
import { shellGuidance, planningStep, planningGrill, skillThread, workerParent } from "../skill-thread.ts";

const source = { hostId: "host_a", path: "/Users/me/code/app" };

test("a skill thread runs the skill's command on the argument, in the project checkout", () => {
  assert.deepEqual(skillThread({ project: "proj_a", source, skill: "grill-me", argument: "Skip weekends", title: "Idea: Skip weekends" }), {
    projectId: "proj_a",
    providerId: "claude-code",
    permissionMode: "auto",
    title: "Idea: Skip weekends",
    prompt: "/mattpocock-skills:grill-me Skip weekends\n\n" + shellGuidance,
    environment: { type: "host", hostId: "host_a", workspace: { type: "unmanaged", path: "/Users/me/code/app" } },
  });
});

test("plugin skills are invoked by their namespaced command", () => {
  assert.equal(skillThread({ project: "proj_a", source, skill: "grill-with-docs", argument: "Skip weekends", title: "t" }).prompt, "/mattpocock-skills:grill-with-docs Skip weekends\n\n" + shellGuidance);
});

test("splitting a ticket runs /to-tickets on it", () => {
  assert.equal(skillThread({ project: "proj_a", source, skill: "to-tickets", argument: "split #25", title: "t" }).prompt, "/mattpocock-skills:to-tickets split #25\n\n" + shellGuidance);
});

test("shared planning defaults to the installed docs skill and limits edits to domain docs", () => {
  assert.equal(planningGrill(), planningGrill("grill-with-docs"));
  assert.ok(planningGrill().startsWith("/mattpocock-skills:grill-with-docs "));
  assert.match(planningGrill(), /glossary and ADRs/);
  assert.match(planningGrill(), /Do not edit other files/);
});

test("switching Docs off uses plain grilling without file edits", () => {
  const prompt = planningGrill("grill-me");
  assert.ok(prompt.startsWith("/mattpocock-skills:grill-me "));
  assert.match(prompt, /Do not write files/);
  assert.doesNotMatch(prompt, /grill-with-docs/);
});

test("manually linked non-Claude threads use the project skill name", () => {
  assert.match(planningStep("to-spec", 3, "codex"), /^Use the \/to-spec skill.*S-3/);
});

test("nested workers are visible without waking a parent or sharing its lifecycle", () => {
  assert.deepEqual(workerParent(), {});
  for (const parentThreadId of ["thr_spec", "thr_implementer"]) {
    assert.deepEqual(workerParent(parentThreadId), { parentThreadId, parentNotifications: "off", visibility: "visible" });
  }
});

test("planning offers approved documentation publication before the first implementation", () => {
  assert.match(planningStep("to-spec", 3, "claude-code"), /approval.*--docs-commit FULL_SHA.*Never push directly/);
  assert.match(planningStep("to-tickets", 3, "claude-code"), /publish-docs --revision N --docs-commit FULL_SHA.*add-ticket/);
});

test("planning and ticket breakdown use direct searches instead of temporary scripts", () => {
  for (const prompt of [planningGrill(), planningGrill("grill-me"), planningStep("to-spec", 1, "claude-code"),
    planningStep("to-tickets", 1, "claude-code")]) {
    assert.match(prompt, /Never run generated shell scripts with bash/);
    assert.match(prompt, /rg -n/);
  }
});
