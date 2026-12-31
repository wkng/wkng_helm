import assert from "node:assert/strict";
import { test } from "node:test";
import { createRunQueue, type Job } from "../run-queue.ts";
import { applyEvent, queuedRecord, type RunRecord } from "../run-record.ts";

const job = (ticket: string): Job => ({
  project: "proj_test", repository: "o/r", githubToken: "fixture", tracker: { kind: "github" },
  spec: null, ticket, notes: null, pullRequests: "ticket", specPr: null,
});

test("a failed save releases the ticket and a later submission cannot start it", async () => {
  const started: string[] = [];
  let fail = true;
  const queue = createRunQueue({
    async save() { if (fail) throw Error("disk full"); },
    async execute(job) { started.push(job.ticket); },
    slotsChanged() {},
    onError: assert.fail,
  });
  await assert.rejects(queue.enqueue(job("1")), /disk full/);
  assert.equal(queue.isBusy("proj_test", job("1")), false);
  fail = false;
  await queue.enqueue(job("2"));
  assert.deepEqual(started, ["2"]);
  await queue.enqueue(job("1"));
  assert.deepEqual(started, ["2", "1"]);
});

test("later submissions wait for the first ticket to persist, in order", async () => {
  const started: string[] = [];
  let release!: () => void;
  const queue = createRunQueue({
    async save(r) { if (r.ticket === "1") await new Promise<void>((resolve) => { release = resolve; }); },
    async execute(job) { started.push(job.ticket); },
    slotsChanged() {},
    onError: assert.fail,
  });
  const first = queue.enqueue(job("1"));
  await queue.enqueue(job("2"));
  assert.deepEqual(started, []);
  await assert.rejects(queue.enqueue(job("1")), /already queued/);
  release();
  await first;
  assert.deepEqual(started, ["1", "2"]);
});

test("disposal aborts and drains active runs without promoting queued work", async () => {
  const stopped: string[] = [];
  const queue = createRunQueue({
    async save() {},
    async execute(job, signal) {
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      stopped.push(job.ticket);
    },
    slotsChanged() {},
    onError: assert.fail,
  });
  for (const id of ["1", "2", "3", "4"]) await queue.enqueue(job(id));
  assert.equal(queue.active.size, 3);
  await queue.dispose();
  assert.deepEqual(stopped, ["1", "2", "3"]);
  assert.equal(queue.active.size, 0);
  await assert.rejects(queue.enqueue(job("5")), /disposed/);
});

test("stopping during a save records stopped after queued and never starts the job", async () => {
  const events: string[] = [];
  let release!: () => void;
  const queue = createRunQueue({
    async save(r) {
      if (r.phase === "queued") await new Promise<void>((resolve) => { release = resolve; });
      events.push(r.outcome?.kind ?? r.phase);
    },
    async execute() { events.push("started"); },
    slotsChanged() {},
    onError: assert.fail,
  });
  const queued = queue.enqueue(job("1"));
  const stopped = queue.stopJob("proj_test", job("1"));
  release();
  await Promise.all([queued, stopped]);
  assert.deepEqual(events, ["queued", "stopped"]);
});

test("stop all aborts active jobs even if saving a queued stop fails", async () => {
  const stopped: string[] = [];
  const queue = createRunQueue({
    async save(r) { if (r.outcome) throw Error("disk full"); },
    async execute(job, signal) {
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      stopped.push(job.ticket);
    },
    slotsChanged() {},
    onError: assert.fail,
  });
  for (const id of ["1", "2", "3", "4", "5"]) await queue.enqueue(job(id));
  await assert.rejects(queue.stopAll(), /disk full/);
  assert.deepEqual(stopped, ["1", "2", "3"]);
  assert.deepEqual(queue.queued(), []);
});

test("retry keeps its human gate until saved and cannot start if releasing the gate fails", async () => {
  const events: string[] = [];
  const queue = createRunQueue({
    async save(r) { events.push(r.outcome?.kind ?? r.phase); },
    async execute() { events.push("started"); },
    slotsChanged() {},
    onError: assert.fail,
  });
  await assert.rejects(queue.enqueue(job("1"), async () => {
    events.push("release");
    throw Error("GitHub offline");
  }), /GitHub offline/);
  assert.deepEqual(events, ["queued", "release", "fail"]);
  assert.equal(queue.isBusy("proj_test", job("1")), false);
});

