import assert from "node:assert/strict";
import { test } from "node:test";
import { applyEvent, queuedRecord, type RunEvent } from "../../run-record.ts";
import type { Run } from "../../ui/run.ts";
import { changeNote, implementable, type Ticket } from "../../ui/status.ts";

const T0 = "2026-12-10T10:00:00Z";

function ticket(id: string, status: Ticket["status"], extra: Partial<Ticket> = {}): Ticket {
  return { id, label: `#${id}`, title: `Ticket ${id}`, status, note: null, blockedBy: 0, waitsOn: [], pr: null, prSize: null, closedAt: null, createdAt: null, stories: [], ...extra };
}

function run(issue: number, events: RunEvent[], interrupted = false): Run {
  return { ...events.reduce((r, e) => applyEvent(r, e, T0), queuedRecord("proj_a", { ticket: String(issue), spec: null }, null, T0)), interrupted };
}

test("Implement remaining takes every ready ticket Ting isn't already running or queueing", () => {
  const tickets = [ticket("1", "ready"), ticket("2", "ready"), ticket("3", "waiting"), ticket("4", "running"), ticket("5", "ready"), ticket("6", "ready")];
  const runs = new Map<string, Run>([
    ["2", run(2, [])], // queued
    ["5", run(5, [{ type: "started" }, { type: "done", outcome: { kind: "stopped" } }])], // over: can go again
    ["6", run(6, [{ type: "started" }], true)], // interrupted by a reload
  ]);
  assert.deepEqual(implementable(tickets, runs), ["1", "5", "6"]);
});

test("a PR to review shows its size; an oversized one asks to split", () => {
  const pr = { number: 23, state: "open" as const, url: "u" };
  assert.deepEqual(changeNote(ticket("17", "review", { pr, prSize: { files: 9, additions: 142, deletions: 18 } }), undefined), {
    files: 9,
    additions: 142,
    deletions: 18,
    tooBig: false,
  });
  assert.deepEqual(changeNote(ticket("17", "review", { pr, prSize: { files: 106, additions: 4000, deletions: 10 } }), undefined), {
    files: 106,
    additions: 4000,
    deletions: 10,
    tooBig: true,
  });
});

test("a failed run's change size comes from its last review round", () => {
  const failed = run(24, [
    { type: "started" },
    { type: "review-started", round: 1, threadId: "r1", files: 12 },
    { type: "review-started", round: 2, threadId: "r2", files: 106 },
    { type: "done", outcome: { kind: "fail", reason: "review failed" } },
  ]);
  assert.deepEqual(changeNote(ticket("24", "failed"), failed), { files: 106, additions: null, deletions: null, tooBig: true });
});

test("no size to show without a PR size or a reviewed run", () => {
  assert.equal(changeNote(ticket("24", "failed"), undefined), null);
  assert.equal(changeNote(ticket("24", "failed"), run(24, [{ type: "started" }])), null);
  assert.equal(changeNote(ticket("17", "review", { pr: { number: 23, state: "open", url: "u" } }), undefined), null);
  assert.equal(changeNote(ticket("28", "ready"), undefined), null);
});

