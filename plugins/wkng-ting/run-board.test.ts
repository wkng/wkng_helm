import { createLocalBoard } from "./local-board.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { PullRequest } from "./board.ts";
import { runLookup, type PullLookup, type TicketRun } from "./run-board.ts";

function fakeBoard(statuses: Record<string, "done" | "ready" | "waiting">) {
  const docs: Record<string, string> = { "quiet/issues/01-other.md": "Status: ready-for-agent" };
  for (const [id, status] of Object.entries(statuses)) {
    docs[`billing/issues/${id}-test.md`] = status === "done" ? "Status: resolved" :
      status === "waiting" ? "Status: ready-for-agent\nBlocked by: 99" : "Status: ready-for-agent";
  }
  return docs;
}

function withRuns(docs: Record<string, string>, ...args: Parameters<typeof runLookup>) {
  return createLocalBoard({
    list: async () => Object.keys(docs).sort(),
    read: async (path) => docs[path.replace(/^\.scratch\//, "")] ?? null,
    locate: (path) => ({ hostId: "h", path }),
  }, ".scratch", runLookup(...args));
}

const run = (ticket: string, outcome: TicketRun["outcome"], active = false): TicketRun => ({ spec: "billing", ticket, active, outcome });

function fakePulls(states: Record<number, PullRequest["state"]>): PullLookup & { calls: number[] } {
  const calls: number[] = [];
  const lookup = async (n: number) => {
    calls.push(n);
    return { pr: { number: n, state: states[n]!, url: `https://github.com/o/r/pull/${n}` }, size: { files: 3, additions: 10, deletions: 2 } };
  };
  return Object.assign(lookup, { calls });
}

test("a ready ticket's run decides its status: active → running, failed → failed, stopped → ready", async () => {
  const board = withRuns(
    fakeBoard({ "01": "ready", "02": "ready", "03": "ready", "04": "ready" }),
    async () => [run("01", null, true), run("02", { kind: "fail", reason: "x" }), run("03", { kind: "stopped" })],
    fakePulls({}),
  );
  const { tickets } = await board.getSpec("billing");
  assert.deepEqual(tickets.map((t) => [t.id, t.status]), [["01", "running"], ["02", "failed"], ["03", "ready"], ["04", "ready"]]);
  assert.equal((await board.getTicket("billing", "02")).status, "failed");
});

test("a passed run follows its PR: open → review, merged → done, closed unmerged → ready to run again", async () => {
  const pulls = fakePulls({ 41: "open", 42: "merged", 43: "closed" });
  const board = withRuns(
    fakeBoard({ "01": "ready", "02": "ready", "03": "ready" }),
    async () => [run("01", { kind: "pass", pr: 41 }), run("02", { kind: "pass", pr: 42 }), run("03", { kind: "pass", pr: 43 })],
    pulls,
  );
  const { tickets } = await board.getSpec("billing");
  assert.deepEqual(tickets.map((t) => [t.id, t.status, t.pr?.state]), [["01", "review", "open"], ["02", "done", "merged"], ["03", "ready", "closed"]]);
  assert.deepEqual(tickets[0].prSize, { files: 3, additions: 10, deletions: 2 });
  assert.equal(tickets[1].prSize, null, "only an open PR carries its size, as on the GitHub board");
  const merged = await board.getTicket("billing", "02");
  assert.deepEqual([merged.status, merged.state, merged.pr?.number], ["done", "closed", 42]);
  assert.deepEqual(pulls.calls, [41, 42, 43], "each PR is asked for once per board");
});

test("the board's own status wins: a ticket that is not ready ignores its run", async () => {
  const pulls = fakePulls({ 41: "open" });
  const board = withRuns(fakeBoard({ "01": "done", "02": "waiting" }), async () => [run("01", { kind: "pass", pr: 41 }), run("02", null, true)], pulls);
  assert.deepEqual((await board.getSpec("billing")).tickets.map((t) => t.status), ["done", "waiting"]);
  assert.deepEqual(pulls.calls, []);
});

test("without a code repository a passed run's ticket stays ready: its PR can't be looked up", async () => {
  const board = withRuns(fakeBoard({ "01": "ready" }), async () => [run("01", { kind: "pass", pr: 41 })], null);
  const t = await board.getTicket("billing", "01");
  assert.deepEqual([t.status, t.pr], ["ready", null]);
});

test("a spec's sidebar counts include its runs; a spec without runs keeps its counts", async () => {
  const files = fakeBoard({ "01": "ready", "02": "ready", "03": "ready", "04": "done" });
  const board = withRuns(
    files,
    async () => [run("01", null, true), run("02", { kind: "fail", reason: "x" }), run("03", { kind: "pass", pr: 42 }), { spec: "other", ticket: "01", active: true, outcome: null }],
    fakePulls({ 42: "merged" }),
  );
  const [billing, quiet] = await board.listSpecs();
  assert.deepEqual(
    { completed: billing.completed, running: billing.running, failed: billing.failed, ready: billing.ready },
    { completed: 2, running: 1, failed: 1, ready: 0 },
  );
  assert.equal(quiet.ready, 1);
});

test("the runs are read once per board", async () => {
  let reads = 0;
  const board = withRuns(fakeBoard({ "01": "ready" }), async () => (reads++, [run("01", null, true)]), null);
  await board.listSpecs();
  await board.getTicket("billing", "01");
  assert.equal(reads, 1);
});

test("merged runs unlock markdown dependencies for the board and Implement", async () => {
  const docs: Record<string, string> = {
    "billing/issues/01-base.md": "Status: ready-for-agent",
    "billing/issues/02-next.md": "Status: ready-for-agent\nBlocked by: 01",
    "billing/issues/03-later.md": "Status: ready-for-agent\nBlocked by: 01, 02",
    "billing/issues/04-human.md": "Status: ready-for-human\nBlocked by: 01",
    "billing/issues/05-other.md": "Status: ready-for-agent\nBlocked by: 01, 99",
  };
  const board = withRuns(docs, async () => [run("01", { kind: "pass", pr: 89 })], fakePulls({ 89: "merged" }));
  const { tickets } = await board.getSpec("billing");
  assert.deepEqual(tickets.map(t => [t.status, t.waitsOn]), [
    ["done", []], ["ready", []], ["waiting", ["02"]], ["human", []], ["waiting", ["99"]],
  ]);
  assert.equal((await board.listSpecs())[0].ready, 1);
  const next = await board.getTicket("billing", "02");
  assert.equal(next.status, "ready");
  assert.equal(next.blockedBy[0].state, "closed");
});

test("follow a chain of merged dependencies but stop at an open PR", async () => {
  const docs = {
    "billing/issues/01-a.md": "Status: ready-for-agent",
    "billing/issues/02-b.md": "Status: ready-for-agent\nBlocked by: 01",
    "billing/issues/03-c.md": "Status: ready-for-agent\nBlocked by: 02",
    "billing/issues/04-d.md": "Status: ready-for-agent\nBlocked by: 03",
  };
  const pulls = fakePulls({ 1: "merged", 2: "merged", 3: "open" });
  const board = withRuns(docs, async () => [1, 2, 3].map(pr => run("0" + pr, { kind: "pass", pr })), pulls);
  await board.search("billing");
  assert.deepEqual(pulls.calls, []);
  const { tickets } = await board.getSpec("billing");
  assert.deepEqual(tickets.map(t => t.status), ["done", "done", "review", "waiting"]);
  assert.deepEqual(tickets[3].waitsOn, ["03"]);
});
