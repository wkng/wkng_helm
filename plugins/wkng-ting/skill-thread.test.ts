import assert from "node:assert/strict";
import { test } from "node:test";
import { skillThread } from "./skill-thread.ts";

const source = { hostId: "host_a", path: "/Users/me/code/app" };

test("a skill thread runs the skill's command on the argument, in the project checkout", () => {
  assert.deepEqual(skillThread({ project: "proj_a", source, skill: "grill-me", argument: "Skip weekends", title: "Idea: Skip weekends" }), {
    projectId: "proj_a",
    providerId: "claude-code",
    permissionMode: "auto",
    title: "Idea: Skip weekends",
    prompt: "/grill-me Skip weekends",
    environment: { type: "host", hostId: "host_a", workspace: { type: "unmanaged", path: "/Users/me/code/app" } },
  });
});

test("plugin skills are invoked by their namespaced command", () => {
  assert.equal(skillThread({ project: "proj_a", source, skill: "grill-with-docs", argument: "Skip weekends", title: "t" }).prompt, "/mattpocock-skills:grill-with-docs Skip weekends");
});

test("triaging a ticket runs /triage on it", () => {
  assert.equal(skillThread({ project: "proj_a", source, skill: "triage", argument: "the ticket", title: "t" }).prompt, "/triage the ticket");
});

test("splitting a ticket runs /to-tickets on it", () => {
  assert.equal(skillThread({ project: "proj_a", source, skill: "to-tickets", argument: "split #25", title: "t" }).prompt, "/to-tickets split #25");
});
