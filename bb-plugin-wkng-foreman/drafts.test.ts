import assert from "node:assert/strict";
import { test } from "node:test";
import { afterIdle, grillPrompt, startDraft, writeSpec, makeTickets } from "./drafts.ts";

const at = "2026-12-10T10:00:00.000Z";
const fresh = () => startDraft({ threadId: "thr_a", project: "proj_a", idea: "Nightly runs skip weekends" }, at);

test("a new draft is grilling with no spec", () => {
  assert.deepEqual(fresh(), { threadId: "thr_a", project: "proj_a", idea: "Nightly runs skip weekends", createdAt: at, stage: "grilling", spec: null, tickets: [] });
});

test("the spec step finishes on the SPEC line, and waits through replies without it", () => {
  const writing = writeSpec(fresh()).draft;
  assert.equal(writing.stage, "writing-spec");
  assert.equal(afterIdle(writing, "Which label should it get?"), writing);
  assert.deepEqual(afterIdle(writing, "Published the spec.\nSPEC: #21"), { ...writing, stage: "spec", spec: 21 });
});

test("the tickets step finishes on the TICKETS line", () => {
  const spec = { ...fresh(), stage: "spec" as const, spec: 21 };
  const writing = makeTickets(spec).draft;
  assert.equal(writing.stage, "writing-tickets");
  assert.equal(afterIdle(writing, "Here is the breakdown. Approve?"), writing);
  assert.deepEqual(afterIdle(writing, "Done.\nTICKETS: #22, #23 #24"), { ...writing, stage: "tickets", tickets: [22, 23, 24] });
});

test("a step only runs from the stage before it", () => {
  assert.throws(() => makeTickets(fresh()), /write the spec first/);
  assert.throws(() => writeSpec({ ...fresh(), stage: "spec", spec: 21 }), /already/);
});

test("the prompts name the skill and the line to end with", () => {
  assert.match(writeSpec(fresh()).prompt, /^\/to-spec[\s\S]*SPEC: #<number>/);
  assert.match(makeTickets({ ...fresh(), stage: "spec", spec: 21 }).prompt, /^\/to-tickets #21[\s\S]*TICKETS: #<number>/);
});

test("an idea is grilled with the skill picked", () => {
  assert.equal(grillPrompt("grill-me", "Skip weekends"), "/grill-me Skip weekends");
  assert.equal(grillPrompt("grill-with-docs", "Skip weekends"), "/mattpocock-skills:grill-with-docs Skip weekends");
});

test("the steps keep the skills' own check-ins", () => {
  assert.match(writeSpec(fresh()).prompt, /check/i);
  assert.match(makeTickets({ ...fresh(), stage: "spec", spec: 21 }).prompt, /check/i);
});
