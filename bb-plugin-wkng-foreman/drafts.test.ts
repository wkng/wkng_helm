import assert from "node:assert/strict";
import { test } from "node:test";
import type { TicketStatus } from "./board.ts";
import { afterDispatch, buildSummary, afterIdle, draft, draftForSpec, grillingLog, makeTickets, openDrafts, startDraft, withTickets, writeSpec, type Draft } from "./drafts.ts";

const at = "2026-12-10T10:00:00.000Z";
const fresh = () => startDraft({ threadId: "thr_a", project: "proj_a", idea: "Nightly runs skip weekends" }, at);

test("a new draft is grilling with no spec", () => {
  assert.deepEqual(fresh(), { threadId: "thr_a", project: "proj_a", idea: "Nightly runs skip weekends", createdAt: at, stage: "grilling", running: false, spec: null, tickets: [] });
});

const repo = "wkng/wkng_helm";

test("the spec step finishes on the SPEC line, and waits through replies without it", () => {
  const writing = writeSpec(fresh()).draft;
  assert.deepEqual(writing, { ...fresh(), stage: "spec", running: true });
  assert.equal(afterIdle(writing, "Which label should it get?", repo), writing);
  assert.deepEqual(afterIdle(writing, "Published the spec.\nSPEC: #21", repo), { ...writing, stage: "tickets", running: false, spec: 21 });
});

test("a typed /to-spec finishes on a link to the issue it published in the tracker's repo", () => {
  const writing: Draft = { ...fresh(), stage: "spec", running: true };
  const published = "Spec written: https://github.com/wkng/wkng_helm/issues/41 with 4 user stories.";
  assert.deepEqual(afterIdle(writing, published, repo), { ...writing, stage: "tickets", running: false, spec: 41 });
  assert.equal(afterIdle(writing, "See https://github.com/other/repo/issues/41", repo), writing);
  assert.equal(afterIdle(writing, published, null), writing, "a markdown tracker has no issue links");
});

test("the tickets step finishes on the TICKETS line, which moves the draft to Build", () => {
  const spec: Draft = { ...fresh(), stage: "tickets", running: false, spec: 21 };
  const writing = makeTickets(spec).draft;
  assert.deepEqual(writing, { ...spec, running: true });
  assert.equal(afterIdle(writing, "Here is the breakdown. Approve?", repo), writing);
  assert.deepEqual(afterIdle(writing, "Done.\nTICKETS: #22, #23 #24", repo), { ...writing, stage: "build", running: false, tickets: [22, 23, 24] });
});

test("tickets the board shows under the spec also move a running Tickets stage to Build", () => {
  const writing: Draft = { ...fresh(), stage: "tickets", running: true, spec: 21 };
  assert.equal(withTickets(writing, []), writing);
  assert.deepEqual(withTickets(writing, [22, 23]), { ...writing, stage: "build", running: false, tickets: [22, 23] });
  const waiting: Draft = { ...writing, running: false };
  assert.equal(withTickets(waiting, [22]), waiting, "only while /to-tickets runs");
});

test("a step only runs from the stage before it", () => {
  assert.throws(() => makeTickets(fresh()), /write the spec first/);
  assert.throws(() => writeSpec({ ...fresh(), stage: "tickets", spec: 21 }), /already/);
});