test("one PR per spec serializes the same branch while unrelated tickets proceed", async () => {
  const started: string[] = [];
  let release!: () => void;
  const queue = createRunQueue({
    async save() {},
    async execute(job) {
      started.push(job.ticket);
      if (job.ticket === "1") await new Promise<void>((resolve) => { release = resolve; });
    },
    slotsChanged() {},
    onError: assert.fail,
  });
  const shared = { pullRequests: "spec" as const, specPr: { branch: "ting/spec-7", base: "main", title: "Test" } };
  await queue.enqueue({ ...job("1"), ...shared });
  await queue.enqueue({ ...job("2"), ...shared });
  await queue.enqueue(job("3"));
  assert.deepEqual(started, ["1", "3"]);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(started, ["1", "3", "2"]);
  await queue.dispose();
});

test("markdown reserves a spec even during admission and refuses a second ticket until completion", async () => {
  const started: string[] = [];
  const queue = createRunQueue({
    async save() {},
    async execute(job, signal) {
      started.push(job.spec!);
      await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve()));
    },
    slotsChanged() {},
    onError: assert.fail,
  });
  const md = (spec: string, ticket: string): Job => ({
    ...job(ticket), spec, tracker: { kind: "markdown", directory: "plans", baseBranch: spec },
    pullRequests: "spec", specPr: { branch: spec, base: "main", title: spec },
  });
  const first = queue.enqueue(md("billing", "01"));
  await assert.rejects(queue.enqueue(md("billing", "02")), /billing.*already/);
  await first;
  await assert.rejects(queue.enqueue(md("billing", "03")), /billing.*already/);
  await queue.enqueue(md("search", "01"));
  assert.deepEqual(started, ["billing", "search"]);
  await queue.dispose();
});

test("stopping a queued managed ticket reports it once without starting a worker", async () => {
  const messages: string[] = [];
  const queue = createRunQueue({
    async save() {},
    async execute() { assert.fail("unexpected start"); },
    async notifyStopped(threadId, ticket) { messages.push(`${threadId}: ${ticket}`); },
    slotsChanged() {},
    onError: assert.fail,
  });
  const queued = queue.enqueue({
    ...job("01"), spec: "billing", tracker: { kind: "markdown", directory: "plans", baseBranch: "bb/billing" },
    specPr: { branch: "bb/billing", base: "main", title: "Billing", managed: { number: 42, expected: "abc", threadId: "thr_spec" } },
  });
  const stop = () => queue.stopJob("proj_test", { spec: "billing", ticket: "01" });
  await Promise.all([queued, stop(), stop()]);
  assert.deepEqual(messages, ["thr_spec: 01"]);
});

test("spec stop cancels only its own active or pending run and stays silent", async () => {
  const running: AbortSignal[] = [];
  const queue = createRunQueue({
    async save() {},
    async execute(_, signal) {
      running.push(signal);
      await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve()));
    },
    async notifyStopped() { assert.fail("would wake stopped spec"); },
    slotsChanged() {},
    onError: assert.fail,
  });
  const ticket = (spec: string): Job => ({
    ...job("01"), spec, tracker: { kind: "markdown", directory: "plans", baseBranch: spec },
    specPr: { branch: spec, base: "main", title: spec, managed: { number: 42, expected: "abc", threadId: spec } },
  });
  await queue.enqueue(ticket("one"));
  const admission = queue.enqueue(ticket("two"));
  await Promise.all([admission, queue.stopSpec("two")]);
  assert.equal(running.length, 1);
  assert.equal(running[0]?.aborted, false);
  await queue.stopSpec("one");
  assert.equal(running[0]?.reason, "spec-stopped");
  await queue.dispose();
});

test("two bb projects sharing a repository cannot race to extend the same stack", async () => {
  const queue = createRunQueue({
    async save() {},
    async execute(_, signal) { await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve())); },
    slotsChanged() {}, onError: assert.fail,
  });
  const stacked = (project: string): Job => ({
    ...job(project), spec: "S-1", project,
    specPr: { branch: project, base: "main", title: project, stack: {} as NonNullable<Job["specPr"]>["stack"] },
  });
  const first = queue.enqueue(stacked("proj_a"));
  await assert.rejects(queue.enqueue(stacked("proj_b")), /previous stack ticket/);
  await first;
  await queue.dispose();
});

