import assert from "node:assert/strict";
import { test } from "node:test";
import { countTickets, type Board, type PullRequest, type TicketDetail, type TicketRow, type TicketStatus } from "./board.ts";
import { withRuns, type PullLookup, type TicketRun } from "./run-board.ts";

function row(id: string, status: TicketStatus): TicketRow {
  return { id, label: id, title: `Ticket ${id}`, status, note: null, blockedBy: 0, waitsOn: [], pr: null, prSize: null, closedAt: null, createdAt: null, stories: [] };
}

/** One open spec, `billing`, with the given ticket statuses, as a markdown file board would read it. */
function fakeBoard(statuses: Record<string, TicketStatus>): Board & { specReads: number } {
  const tickets = Object.entries(statuses).map(([id, s]) => row(id, s));
  const location = { kind: "local" as const, path: ".scratch/billing/spec.md", file: { hostId: "h", path: "/p" } };
  const board = {
    specReads: 0,
    async listSpecs() {
      const done = tickets.filter((t) => t.status === "done").length;
      return [
        { id: "billing", title: "Billing", state: "open" as const, total: tickets.length, completed: done, ...countTickets(tickets) },
        { id: "quiet", title: "Quiet", state: "open" as const, total: 1, completed: 0, needsYou: 0, failed: 0, running: 0, ready: 1 },
      ];
    },
    async search() {
      return [];
    },
    async getSpec(id: string) {
      board.specReads++;
      return { id, label: id, title: "Billing", state: "open" as const, body: "", editedAt: null, createdAt: null, location, tickets };
    },
    async getTicket(_spec: string, id: string): Promise<TicketDetail> {
      const t = tickets.find((x) => x.id === id)!;
      return { id, label: id, title: t.title, state: "open", body: "", location, labels: [], status: t.status, note: null, pr: null, parent: null, blockedBy: [], blocking: [], history: [] };
    },
  };
  return board;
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

test("a spec's sidebar counts include its runs; a spec without runs is not read again", async () => {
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
  assert.equal(files.specReads, 1, "only billing has runs");
});

test("the runs are read once per board", async () => {
  let reads = 0;
  const board = withRuns(fakeBoard({ "01": "ready" }), async () => (reads++, [run("01", null, true)]), null);
  await board.listSpecs();
  await board.getTicket("billing", "01");
  assert.equal(reads, 1);
});
