import assert from "node:assert/strict";
import { test } from "node:test";
import { afterIdle, draftForSpec, grillingLog, makeTickets, openDrafts, startDraft, writeSpec, type Draft } from "./drafts.ts";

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

test("the steps keep the skills' own check-ins", () => {
  assert.match(writeSpec(fresh()).prompt, /check/i);
  assert.match(makeTickets({ ...fresh(), stage: "spec", spec: 21 }).prompt, /check/i);
});

test("the Drafts tab lists the project's ideas that haven't reached tickets, newest first", () => {
  const d = (threadId: string, project: string, stage: Draft["stage"], createdAt: string): Draft => ({ ...fresh(), threadId, project, stage, createdAt });
  const all = [
    d("thr_old", "proj_a", "grilling", "2026-12-01T00:00:00.000Z"),
    d("thr_done", "proj_a", "tickets", "2026-12-02T00:00:00.000Z"),
    d("thr_other", "proj_b", "grilling", "2026-12-03T00:00:00.000Z"),
    d("thr_new", "proj_a", "writing-spec", "2026-12-04T00:00:00.000Z"),
  ];
  assert.deepEqual(openDrafts(all, "proj_a").map((x) => x.threadId), ["thr_new", "thr_old"]);
});

test("the grilling log pairs each question with the answer after it, up to the /to-spec step", () => {
  const said = (role: "user" | "assistant", text: string) => ({ role, text });
  const log = grillingLog([
    said("user", "/grill-me Nightly runs skip weekends"),
    said("assistant", "Which timezone?"),
    said("user", "Stockholm"),
    said("assistant", "Noted."),
    said("assistant", "Skip holidays too?"),
    said("user", "No"),
    said("user", "/to-spec\n\nFollow the skill's steps"),
    said("assistant", "Published.\nSPEC: #21"),
  ]);
  assert.deepEqual(log, [
    { question: "Which timezone?", answer: "Stockholm" },
    { question: "Noted.\n\nSkip holidays too?", answer: "No" },
  ]);
});

test("a question still waiting for its answer has none", () => {
  assert.deepEqual(grillingLog([{ role: "user", text: "/grill-me x" }, { role: "assistant", text: "Why?" }]), [{ question: "Why?", answer: null }]);
});

test("a spec's grilling log is the draft whose thread published it in that project", () => {
  const d = (threadId: string, project: string, spec: number | null) => ({ ...startDraft({ threadId, project, idea: "x" }, at), spec });
  const all = [d("t1", "proj_a", 13), d("t2", "proj_b", 14), d("t3", "proj_a", 14), d("t4", "proj_a", null)];
  assert.equal(draftForSpec(all, "proj_a", "14")?.threadId, "t3");
  assert.equal(draftForSpec(all, "proj_a", "15"), null);
  assert.equal(draftForSpec(all, "proj_a", "auth-flow"), null, "local specs aren't published by a draft");
});