test("shared tickets on the same PR start concurrently up to the global cap", async () => {
  const started: string[] = [];
  const queue = createRunQueue({
    async save() {},
    async execute(job, signal) {
      started.push(job.ticket);
      await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve()));
    },
    slotsChanged() {}, onError: assert.fail,
  });
  const specPr = { branch: "ting/spec-a", base: "main", title: "Test" };
  const shared = (id: number): Job => ({
    ...job("T-" + id), spec: "S-3", specPr, resolveTarget: () => specPr, pullRequests: "spec",
    tracker: { kind: "ting", id, specThread: null, effort: null, item: { kind: "ting", spec: "S-3", ticket: "T-" + id,
      title: "Test", text: "", specText: "" } },
  });
  await Promise.all([6,7,8,9].map(n => queue.enqueue(shared(n))));
  assert.deepEqual(started, ["T-6","T-7","T-8"]);
  assert.deepEqual(queue.queued().map(j => j.ticket), ["T-9"]);
  await assert.rejects(queue.enqueue(shared(7)), /already queued/);
  await queue.dispose();
});

test("a run that finishes an earlier publication or continues after a restart keeps its reviews, implementer and base", async () => {
  const saved: RunRecord[] = [];
  const queue = createRunQueue({ async save(r) { saved.push(r); }, async execute() {}, slotsChanged() {}, onError: assert.fail });
  const now = "2026-12-22T00:00:00Z";
  let earlier = queuedRecord("proj_test", { ticket: "1", spec: null }, null, now);
  for (const e of [{ type: "implementer", threadId: "impl" }, { type: "base", commit: "base" }, { type: "worktree", branch: "bb/x" }, { type: "effort", effort: "max" },
    { type: "review-started", round: 1, threadId: "rev", files: 2 }] as const) earlier = applyEvent(earlier, e, now);
  await queue.enqueue({ ...job("1"), resume: earlier });
  await queue.enqueue({ ...job("2"), carryOn: { ...earlier, after: "restart" } });
  assert.equal(saved.length, 2);
  for (const { implementer, baseCommit, branch, rounds, effort, outcome } of saved)
    assert.deepEqual({ implementer, baseCommit, branch, rounds, effort, outcome },
      { implementer: earlier.implementer, effort: "max", baseCommit: "base", branch: "bb/x", rounds: earlier.rounds, outcome: null });
});

test("stopping an answered ticket that waits in line stops its builder before the run is saved as stopped", async () => {
  const events: string[] = [];
  let release!: () => void;
  const working = new Promise<void>(resolve => { release = resolve; });
  const queue = createRunQueue({
    async save(r) { if (r.outcome) events.push(`${r.ticket} ${r.outcome.kind}`); },
    async execute(job) { if (job.ticket === "4") assert.fail("unexpected start"); await working; },
    async stopWorker(threadId) { events.push(`stop ${threadId}`); },
    slotsChanged() {},
    onError: assert.fail,
  });
  for (const id of ["1", "2", "3"]) await queue.enqueue(job(id));
  const asked = { ...queuedRecord("proj_test", job("4"), null, "2026-12-30T10:00:00Z"), implementer: { threadId: "thr_4", startedAt: "2026-12-30T10:00:00Z" } } as RunRecord;
  await queue.enqueue({ ...job("4"), carryOn: { ...asked, after: "answer" } });
  await queue.stopJob("proj_test", job("4"));
  assert.deepEqual(events, ["stop thr_4", "4 stopped"]);
  release();
});

test("a job that waits for something of its own leaves its slot to the jobs behind it", async () => {
  const started: string[] = [];
  let full = true;
  const queue = createRunQueue({ async save() {}, async execute(job) { started.push(job.ticket); await new Promise(() => {}); }, slotsChanged() {}, onError: assert.fail });
  await queue.enqueue({ ...job("1"), waits: () => full });
  assert.deepEqual([queue.hasRoom(), queue.inLine("proj_test", job("1"))], [true, true]);
  await queue.enqueue(job("2"));
  assert.deepEqual(started, ["2"]);
  full = false;
  assert.equal(queue.hasRoom(), false);
  await queue.startWaiting();
  assert.deepEqual(started, ["2", "1"]);
});
