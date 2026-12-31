import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { applyEvent, applyImplementerEvents, latestLines, queuedRecord, markResolved, readImplementerEvents, runKey, runRecord, savedRun, type RunEvent } from "../run-record.ts";

const gh3 = { ticket: "3", spec: null };

test("a failed-then-passed run records both rounds and the PR", () => {
  const events: RunEvent[] = [
    { type: "started" },
    { type: "implementer", threadId: "impl" },
    { type: "worktree", branch: "bb/x" },
    { type: "review-started", round: 1, threadId: "r1", files: 4 },
    { type: "review", round: 1, pass: false, findings: "No test.", look: [] },
    { type: "fixing" },
    { type: "review-started", round: 2, threadId: "r2", files: 5 },
    { type: "review", round: 2, pass: true, findings: "", look: [{ path: "a.ts", line: 3, note: "New shape." }] },
    { type: "pushing" },
    { type: "done", outcome: { kind: "pass", pr: 7 } },
  ];
  const r = events.reduce((rec, e, i) => applyEvent(rec, e, `t${i}`), queuedRecord("proj_a", gh3, null, "q"));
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
  assert.deepEqual(r.rounds[1]!.look, [{ path: "a.ts", line: 3, note: "New shape." }]);
  assert.deepEqual(r.outcome, { kind: "pass", pr: 7 });
  assert.equal(r.fixingSince, null);
});

test("fixing is the phase between a failed round and the next review", () => {
  let r = queuedRecord("proj_a", gh3, "Don't poll.", "q");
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

const implementing = () => applyEvent(queuedRecord("proj_a", gh3, null, "q"), { type: "started" }, "a");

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
  assert.deepEqual(r.latest?.commands, [{ itemId: "c1", text: "npm test", test: true, passed: 3, failed: 2, tail: "" }]);
  r = applyImplementerEvents(r, [out(4, "c1", "✓ last\n")]);
  assert.equal(r.latest?.commands[0]?.passed, 4);
  assert.equal(r.tests, null);
});

test("a command that isn't a test run counts nothing", () => {
  const r = applyImplementerEvents(implementing(), [cmdStart(1, "c1", "ls -la"), out(2, "c1", "ok 1 - not a test\n")]);
  assert.deepEqual(r.latest?.commands, [{ itemId: "c1", text: "ls -la", test: false, passed: 0, failed: 0, tail: "" }]);
});

test("the last test command's exit code is the run's final test result, and its line stays in the summary", () => {
  let r = applyImplementerEvents(implementing(), [cmdStart(1, "c1", "npm test"), out(2, "c1", "✔ a\n✔ b\n"), cmdDone(3, "c1", "npm test", 1)]);
  assert.equal(r.tests, "failed");
  assert.deepEqual(r.latest?.commands, []);
  assert.deepEqual(latestLines(r.latest), ["✗ npm test · 2 passed"]);
  r = applyImplementerEvents(r, [cmdStart(4, "c2", "npm run typecheck"), cmdDone(5, "c2", "npm run typecheck", 0)]);
  assert.equal(r.tests, "failed", "a non-test command leaves the result alone");
  const streamedFail = applyImplementerEvents(implementing(), [cmdStart(1, "c1", "npm test | tail"), out(2, "c1", "✔ a\n✖ b\n"), out(3, "c1", "✔ c\n"), cmdDone(4, "c1", "npm test | tail", 0)]);
  assert.equal(streamedFail.tests, "failed", "a streamed failure counts even when the output isn't sent again");
  r = applyImplementerEvents(r, [cmdStart(6, "c3", "node --test *.test.ts"), out(7, "c3", "✔ a\n✔ b\n✔ c\n"), cmdDone(8, "c3", "node --test *.test.ts", 0)]);
  assert.equal(r.tests, "passed");
  assert.deepEqual(latestLines(r.latest), ["✗ npm test · 2 passed", "✓ node --test *.test.ts · 3 passed"]);
});

test("the worktree's base commit is recorded", () => {
  assert.equal(applyEvent(implementing(), { type: "base", commit: "a3f9c21aa" }, "b").baseCommit, "a3f9c21aa");
});

