import assert from "node:assert/strict";
import { test } from "node:test";
import { applyEvent, queuedRecord, type RunEvent } from "./run-record.ts";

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
