import { test } from "node:test";
import assert from "node:assert/strict";
import { SPEC_PR_OPEN } from "../backlog.ts";
import { canRequestChanges, datedLine, timedLine, groupSpecs, progressOf, specState, ticketState, type PullFact, type SpecFacts, type SpecState, type TicketFacts } from "../states.ts";

const ticket = (id: number, over: Partial<TicketFacts> = {}): TicketFacts => ({
  id, spec: 7, revision: 1, title: `Ticket ${id}`, body: "", status: "ready", project: "proj_web", after: null,
  specialists: [], effort: null, pr: null, running: false, approved: true, result: null, run: null, repository: null, unmerged: null, tokens: null, ...over,
});
const PR = "https://github.com/team/web/pull/55";
const API_PR = "https://github.com/team/api/pull/9";
const done = (id: number, over: Partial<TicketFacts> = {}) => ticket(id, { status: "done", pr: PR, syncNote: "Approved", unmerged: PR, ...over });
const writing = (id: number) => ticket(id, { running: true, run: { phase: "implementing", rounds: 0, outcome: null } });
const ended = (id: number, outcome: NonNullable<TicketFacts["run"]>["outcome"], rounds = 1) =>
  ticket(id, { result: "ended", run: { phase: "done", rounds, outcome } });
const stuck = (id: number) => ended(id, { kind: "changes", updated: true }, 5);
const asking = (id: number) => ended(id, { kind: "changes", updated: false, reason: "A bug needs your decision." });
const question = (id: number) => ended(id, { kind: "changes", updated: false, reason: "Which date counts?", question: { text: "Which date counts?", context: "" } }, 2);
const pull = (over: Partial<PullFact> = {}): PullFact => ({
  url: PR, repository: "team/web", number: 55, project: "proj_web", state: "open", checks: "passing", failing: [], total: null, conflict: false, fixFailed: false, fixTicket: null, changesRequested: false, mergedAt: null, ...over,
});
const facts = (over: Partial<SpecFacts> = {}): SpecFacts => ({
  strategy: "single", tickets: [ticket(1), ticket(2)], pulls: [], approved: true, reworded: false, droppedAt: null,
  session: null, finalReview: null, ...over,
});
const low = { left: 18, resetsAt: null };
const low5 = ticket(5, { tokens: { left: 5, resetsAt: null } });
const soon = new Date(Date.now() + 3 * 3_600_000).toISOString();
const clock = (at: string) => new Date(Math.round(Date.parse(at) / 60_000) * 60_000).toTimeString().slice(0, 5);
const live = { paused: false, halted: null, haltedAt: null, remaining: 1, queue: [2], message: "", anyway: false };
const paused = { ...live, paused: true, halted: "user" as const };
const allDone = [done(1), done(2)];