test("a GitHub record saved with its issue number parses as that ticket, with no spec", () => {
  const { ticket: _t, spec: _s, ...rest } = implementing();
  const r = runRecord.parse({ ...rest, issue: 28 });
  assert.deepEqual([r.ticket, r.spec], ["28", null]);
  assert.equal("issue" in r, false);
});

test("a markdown ticket's run is keyed by its spec and ticket; a GitHub one by its issue number alone", () => {
  const md = queuedRecord("proj_a", { ticket: "09", spec: "bulk-export" }, null, "q");
  assert.deepEqual([md.ticket, md.spec], ["09", "bulk-export"]);
  assert.deepEqual(runRecord.parse(md), md);
  assert.equal(runKey(md), "bulk-export/09");
  assert.equal(runKey({ ticket: "28", spec: null }), "28");
});

test("records saved before the summary existed still parse", () => {
  const { latest: _l, tests: _t, baseCommit: _b, ...old } = implementing();
  const r = runRecord.parse(old);
  assert.deepEqual([r.latest, r.tests, r.baseCommit], [null, null, null]);
});

test("a review saved before summaries existed loads with its summary and checklist unknown", () => {
  const round = { round: 1, threadId: "r1", startedAt: "a", files: 2, finishedAt: "b", pass: true, findings: "None.", look: [] };
  const [loaded] = runRecord.parse({ ...implementing(), rounds: [round] }).rounds;
  assert.deepEqual(loaded, { ...round, summary: null, confirmed: null });
});

// The Claude Code provider streams no command output: a command's output arrives once, on item/completed.
const realTestRun: { seq: number; type: string; data: unknown }[] = JSON.parse(readFileSync(new URL("./fixtures/claude-code-test-command.json", import.meta.url), "utf8"));

test("a Claude Code test run (real events, no output deltas) is counted from its output on completion", () => {
  const r = applyImplementerEvents(implementing(), realTestRun);
  assert.equal(r.tests, "passed");
  assert.match(latestLines(r.latest).at(-1)!, /^✓ .*npm test 2>&1 \| tail -30 · 98 passed$/);
});

const ran = (command: string, aggregatedOutput: string, exitCode: number) =>
  applyImplementerEvents(implementing(), [
    cmdStart(1, "c1", command),
    { seq: 2, type: "item/completed", data: { item: { type: "commandExecution", id: "c1", command, status: "completed", aggregatedOutput, exitCode } } },
  ]);

test("a piped test run is judged by its output, not the pipe's exit code", () => {
  const r = ran("npm test 2>&1 | tail -30", "✔ adds\n✖ divides\nℹ tests 2\nℹ pass 1\nℹ fail 1\n", 0);
  assert.equal(r.tests, "failed");
  assert.deepEqual(latestLines(r.latest), ["✗ npm test 2>&1 | tail -30 · 1 passed"]);
});

test("a piped test run whose output shows no result records no result", () => {
  const r = ran("npm test 2>&1 | grep nothing", "", 0);
  assert.equal(r.tests, null);
  assert.deepEqual(latestLines(r.latest), ["? npm test 2>&1 | grep nothing · no result in its output"]);
});

test("an unpiped test run that exits non-zero failed, whatever its output says", () => {
  assert.equal(ran("npm test", "ℹ pass 3\nℹ fail 0\n", 1).tests, "failed");
  assert.equal(ran("npm test", "ℹ pass 3\nℹ fail 0\n", 0).tests, "passed");
});

test("common runners' summary lines give the passed and failed counts", () => {
  const cases: [string, string, "passed" | "failed"][] = [
    ["npx vitest run | tail -5", " Test Files  1 failed | 3 passed (4)\n      Tests  1 failed | 97 passed (98)\n", "failed"],
    ["npx vitest run | tail -5", " Test Files  4 passed (4)\n      Tests  98 passed (98)\n", "passed"],
    ["npx jest 2>&1 | tail", "Test Suites: 4 passed, 4 total\nTests:       97 passed, 97 total\n", "passed"],
    ["pytest -q | tail -1", "==== 2 failed, 5 passed in 0.12s ====\n", "failed"],
    ["node --test 2>&1 | tail", "ok 1 - adds\nnot ok 2 - divides\n", "failed"],
  ];
  for (const [command, output, result] of cases) assert.equal(ran(command, output, 0).tests, result, `${command}: ${output}`);
  assert.match(latestLines(ran("npx vitest run | tail -5", " Test Files  4 passed (4)\n      Tests  98 passed (98)\n", 0).latest)[0]!, /· 98 passed$/);
});

