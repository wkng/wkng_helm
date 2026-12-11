import assert from "node:assert/strict";
import { test } from "node:test";
import { applyEvent, applyImplementerEvents, latestLines, queuedRecord, runRecord, type RunEvent } from "./run-record.ts";

test("a failed-then-passed run records both rounds and the PR", () => {
  const events: RunEvent[] = [
    { type: "started" },
    { type: "implementer", threadId: "impl" },
    { type: "worktree", branch: "bb/x" },
    { type: "review-started", round: 1, threadId: "r1", files: 4 },
    { type: "review", round: 1, pass: false, findings: "No test." },
    { type: "fixing" },
    { type: "review-started", round: 2, threadId: "r2", files: 5 },
    { type: "review", round: 2, pass: true, findings: "" },
    { type: "pushing" },
    { type: "done", outcome: { kind: "pass", pr: 7 } },
  ];
  const r = events.reduce((rec, e, i) => applyEvent(rec, e, `t${i}`), queuedRecord("proj_a", 3, null, "q"));
  assert.equal(r.phase, "done");
  assert.equal(r.startedAt, "t0");
  assert.deepEqual(r.implementer, { threadId: "impl", startedAt: "t1" });
  assert.equal(r.branch, "bb/x");
  assert.deepEqual(
    r.rounds.map((x) => [x.round, x.files, x.pass, x.findings, x.startedAt, x.finishedAt]),
    [
      [1, 4, false, "No test.", "t3", "t4"],
      [2, 5, true, "", "t6", "t7"],
    ],
  );
  assert.deepEqual(r.outcome, { kind: "pass", pr: 7 });
  assert.equal(r.fixingSince, null);
});

test("fixing is the phase between a failed round and the next review", () => {
  let r = queuedRecord("proj_a", 3, "Don't poll.", "q");
  r = applyEvent(r, { type: "review-started", round: 1, threadId: "r1", files: 1 }, "a");
  r = applyEvent(r, { type: "fixing" }, "b");
  assert.equal(r.phase, "fixing");
  assert.equal(r.fixingSince, "b");
  assert.equal(r.notes, "Don't poll.");
});

// Implementer thread events, shaped as bb.sdk.threads.events.list returns them.
const msg = (seq: number, itemId: string, delta: string) => ({ seq, type: "item/agentMessage/delta", data: { itemId, delta } });
const cmdStart = (seq: number, id: string, command: string) => ({ seq, type: "item/started", data: { item: { type: "commandExecution", id, command } } });
const out = (seq: number, itemId: string, delta: string) => ({ seq, type: "item/commandExecution/outputDelta", data: { itemId, delta } });
const cmdDone = (seq: number, id: string, command: string, exitCode: number) => ({
  seq,
  type: "item/completed",
  data: { item: { type: "commandExecution", id, command, exitCode, status: exitCode === 0 ? "completed" : "failed" } },
});

const implementing = () => applyEvent(queuedRecord("proj_a", 3, null, "q"), { type: "started" }, "a");

test("the rolling summary keeps the implementer's recent message lines, streamed across deltas", () => {
  let r = applyImplementerEvents(implementing(), [msg(1, "m1", "red: progress bar "), msg(2, "m1", "counts merged tickets\ngreen: ")]);
  r = applyImplementerEvents(r, [msg(3, "m1", "tickets.ts widths")]);
  assert.deepEqual(latestLines(r.latest), ["red: progress bar counts merged tickets", "green: tickets.ts widths"]);
  assert.equal(r.latest?.seq, 3);
  const many = Array.from({ length: 10 }, (_, i) => msg(10 + i, `m${i}`, `step ${i}`));
  assert.deepEqual(latestLines(applyImplementerEvents(r, many).latest), ["step 6", "step 7", "step 8", "step 9"]);
});

test("events already folded in are skipped", () => {
  const r = applyImplementerEvents(implementing(), [msg(1, "m1", "one")]);
  assert.deepEqual(latestLines(applyImplementerEvents(r, [msg(1, "m1", "one")]).latest), ["one"]);
});

test("a running test command counts passed tests so far, split across output deltas", () => {
  let r = applyImplementerEvents(implementing(), [cmdStart(1, "c1", "npm test"), out(2, "c1", "✔ adds (1ms)\n✔ subtr"), out(3, "c1", "acts (2ms)\n✖ divides\nok 4 - multiplies\nnot ok 5 - rounds\n")]);
  assert.deepEqual(r.latest?.command, { itemId: "c1", text: "npm test", test: true, passed: 3, tail: "" });
  r = applyImplementerEvents(r, [out(4, "c1", "✓ last\n")]);
  assert.equal(r.latest?.command?.passed, 4);
  assert.equal(r.tests, null);
});

test("a command that isn't a test run counts nothing", () => {
  const r = applyImplementerEvents(implementing(), [cmdStart(1, "c1", "ls -la"), out(2, "c1", "ok 1 - not a test\n")]);
  assert.deepEqual(r.latest?.command, { itemId: "c1", text: "ls -la", test: false, passed: 0, tail: "" });
});

test("the last test command's exit code is the run's final test result, and its line stays in the summary", () => {
  let r = applyImplementerEvents(implementing(), [cmdStart(1, "c1", "npm test"), out(2, "c1", "✔ a\n✔ b\n"), cmdDone(3, "c1", "npm test", 1)]);
  assert.equal(r.tests, "failed");
  assert.equal(r.latest?.command, null);
  assert.deepEqual(latestLines(r.latest), ["✗ npm test · 2 passed"]);
  r = applyImplementerEvents(r, [cmdStart(4, "c2", "npm run typecheck"), cmdDone(5, "c2", "npm run typecheck", 0)]);
  assert.equal(r.tests, "failed", "a non-test command leaves the result alone");
  r = applyImplementerEvents(r, [cmdStart(6, "c3", "node --test *.test.ts"), out(7, "c3", "✔ a\n✔ b\n✔ c\n"), cmdDone(8, "c3", "node --test *.test.ts", 0)]);
  assert.equal(r.tests, "passed");
  assert.deepEqual(latestLines(r.latest), ["✗ npm test · 2 passed", "✓ node --test *.test.ts · 3 passed"]);
});

test("the worktree's base commit is recorded", () => {
  assert.equal(applyEvent(implementing(), { type: "base", commit: "a3f9c21aa" }, "b").baseCommit, "a3f9c21aa");
});

test("records saved before the summary existed still parse", () => {
  const { latest: _l, tests: _t, baseCommit: _b, ...old } = implementing();
  const r = runRecord.parse(old);
  assert.deepEqual([r.latest, r.tests, r.baseCommit], [null, null, null]);
});