test("the prompts name the skill and the line to end with", () => {
  assert.match(writeSpec(fresh()).prompt, /^\/to-spec[\s\S]*SPEC: #<number>/);
  assert.match(makeTickets({ ...fresh(), stage: "tickets", spec: 21 }).prompt, /^\/to-tickets #21[\s\S]*TICKETS: #<number>/);
});

test("the steps keep the skills' own check-ins", () => {
  assert.match(writeSpec(fresh()).prompt, /check/i);
  assert.match(makeTickets({ ...fresh(), stage: "tickets", spec: 21 }).prompt, /check/i);
});

test("the Drafts tab lists the project's ideas that haven't reached tickets, newest first", () => {
  const d = (threadId: string, project: string, stage: Draft["stage"], createdAt: string): Draft => ({ ...fresh(), threadId, project, stage, createdAt });
  const all = [
    d("thr_old", "proj_a", "grilling", "2026-12-01T00:00:00.000Z"),
    d("thr_done", "proj_a", "build", "2026-12-02T00:00:00.000Z"),
    d("thr_other", "proj_b", "grilling", "2026-12-03T00:00:00.000Z"),
    d("thr_new", "proj_a", "spec", "2026-12-04T00:00:00.000Z"),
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

const start = { threadId: "thr_b", project: "proj_a", idea: "Weekend runs" };
const text = (t: string) => ({ type: "text", text: t });

test("/to-spec in an ordinary thread starts a draft with Spec running", () => {
  assert.deepEqual(afterDispatch(null, [text("/to-spec")], start, at), {
    threadId: "thr_b", project: "proj_a", idea: "Weekend runs", createdAt: at, stage: "spec", running: true, spec: null, tickets: [],
  });
});

test("only the message's first text counts, and other messages leave the thread alone", () => {
  assert.equal(afterDispatch(null, [text("please run /to-spec")], start, at), null);
  assert.equal(afterDispatch(null, [text("/to-specs")], start, at), null);
  assert.equal(afterDispatch(null, [{ type: "image" }, text("hello"), text("/to-spec")], start, at), null);
  assert.equal(afterDispatch(null, [{ type: "image" }, text("  /to-spec\n\nmore")], start, at)?.stage, "spec");
  assert.equal(afterDispatch(null, [text("/mattpocock-skills:to-spec")], start, at)?.stage, "spec");
  const grilling = fresh();
  assert.equal(afterDispatch(grilling, [text("Stockholm")], start, at), grilling);
});

test("/to-spec moves a grilling idea to Spec running, and sending it again changes nothing", () => {
  const writing = afterDispatch(fresh(), [text("/to-spec")], start, at)!;
  assert.deepEqual(writing, { ...fresh(), stage: "spec", running: true });
  assert.equal(afterDispatch(writing, [text("/to-spec")], start, at), writing);
});

test("/to-tickets runs the Tickets stage on the draft's spec, or on the spec it names", () => {
  const specDone: Draft = { ...fresh(), stage: "tickets", running: false, spec: 21 };
  assert.deepEqual(afterDispatch(specDone, [text("/to-tickets #21\n\nMake each ticket…")], start, at), { ...specDone, running: true });
  assert.deepEqual(afterDispatch(null, [text("/to-tickets #41")], start, at), {
    threadId: "thr_b", project: "proj_a", idea: "Weekend runs", createdAt: at, stage: "tickets", running: true, spec: 41, tickets: [],
  });
  const writingSpec: Draft = { ...fresh(), stage: "spec", running: true };
  assert.deepEqual(afterDispatch(writingSpec, [text("/to-tickets #7")], start, at), { ...writingSpec, stage: "tickets", running: true, spec: 7 });
});

test("/to-tickets without a spec to work on is not a draft step", () => {
  assert.equal(afterDispatch(null, [text("/to-tickets the ticket \"x\" in GitHub issue #22")], start, at), null);
  const grilling = fresh();
  assert.equal(afterDispatch(grilling, [text("/to-tickets")], start, at), grilling);
  const building: Draft = { ...fresh(), stage: "build", spec: 21, tickets: [22] };
  assert.equal(afterDispatch(building, [text("/to-tickets #21")], start, at), building);
});

test("records saved before the build stage read as the new stages", () => {
  const old = { threadId: "t", project: "p", idea: "x", createdAt: at, spec: 21, tickets: [] };
  assert.deepEqual(draft.parse({ ...old, stage: "spec" }), { ...old, stage: "tickets", running: false });
  assert.deepEqual(draft.parse({ ...old, stage: "writing-tickets" }), { ...old, stage: "tickets", running: true });
  assert.deepEqual(draft.parse({ ...old, stage: "tickets" }), { ...old, stage: "build", running: false });
});

test("the Build stage counts the spec's tickets running and merged, and is done when all are merged", () => {
  const t = (...s: TicketStatus[]) => s.map((status) => ({ status }));
  assert.deepEqual(buildSummary(t("running", "running", "ready", "waiting", "review")), { running: 2, merged: 0, total: 5, done: false });
  assert.deepEqual(buildSummary(t("merged", "running", "closed")), { running: 1, merged: 1, total: 3, done: false });
  assert.deepEqual(buildSummary(t("merged", "done")), { running: 0, merged: 2, total: 2, done: true });
  assert.deepEqual(buildSummary([]), { running: 0, merged: 0, total: 0, done: false });
});