test("a test command is recognised anywhere in the whole command, not just its shown first line", () => {
  const long = `cd /Users/someone/.bb/plugins/environment-git-worktree/host-data/worktrees/thr_x-1/wkng_helm/bb-plugin-wkng-ting && npm_config_cache="$TMPDIR/npm-cache" npm test 2>&1 | tail -30`;
  assert.ok(long.length > 120);
  assert.equal(ran(long, "ℹ pass 3\nℹ fail 1\n", 0).tests, "failed");
  assert.equal(ran("cd pkg\nnpm test 2>&1 | tail", "ℹ pass 3\nℹ fail 1\n", 0).tests, "failed");
});

test("commands running side by side are each followed to their end", () => {
  const done = (seq: number, id: string, command: string, aggregatedOutput: string, exitCode: number) => ({
    seq,
    type: "item/completed",
    data: { item: { type: "commandExecution", id, command, status: "completed", aggregatedOutput, exitCode } },
  });
  let r = applyImplementerEvents(implementing(), [cmdStart(1, "t", "npm test"), cmdStart(2, "c", "npm run typecheck")]);
  assert.deepEqual(r.latest?.commands.map((c) => c.itemId), ["t", "c"]);
  r = applyImplementerEvents(r, [done(3, "c", "npm run typecheck", "", 0)]);
  assert.deepEqual(r.latest?.commands.map((c) => c.itemId), ["t"]);
  r = applyImplementerEvents(r, [done(4, "t", "npm test", "ℹ pass 2\nℹ fail 1\n", 1)]);
  assert.equal(r.tests, "failed");
  assert.deepEqual(r.latest?.commands, []);
});

test("new implementer events are read 100 at a time, after the last one folded in, until a page comes back empty", async () => {
  // bb refuses more than 100 events per request (HTTP 400).
  const all = Array.from({ length: 250 }, (_, i) => msg(i + 1, `m${i + 1}`, `step ${i + 1}`));
  const asked: { afterSeq: number; limit: number }[] = [];
  const list = async (q: { afterSeq: string; limit: string }) => {
    const p = { afterSeq: Number(q.afterSeq), limit: Number(q.limit) };
    asked.push(p);
    if (p.limit > 100) throw new Error("HTTP 400: limit cannot exceed 100 events per request");
    return all.filter((e) => e.seq > p.afterSeq).slice(0, p.limit);
  };
  const r = await readImplementerEvents(applyImplementerEvents(implementing(), all.slice(0, 20)), list);
  assert.equal(r.latest?.seq, 250);
  assert.deepEqual(latestLines(r.latest), ["step 247", "step 248", "step 249", "step 250"]);
  assert.deepEqual(asked.map((a) => a.afterSeq), [20, 120, 220, 250]);
});

test("marking a failed run resolved is saved on its record; a record saved before that reads as not resolved", () => {
  const failed = applyEvent(queuedRecord("proj_a", { ticket: "02", spec: "answers" }, null, "q"), { type: "done", outcome: { kind: "fail", reason: "x" } }, "a");
  const { resolvedAt: _, ...older } = failed;
  assert.equal(runRecord.parse(older).resolvedAt, null);
  const marked = markResolved(failed, "b");
  assert.equal(runRecord.parse(JSON.parse(JSON.stringify(marked))).resolvedAt, "b");
  assert.deepEqual(marked.outcome, failed.outcome, "the review's verdict stays on record");
});

test("a run keeps the provider and the access that its threads started with", () => {
  const open = { providerId: "acp-opencode", model: "vendor/big", reasoningLevel: "high", fullAccess: true as const };
  const r = applyEvent(applyEvent(implementing(), { type: "implementer", threadId: "i", startedWith: open }, "b"), { type: "review-started", round: 1, threadId: "r", files: 1, startedWith: { ...open, providerId: "codex" } }, "c");
  assert.deepEqual(runRecord.parse(JSON.parse(JSON.stringify(savedRun(r)))), r);
});