const table: [name: string, facts: Partial<SpecFacts>, state: string, line: string | RegExp][] = [
  ["no tickets", { tickets: [], approved: false }, "Draft", "Draft, no tickets yet"],
  ["tickets that are not ready", { tickets: [ticket(1, { status: "todo" })] }, "Draft", "No ticket is ready yet"],
  ["an unapproved plan", { approved: false }, "Waiting for approval", "Approve the plan to start"],
  ["approved tickets", {}, "Ready to run", "Ready to run"],
  ["a text that changed after approval", { approved: false, reworded: true, tickets: [done(1), writing(2)] }, "Needs you", "The spec changed after you approved it"],
  ["a text that changed when everything was built", { approved: false, reworded: true, tickets: [done(1)], pulls: [pull()] }, "Ready to merge", "PR #55 is ready to merge"],
  ["a new ticket nobody approved, added to finished work", { tickets: [done(1), ticket(2, { approved: false })], pulls: [pull()], finalReview: "passed" }, "Ready to run", "Approve T-2 “Ticket 2” to run it"],
  ["two new tickets nobody approved", { tickets: [ticket(1, { approved: false }), ticket(2, { approved: false })] }, "Ready to run", "Approve 2 tickets to run them"],
  ["a ticket added to finished work", { tickets: [done(1), ticket(2)], pulls: [pull()], finalReview: "passed" }, "Ready to run", "Ready to run"],
  ["writing code", { tickets: [writing(1), ticket(2)] }, "Running", "Building T-1 “Ticket 1”"],
  ["reviewing", { tickets: [ticket(1, { running: true, run: { phase: "reviewing", rounds: 2, outcome: null } })] }, "Running", "Reviewing T-1 “Ticket 1”"],
  ["one ticket at work and an earlier one in line", { tickets: [{ ...writing(1), run: { phase: "queued", rounds: 0, outcome: null } }, writing(2)] }, "Running", "Building T-2 “Ticket 2”"],
  ["a run between two tickets", { session: live }, "Running", "Starting the next ticket"],
  ["a run that waits for a merge while another ticket could start", { strategy: "single", session: live, pulls: [pull()],
    tickets: [done(1), ticket(2, { after: 1, project: "proj_api" }), ticket(3)] }, "Needs you", "Merge PR #55 to continue"],
  ["two merges, one held up by its checks", { pulls: [pull({ checks: "failing" }), pull({ url: API_PR, repository: "team/api", number: 9 })],
    tickets: [done(1), ticket(2, { after: 1, project: "proj_api" }), done(3, { project: "proj_api", pr: API_PR, unmerged: API_PR }), ticket(4, { after: 3 })] }, "Needs you", "Merge PR #9 to continue"],
  ["low on tokens during a run", { session: live, tickets: [ticket(1), ticket(2, { tokens: low })] }, "Waiting for tokens", "18% left"],
  ["low on tokens until 21:00", { session: live, tickets: [writing(1), ticket(2, { tokens: { left: 18, resetsAt: soon } })] }, "Waiting for tokens", `18% left. Starts again at ${clock(soon)}`],
  ["low on tokens until next week", { session: live, tickets: [ticket(1), ticket(2, { tokens: { left: 18, resetsAt: new Date(2099, 0, 6, 17).toISOString() } })] }, "Waiting for tokens", "18% left. Starts again on 6 Jan at 17:00"],
  ["low on tokens, and the user goes on", { session: { ...live, anyway: true }, tickets: [ticket(1), ticket(2, { tokens: low })] }, "Running", "Starting the next ticket"],
  ["low on tokens with a fix to start", { session: live, tickets: [ticket(1), ticket(2, { tokens: low, oldRun: "run 1" })] }, "Running", "Starting the next ticket"],
  ["low on tokens without a run", { tickets: [ticket(1, { tokens: low }), ticket(2, { tokens: low })] }, "Ready to run", "Ready to run"],
  ["paused by the user", { session: paused }, "Paused", "You paused it"],
  ["paused while a ticket finishes", { session: paused, tickets: [writing(1), ticket(2)] }, "Paused", "1 ticket still finishing"],
  ["one failure and nothing running", { tickets: [stuck(1), ticket(2)] }, "Stopped", "T-1 “Ticket 1” still had bugs after 5 reviews"],
  ["one failure while the rest continues", { tickets: [stuck(1), writing(2)] }, "Running", /Ticket 2/],
  ["one failure in a run that continues", { tickets: [stuck(1), ticket(2)], session: live }, "Running", "Starting the next ticket"],
  ["old failures while a new run starts its last ticket", { tickets: [stuck(1), stuck(2), writing(3)], session: { ...live, remaining: 0 } }, "Running", "Building T-3 “Ticket 3”"],
  ["two failures in a run that paused", { tickets: [stuck(1), stuck(2), writing(3)], session: { ...live, paused: true } }, "Stopped", /Ticket 1/],
  ["two failures", { tickets: [stuck(1), ended(2, { kind: "fail", reason: "The token expired" }), writing(3)] }, "Stopped", /Ticket 1/],
  ["a run that crashed", { tickets: [ticket(1, { result: "Interrupted", run: { phase: "implementing", rounds: 0, outcome: null } })] }, "Stopped", "T-1 “Ticket 1” was interrupted"],
  ["stopped by the user", { tickets: [ended(1, { kind: "stopped" })] }, "Stopped", "T-1 “Ticket 1” was stopped, code is saved"],
  ["a question while the rest continues", { tickets: [asking(1), writing(2)] }, "Needs you", "T-1 “Ticket 1”: A bug needs your decision."],
  ["two questions are not two failures", { tickets: [asking(1), asking(2)] }, "Needs you", /decision/],
  ["an agent that asks, among failures", { tickets: [question(1), stuck(2), stuck(3)] }, "Needs you", "T-1 “Ticket 1”: Which date counts?"],
  ["changes requested on GitHub", { tickets: [ticket(1, { status: "review", pr: PR, syncNote: "Changes requested" })] }, "Needs you", "T-1 “Ticket 1”: Changes requested"],
  ["follow-up commits nobody reviewed", { tickets: [{ ...stuck(1), syncNote: "Awaiting re-review" }] }, "Needs you", "T-1 “Ticket 1”: Awaiting re-review"],
  ["a run that Ting could not continue while a ticket finishes", { tickets: [writing(1), ticket(2)], session: { ...live, paused: true, halted: "blocked", message: "Spec changed." } }, "Needs you", "Spec changed."],
  ["a run that Ting could not continue", { session: { ...live, paused: true, halted: "blocked", message: "Spec changed." } }, "Needs you", "Spec changed."],
  ["a pull request closed without a merge", { tickets: allDone, pulls: [pull({ state: "closed" })] }, "Needs you", "PR #55 was closed without a merge"],
  ["changes requested on GitHub, with everything else in order", { tickets: allDone, pulls: [pull({ changesRequested: true })], finalReview: "passed" }, "Needs you", "Changes requested on PR #55"],
  ["changes requested before a failed check is fixed", { tickets: allDone, pulls: [pull({ changesRequested: true, checks: "failing" })], finalReview: "passed" }, "Needs you", "Changes requested on PR #55"],
  ["changes requested while the rest continues", { tickets: [done(1), writing(2)], pulls: [pull({ changesRequested: true })] }, "Needs you", "Changes requested on PR #55"],
  ["changes requested on the planning PR of a plan nobody approved", { approved: false, pulls: [pull({ changesRequested: true })] }, "Waiting for approval", "Approve the plan to start"],
  ["changes requested on a PR that finished tickets do not name", { tickets: [done(1, { pr: null, unmerged: null })], pulls: [pull({ changesRequested: true })] }, "Needs you", "Changes requested on PR #55"],
  ["a merged pull request with requested changes left", { tickets: allDone, pulls: [pull({ state: "merged", changesRequested: true })] }, "Merged", "Merged"],
  ["all Done, before the final review", { tickets: allDone, pulls: [pull()] }, "Final review", /2 tickets/],
  ["the final review runs", { tickets: allDone, pulls: [pull({ checks: "pending" })], finalReview: "running" }, "Final review", "Checking that the 2 tickets work together"],
  ["a final review that stopped", { tickets: allDone, pulls: [pull()], finalReview: { stopped: "The final review was stopped" } }, "Stopped", "The final review was stopped"],
  ["one ticket left after a final review had findings", { tickets: [done(1)], pulls: [pull()], finalReview: "due" }, "Final review", "The ticket is Done. The final review has not run yet"],
  ["a finding closed without a fix", { tickets: allDone, pulls: [pull()], finalReview: "turnedDown" }, "Needs you", /closed without a fix/],
  ["too many final reviews, with a ticket sent back", { tickets: [done(1), ticket(2, { finding: "Wrong total" })], pulls: [pull()], finalReview: { stopped: "Still had problems after 5 final reviews" } }, "Stopped", /5 final reviews/],
  ["a ticket the final review asks for", { tickets: [done(1), done(2), ticket(3, { status: "todo", finding: "Missing" })], pulls: [pull()] }, "Needs you", "T-3 “Ticket 3”: The final review asks for this ticket"],
  ["a failed check", { tickets: allDone, pulls: [pull({ checks: "failing" })], finalReview: "passed" }, "Fixing checks", "Checks failed on PR #55"],
  ["a conflict", { tickets: allDone, pulls: [pull({ conflict: true })], finalReview: "passed" }, "Fixing checks", "PR #55 has conflicts"],
  ["checks that have not finished", { tickets: allDone, pulls: [pull({ checks: "pending" })], finalReview: "passed" }, "Fixing checks", "Waiting for checks on PR #55"],
  ["checks nobody knows", { tickets: allDone, pulls: [pull({ checks: "unknown" })], finalReview: "passed" }, "Fixing checks", "Waiting for checks on PR #55"],
  ["a check the agent could not fix", { tickets: allDone, pulls: [pull({ checks: "failing", fixFailed: true })], finalReview: "passed" }, "Needs you", "Checks still fail on PR #55"],
  ["the check that failed", { tickets: allDone, pulls: [pull({ checks: "failing", failing: ["test", "lint"] })], finalReview: "passed" }, "Fixing checks", "Checks failed on PR #55: test, lint"],
  ["a check that still fails", { tickets: allDone, pulls: [pull({ checks: "failing", failing: ["test"], fixFailed: true })], finalReview: "passed" }, "Needs you", "Checks still fail on PR #55: test"],
  ["a conflict the agent could not fix", { tickets: allDone, pulls: [pull({ conflict: true, fixFailed: true })], finalReview: "passed" }, "Needs you", "PR #55 still has conflicts"],
  ["a check that still fails, with something to ask about another ticket", { pulls: [pull({ checks: "failing", fixFailed: true, fixTicket: 1 })],
    tickets: [{ ...stuck(1), syncNote: "Awaiting re-review" }, asking(2)] }, "Needs you", "T-2 “Ticket 2”: A bug needs your decision."],
  ["conflicts nobody knows about", { tickets: allDone, pulls: [pull({ conflict: null })], finalReview: "passed" }, "Fixing checks", "Waiting for GitHub to look for conflicts on PR #55"],
  ["checks Ting may not read", { tickets: allDone, pulls: [pull({ checks: "unreadable" })], finalReview: "passed" }, "Needs you", /can't read the checks on PR #55/],
  ["checks Ting may not read, on a pull request that holds up the rest", { pulls: [pull({ checks: "unreadable" })],
    tickets: [done(1), ticket(2, { after: 1, project: "proj_api" })] }, "Needs you", /can't read the checks on PR #55/],
  ["a merge that waits for checks nobody knows", { pulls: [pull({ checks: "unknown" })],
    tickets: [done(1), ticket(2, { after: 1, project: "proj_api" })] }, "Fixing checks", "Waiting for checks on PR #55"],
  ["one of two pull requests that still waits", { tickets: allDone, finalReview: "passed",
    pulls: [pull(), pull({ url: API_PR, repository: "team/api", number: 9, checks: "pending" })] }, "Fixing checks", "Waiting for checks on PR #9"],
  ["everything passed", { tickets: allDone, pulls: [pull()], finalReview: "passed" }, "Ready to merge", "PR #55 is ready to merge"],
  ["one ticket needs no final review", { tickets: [done(1)], pulls: [pull()] }, "Ready to merge", "PR #55 is ready to merge"],
  ["one of two pull requests merged", { tickets: allDone, finalReview: "passed",
    pulls: [pull({ state: "merged" }), pull({ url: API_PR, repository: "team/api", number: 9, checks: "passing" })] }, "Ready to merge", "PR #9 is ready to merge"],
  ["all pull requests merged", { tickets: allDone, pulls: [pull({ state: "merged" }), pull({ url: API_PR, number: 9, state: "merged" })] }, "Merged", "Merged"],
  ["merged with a ticket left", { tickets: [done(1, { syncNote: "Merged" }), ticket(2)], pulls: [pull({ state: "merged" })] }, "Ready to run", "Ready to run"],
  ["dropped with an open pull request", { tickets: allDone, droppedAt: "2026-12-18T09:00:00Z", pulls: [pull()] }, "Dropped", "PR #55 is still open"],
  ["dropped", { droppedAt: "2026-12-18T09:00:00Z" }, "Dropped", "Dropped"],
];

test("every spec state and its line", () => {
  for (const [name, over, state, line] of table) {
    const actual = specState(facts(over));
    assert.equal(actual.state, state, name);
    if (typeof line === "string") assert.equal(actual.line, line, name);
    else assert.match(actual.line, line, name);
  }
});

test("when several states apply, the first in the spec's order wins", () => {
  // Every fact at once, then the winner's own cause taken away, one step at a time.
  const steps: [string, Partial<SpecFacts>][] = [
    ["Dropped", { droppedAt: "2026-12-18T09:00:00Z", tickets: allDone, pulls: [pull({ state: "merged" })], session: { ...live, paused: true, halted: "blocked", message: "Spec changed." } }],
    ["Merged", { droppedAt: null }],
    ["Needs you", { pulls: [pull({ checks: "failing" })], tickets: [asking(1), stuck(2), stuck(3), writing(4), low5], session: paused }],
    ["Stopped", { tickets: [stuck(2), stuck(3), writing(4), low5] }],
    ["Paused", { tickets: [stuck(2), writing(4), low5] }],
    ["Waiting for tokens", { session: { ...live, queue: [5] } }],
    ["Running", { tickets: [stuck(2), writing(4), ticket(5)] }],
    ["Fixing checks", { session: null, tickets: allDone }],
    ["Final review", { pulls: [pull()] }],
    ["Ready to merge", { finalReview: "passed", approved: false }],
    ["Waiting for approval", { tickets: [ticket(1)] }],
    ["Ready to run", { approved: true }],
    ["Draft", { tickets: [] }],
  ];
  let all = facts();
  for (const [state, change] of steps) {
    all = { ...all, ...change };
    assert.equal(specState(all).state, state);
  }
});

test("each ticket has one column and a line that explains it", () => {
  const running = (phase: NonNullable<TicketFacts["run"]>["phase"], rounds: number) =>
    ticket(1, { running: true, run: { phase, rounds, outcome: null } });
  const rows: [TicketFacts, string, string | null][] = [
    [ticket(1, { status: "todo" }), "To do", null],
    [ticket(1), "Ready", null],
    [ticket(1, { project: null }), "Ready", "Choose a project"],
    [running("queued", 0), "Running", "Waiting in line"],
    [running("implementing", 0), "Running", "Writing code"],
    [running("reviewing", 1), "Review", "Review 1 of 5"],
    [running("fixing", 2), "Review", "Fixing bugs · review 2 of 5"],
    [running("publishing-wait", 1), "Review", "Waiting to publish"],
    [running("pushing", 1), "Review", "Publishing"],
    [stuck(1), "Review", "Still had bugs after 5 reviews"],
    [ended(1, { kind: "fail", reason: "The token expired" }, 0), "Running", "The token expired"],
    [ended(1, { kind: "stopped" }), "Ready", "Stopped, code is saved"],
    [question(1), "To do", "Which date counts?"],
    [{ ...question(1), syncNote: "Awaiting re-review" }, "To do", "Which date counts?"],
    [ticket(1, { running: true, run: { phase: "fixing", rounds: 2, outcome: null, bugs: 1 } }), "Review", "Fixing 1 bug · review 2 of 5"],
    [running("implementing", 2), "Review", "Fixing bugs · review 2 of 5"],
    [asking(1), "Review", "A bug needs your decision."],
    [ticket(1, { status: "review", pr: PR, syncNote: "In review" }), "Review", "In review"],
    [done(1), "Done", null],
  ];
  for (const [t, column, line] of rows) {
    const actual = ticketState({ strategy: "single", tickets: [t] }, t);
    assert.deepEqual([actual.column, actual.line], [column, line], JSON.stringify(t.run ?? t.status));
  }
});

test("a dependency holds a ticket until it is Done, and one in another repository until it is merged", () => {
  const next = ticket(2, { after: 1 });
  const elsewhere = ticket(2, { after: 1, project: "proj_api" });
  const view = (first: TicketFacts, second: TicketFacts) => {
    const all = facts({ tickets: [first, second], pulls: [pull()] });
    return { ticket: ticketState(all, second), spec: specState(all) };
  };
  assert.equal(view(ticket(1), next).ticket.line, "Waits for T-1 “Ticket 1”");
  assert.deepEqual(view(done(1), next).ticket.waitsFor, null);
  assert.equal(view(done(1), next).spec.state, "Ready to run");

  const blocked = view(done(1), elsewhere);
  assert.equal(blocked.ticket.line, "Waits for PR #55 to merge");
  assert.deepEqual(blocked.spec, { state: "Needs you", line: "Merge PR #55 to continue" });
  assert.equal(view(done(1, { syncNote: "Merged", unmerged: null }), elsewhere).ticket.waitsFor, null);

  const busy = facts({ tickets: [done(1), elsewhere, writing(3)], pulls: [pull()] });
  assert.equal(specState(busy).state, "Running");
  assert.equal(specState({ ...busy, tickets: [done(1), elsewhere, ticket(3)] }).state, "Ready to run");
  const failing = { ...busy, tickets: [done(1), elsewhere], pulls: [pull({ checks: "failing" })] };
  assert.deepEqual(specState(failing), { state: "Fixing checks", line: "Checks failed on PR #55" });
});

test("with a pull request per ticket, an unmerged one holds the rest of its project", () => {
  const review = ticket(1, { status: "review", pr: PR, syncNote: "Approved" });
  const plan = facts({ strategy: "stacked", tickets: [review, ticket(2)] });
  assert.equal(ticketState(plan, plan.tickets[1]!).line, "Waits for PR #55 to merge");
  assert.deepEqual(specState(plan), { state: "Needs you", line: "Merge PR #55 to continue" });
  const owner = { ...plan, tickets: [done(1, { syncNote: SPEC_PR_OPEN }), ticket(2)] };
  assert.equal(specState(owner).state, "Ready to run");
});

test("specs are grouped by what they need, without empty groups, and finished ones are folded with the newest first", () => {
  const spec = (id: number, state: SpecState, at?: string) => ({ id, state: { state, line: "", ...(at && { at }) } });
  const groups = groupSpecs([
    spec(1, "Dropped", "2026-12-02T09:00:00Z"), spec(2, "Merged"), spec(3, "Merged", "2026-12-22T09:00:00Z"), spec(4, "Merged", "2026-12-26T09:00:00Z"),
    spec(5, "Draft"), spec(6, "Ready to run"), spec(7, "Paused"), spec(8, "Final review"), spec(9, "Fixing checks"), spec(10, "Waiting for tokens"),
    spec(11, "Running"), spec(12, "Ready to merge"), spec(13, "Waiting for approval"), spec(14, "Needs you"),
  ]);
  assert.deepEqual(groups.map(g => [g.group, g.folded, g.specs.map(s => s.id)]), [
    ["Needs you", false, [13, 14]],
    ["Ready to merge", false, [12]],
    ["Running", false, [8, 9, 10, 11]],
    ["Stopped", false, [7]],
    ["To do", false, [5, 6]],
    ["Merged", true, [4, 3, 2]],
    ["Dropped", true, [1]],
  ]);
});

test("progress counts what is Done and marks what runs, needs you or stopped", () => {
  const plan = facts({ tickets: [ticket(1), stuck(2), asking(3), writing(4), done(5), ticket(6, { status: "todo" }), done(7)], pulls: [pull()] });
  const tickets = plan.tickets.map(t => ({ state: ticketState(plan, t) }));
  assert.deepEqual(progressOf(tickets), { done: 2, total: 7, marks: ["done", "done", "running", "needs you", "stopped", null, null] });
  assert.deepEqual(progressOf([]), { done: 0, total: 0, marks: [] });
});

test("a finished or paused spec says when that was", () => {
  const now = new Date(2026, 11, 30, 10);
  const day = (d: number, year = 2026) => new Date(year, 11, d, 23).toISOString();
  const merged = (...at: (string | null)[]) => specState(facts({ tickets: allDone, pulls: at.map((mergedAt, i) => pull({ url: i ? API_PR : PR, number: i ? 9 : 55, state: "merged", mergedAt })) }));
  const rows: [ReturnType<typeof specState>, string][] = [
    [merged(day(30)), "Merged today"],
    [merged(day(29)), "Merged yesterday"],
    [merged(day(19), day(26)), "Merged 26 Dec"],
    [merged(day(26, 2025)), "Merged 26 Dec 2025"],
    [merged(day(19), null), "Merged"],
    [specState(facts({ droppedAt: day(18) })), "Dropped 18 Dec"],
    [specState(facts({ droppedAt: day(30), pulls: [pull()] })), "Dropped today · PR #55 is still open"],
    [specState(facts({ session: { ...paused, haltedAt: day(29) } })), "You paused it yesterday"],
    [specState(facts({ session: paused })), "You paused it"],
    [specState(facts({ session: { ...paused, haltedAt: day(29) }, tickets: [writing(1), ticket(2)] })), "1 ticket still finishing"],
    [specState(facts()), "Ready to run"],
  ];
  for (const [state, line] of rows) assert.equal(datedLine(state, now), line);
});

test("a ticket says how long it has been at it, and a Done one the day it was finished", () => {
  const now = new Date(2026, 11, 30, 14, 0);
  const at = (...parts: [number, number, number]) => new Date(2026, 11, ...parts).toISOString();
  const line = (t: TicketFacts) => timedLine(ticketState({ strategy: "single", tickets: [t] }, t), now);
  const writingSince = (since: string | null) => ticket(1, { running: true, run: { phase: "implementing", rounds: 0, outcome: null, since } });
  const doneSince = (since: string) => done(1, { run: { phase: "done", rounds: 1, outcome: { kind: "pass", pr: 55 }, since } });
  assert.equal(line(writingSince(at(30, 13, 48))), "Writing code · 12 min");
  assert.equal(line(writingSince(at(30, 11, 55))), "Writing code · 2 h 5 min");
  assert.equal(line(writingSince(at(30, 12, 0))), "Writing code · 2 h");
  assert.equal(line(writingSince(at(30, 14, 0))), "Writing code · under a minute");
  assert.equal(line(writingSince(null)), "Writing code");
  assert.equal(line(ticket(1, { running: true, run: { phase: "fixing", rounds: 2, bugs: 2, outcome: null, since: at(30, 13, 48) } })), "Fixing 2 bugs · review 2 of 5");
  assert.equal(line(ticket(1, { running: true, finding: "T-1: Shows dropped specs\nThe filter hides them.", run: { phase: "implementing", rounds: 0, outcome: null, since: at(30, 13, 48) } })), "Fixing: shows dropped specs");
  assert.equal(line(doneSince(at(29, 23, 59))), "Yesterday");
  assert.equal(line(doneSince(at(26, 9, 0))), "26 Dec");
  assert.equal(line(done(1)), null);
  assert.equal(line(question(1)), "Which date counts?");
});

test("only a Done ticket in an open pull request can be sent back with a note", () => {
  const can = (over: Partial<SpecFacts>, t = done(1)) => { const f = facts({ tickets: [t], pulls: [pull()], ...over }); return canRequestChanges(f, f.pulls, t); };
  assert.equal(can({}), true);
  assert.equal(can({ pulls: [pull({ state: "merged" })] }), false);
  assert.equal(can({ pulls: [pull({ state: "closed" })] }), false);
  assert.equal(can({ droppedAt: "2026-12-18T09:00:00Z" }), false);
  assert.equal(can({ strategy: "stacked" }), false);
  assert.equal(can({}, writing(1)), false);
  assert.equal(can({}, done(1, { pr: null, unmerged: null })), false);
});
