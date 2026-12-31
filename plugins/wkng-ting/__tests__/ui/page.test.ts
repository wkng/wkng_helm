import { test } from "node:test";
import assert from "node:assert/strict";
import { pullForUser, specState, ticketForUser, ticketState, type PullFact, type SpecFacts, type TicketFacts } from "../../states.ts";
import { canAnswer, cardLine, commentedPull, dropOf, chosenComments, choosesAmount, chosenEvidence, clash, evidenceAsked, evidenceFooter, evidenceGoesTo, evidenceHeading, evidenceLabel, evidenceMissing, evidenceRows, fixText, goesOnWith, lowQuestion, phoneSpecActions, phoneSpecHeading, phoneSpecLine, phoneSteps, phoneTicketActions, phoneTicketHeading, selection, specActions, specBanner, specEvidenceHeading, specHeading, ticked, ticketActions, ticketEvents, ticketFiles, ticketHeading, ticketCanWait, ticketReason, tokensLeft, tokensLeftUntil, type Evidence, type Spec, type SpecEvidence, type Ticket } from "../../ui/page.ts";
import type { Run } from "../../ui/run.ts";

const now = new Date(2026, 11, 30, 18, 45);
const at = (hour: number, minute: number, day = 30) => new Date(2026, 11, day, hour, minute).toISOString();
const PR = "https://github.com/team/web/pull/55";

type Part = Partial<TicketFacts> & { title?: string; tokensLeft?: Ticket["tokensLeft"] };
/** What is left at one provider. */
const left = (left: number | null, resetsAt: string | null = null, provider = "Claude Code") => ({ provider, left, resetsAt });
const ticket = (id: number, over: Part = {}): TicketFacts => ({
  id, spec: 1, title: `Ticket ${id}`, body: "", revision: 1, after: null, project: "proj_web", status: "ready", specialists: [], effort: null,
  pr: null, repository: "team/web", unmerged: null, tokens: null, tokensLeft: [], running: false, approved: true, result: null, run: null, ...over,
});
type RunPart = NonNullable<TicketFacts["run"]> & { thread?: string };
const run = (over: Partial<RunPart>) => ({ phase: "done", outcome: null, rounds: 0, since: null, bugs: null, thread: "thr_builder", reviewable: true, ...over }) as RunPart;
const done = (id: number, over: Part = {}) => ticket(id, { status: "done", pr: PR, unmerged: PR, run: run({ outcome: { kind: "pass", pr: 55 }, rounds: 2, since: at(17, 31) }), ...over });
const writing = (id: number, over: Part = {}) => ticket(id, { running: true, run: run({ phase: "implementing", since: at(18, 33) }), ...over });
const ended = (id: number, outcome: RunPart["outcome"], rounds = 0) => ticket(id, { result: "ended", run: run({ outcome, rounds }) });
const asking = (id: number) => ended(id, { kind: "changes", updated: false, reason: "Which date?", question: { text: "Which date?", context: "The spec names two." } });
const buggy = (id: number) => ended(id, { kind: "changes", updated: true }, 5);
const pull = (over: Partial<PullFact> = {}): PullFact => ({ url: PR, repository: "team/web", number: 55, project: "proj_web", state: "open",
  checks: "passing", failing: [], total: 4, conflict: false, fixFailed: false, fixTicket: null, changesRequested: false, mergedAt: null, ...over });
const session = { paused: false, halted: null, haltedAt: null, remaining: 1, queue: [2], message: "", anyway: false };

function spec(over: Partial<SpecFacts> = {}, page: Partial<Spec> = {}): Spec {
  const facts: SpecFacts = { strategy: "single", tickets: [ticket(1), ticket(2)], pulls: [pull()], approved: true, reworded: false, droppedAt: null, session: null, finalReview: null, ...over };
  return { id: 1, title: "Dashboard", thread: "thr_plan", manager: facts.session, state: specState(facts), pullForUser: pullForUser(facts), ticketForUser: ticketForUser(facts), pullRequests: facts.pulls.map(p => ({ ...p, comments: [] })), strategy: "single",
    reviewTurnedDown: facts.finalReview === "turnedDown", finalReview: null, unpublishedEvidence: [],
    approved: facts.approved, oldText: facts.reworded ? { title: "Dashboard", body: "Old" } : null, tickets: facts.tickets.map(t => ({ ...t, state: ticketState(facts, t) })), ...page } as unknown as Spec;
}
const buttons = (actions: { label: string; primary?: true }[]) => actions.map(a => a.primary ? `*${a.label}` : a.label).join(", ");
const awaiting = (id: number, over: Part = {}) => ({ ...buggy(id), syncNote: "Awaiting re-review", ...over });
const heading = ({ label, details }: ReturnType<typeof specHeading>) => [label, ...details].join(" · ");
const finished = [done(1), done(2)];

test("a spec's page says where it is and offers what can be done about it", () => {
  const thread = { do: "thread", thread: "thr_plan" };
  const rows = [
    [spec({ tickets: [], pulls: [] }), "Draft · S-1 · no tickets yet", [{ do: "thread", thread: "thr_plan", primary: true }]],
    [spec({ pulls: [] }), "Ready to run · S-1 · 0 of 2 done", [thread, { do: "run", primary: true }]],
    [spec({ pulls: [], approved: false }), "Needs you · S-1 · read and approve · 2 tickets", [thread, { do: "edit" }, { do: "approve", tickets: [1, 2], primary: true }]],
    [spec({ approved: false, reworded: true, tickets: [done(1), writing(2), ticket(3)] }), "Needs you · S-1 · 1 of 3 done · PR #55", [thread, { do: "continue", primary: true }]],
    [spec({ tickets: [done(1), ticket(2, { approved: false })] }), "Ready to run · S-1 · 1 of 2 done · PR #55", [thread, { do: "approve", tickets: [2], primary: true }]],
    [spec({ tickets: [ticket(1), ticket(2, { approved: false }), ticket(3, { approved: false })], pulls: [] }), "Ready to run · S-1 · 0 of 3 done", [thread, { do: "run" }, { do: "approve", tickets: [2, 3], primary: true }]],
    [spec({ tickets: [writing(1), ticket(2, { approved: false })], pulls: [] }), "Running · S-1 · 0 of 2 done", [thread, { do: "pause" }, { do: "approve", tickets: [2], primary: true }]],
    [spec({ tickets: [done(1), { ...buggy(2), approved: false }] }), "Stopped · S-1 · 1 of 2 done · PR #55", [thread, { do: "approve", tickets: [2], primary: true }]],
    [spec({ tickets: [done(1), writing(2)] }), "Running · S-1 · 1 of 2 done · PR #55", [thread, { do: "pause" }]],
    [spec({ tickets: [done(1), asking(2)] }), "Needs you · S-1 · 1 question · 1 of 2 done · PR #55", [{ do: "thread", thread: "thr_builder", primary: true }]],
    [spec({ tickets: [asking(1), writing(2)] }), "Needs you · S-1 · 1 question · 0 of 2 done · PR #55", [{ do: "pause" }, { do: "thread", thread: "thr_builder", primary: true }]],
    [spec({ tickets: [done(1), buggy(2)] }), "Stopped · S-1 · 1 of 2 done · PR #55", [thread, { do: "retry", primary: true }]],
    [spec({ tickets: [done(1), writing(2), ticket(3)], session: { ...session, paused: true, halted: "user" } }), "Paused · S-1 · 1 ticket still finishing · 1 of 3 done · PR #55", [thread, { do: "resume", primary: true }]],
    [spec({ tickets: finished, pulls: [pull({ state: "merged", mergedAt: at(9, 0) })] }), "Merged · S-1 · today · 2 tickets · PR #55", [thread, { do: "link", url: PR }]],
    [spec({ tickets: finished, finalReview: "running" }), "Final review · S-1 · 2 of 2 done · PR #55", [thread, { do: "stop" }]],
    [spec({ tickets: [done(1), writing(2, { finding: "T-2: Hides dropped specs" })] }), "Fixing · S-1 · 1 of 2 done · PR #55", [thread, { do: "pause" }]],
    [spec({ tickets: [done(1), writing(2)], pulls: [pull({ checks: "failing", failing: ["typecheck"], fixTicket: 2 })] }), "Fixing checks · S-1 · 1 of 2 done · PR #55", [thread, { do: "stop" }]],
    [spec({ tickets: [done(1), ticket(2, { tokens: { left: 18, resetsAt: null } })], session }), "Waiting for tokens · S-1 · 1 of 2 done · PR #55", [thread, { do: "pause" }, { do: "startAnyway" }]],
    // Started by hand and in line, so there is no run to continue.
    [spec({ tickets: [done(1), writing(2, { tokens: { left: 18, resetsAt: null }, heldByTokens: true })] }), "Waiting for tokens · S-1 · 1 of 2 done · PR #55", [thread, { do: "pause" }]],
    [spec({ tickets: finished, finalReview: "passed" }), "Ready to merge · S-1 · 2 of 2 done · PR #55", [thread, { do: "code" }, { do: "link", url: PR, primary: true }]],
    [spec({ tickets: [done(1), ticket(2)], droppedAt: at(9, 0) }), "Dropped · S-1 · today · 1 of 2 done", [thread, { do: "bringBack" }]],
    [spec({ tickets: finished, pulls: [pull({ state: "closed" })] }), "Needs you · S-1 · 2 of 2 done", [thread, { do: "link", url: PR, primary: true }]],
    [spec({ tickets: finished, finalReview: "passed", pulls: [pull({ changesRequested: true })] }), "Needs you · S-1 · changes requested on PR #55 · 2 of 2 done", [thread, { do: "link", url: PR }, { do: "fixComments", primary: true }]],
    [spec({ tickets: [done(1), writing(2)], pulls: [pull({ changesRequested: true })] }), "Needs you · S-1 · changes requested on PR #55 · 1 of 2 done", [thread, { do: "pause" }, { do: "link", url: PR }, { do: "fixComments", primary: true }]],
    [spec({ tickets: finished, finalReview: "turnedDown" }), "Needs you · S-1 · 2 of 2 done · PR #55", [thread, { do: "accept", primary: true }]],
    [spec({ tickets: finished, finalReview: { stopped: "Still had problems" } }), "Stopped · S-1 · 2 of 2 done · PR #55", [thread, { do: "finalReview", primary: true }]],
  ] as const;
  for (const [s, line, actions] of rows) {
    assert.equal(heading(specHeading(s, now)), line);
    assert.deepEqual(specActions(s).map(({ label, ...action }) => action), actions, line);
  }
});

test("a text that changed while its ticket asks something is approved from the spec and the ticket", () => {
  const edited = { ...asking(1), approved: false };
  const again = "*Continue with the new text";
  for (const [s, title] of [[spec({ tickets: [edited, ticket(2)] }), "T-1 “Ticket 1” changed after you approved it"], [spec({ approved: false, reworded: true, tickets: [asking(1), ticket(2)] }), "The spec changed"]] as const) {
    assert.equal(buttons(specActions(s)), s.approved ? "Answer, *Approve changes" : `Answer, ${again}`);
    assert.equal(buttons(ticketActions(s, s.tickets[0]!)), "Answer in chat, *Approve changes");
    assert.equal(specBanner(s, now)?.title, title);
    assert.match(ticketReason(s.tickets[0]!, null, s)!.text, /^The spec names two\. .*changed after you approved it/);
  }
});

test("the banner explains what Ting does with the whole spec", () => {
  const banner = (s: Spec) => { const b = specBanner(s, now); return b && [b.title, b.text, b.aside ?? b.action?.label]; };
  assert.deepEqual(banner(spec({ tickets: finished, finalReview: "running" }, { finalReview: { passed: false, startedAt: at(18, 39), report: null } })),
    ["Checking that the 2 tickets work together", "Looks for tickets that clash and parts of the spec nobody built.", "6 min"]);
  assert.deepEqual(banner(spec({ tickets: [done(1), writing(2, { finding: "T-2: Hides dropped specs\nSteps" })] }, { finalReview: { passed: false, startedAt: null, report: "## Problems" } })),
    ["Final review found 1 problem", "Hides dropped specs", "Read review"]);
  const failing = pull({ checks: "failing", failing: ["typecheck"], fixTicket: 2 });
  assert.deepEqual(banner(spec({ tickets: [done(1), writing(2)], pulls: [failing] })),
    ["1 of 4 checks failed on PR #55", "Typecheck failed. The agent is fixing it, then it’s reviewed again.", "See check"]);
  const ready = (over: Partial<PullFact>, passed: boolean, evidence: number[]) =>
    banner(spec({ tickets: finished, finalReview: "passed", pulls: [pull(over)] }, { finalReview: { passed, startedAt: null, report: null }, unpublishedEvidence: evidence }));
  assert.deepEqual(ready({}, true, [1, 2]), ["Final review passed. All 4 checks pass. No conflicts.", "Evidence for 2 tickets isn’t published yet.", "Look through and publish"]);
  assert.deepEqual(ready({ total: null }, false, []), ["No conflicts.", undefined, undefined]);
  assert.equal(banner(spec({ tickets: [done(1), writing(2)] })), null);
  assert.equal(banner(spec({ tickets: [asking(1)] })), null);
});

test("a merged spec shows its suggestion with both answers, and a dropped one its open pull request", () => {
  const merged = { tickets: finished, pulls: [pull({ state: "merged", mergedAt: at(9, 0) })] };
  const what = "Counts were wrong for empty lists. A test could catch it next time.";
  const b = specBanner(spec(merged, { suggestion: { times: 3, what } }), now)!;
  assert.deepEqual([b.title, b.text, buttons(b.choices!)], ["Reviews found the same bug 3 times", what, "No thanks, *Make it a ticket"]);
  assert.equal(specBanner(spec(merged, { suggestion: null }), now), null);
  const dropped = specBanner(spec({ tickets: [done(1), ticket(2)], droppedAt: at(9, 0) }), now)!;
  assert.deepEqual([dropped.title, dropped.action?.label], ["PR #55 is still open", "Open PR #55"]);
});

test("one ticket or the whole spec starts what is left, and a retry only what stopped with its run", () => {
  const ids = (s: Spec, ...how: [Parameters<typeof selection>[1], boolean]) => selection(s, ...how).map(t => t.id);
  const plan = spec({ tickets: [done(1), buggy(2), ticket(3, { after: 2 }), ticket(4), ticket(5, { status: "todo" }), asking(6)] });
  assert.deepEqual(ids(plan, "run", false), [2]);
  assert.deepEqual(ids(plan, "run", true), [2, 3, 4]);
  assert.deepEqual(ids(plan, "retry", true), [2]);
  assert.deepEqual(ids({ ...plan, manager: { ...session, queue: [3], limit: 3 } }, "retry", true), [2, 3]);
});

test("a button that starts work shows only when it has something to start", () => {
  const todo = ticket(2, { status: "todo" });
  const paused = { ...session, paused: true, halted: "user" as const };
  const waiting = spec({ tickets: [writing(1), ticket(2, { after: 1 }), ticket(3, { after: 2 })], session: paused });
  assert.equal(buttons(specActions(waiting)), "Open thread, *Resume");
  assert.deepEqual(selection(waiting, "resume", false).map(t => t.id), [2]);
  const nothing = "No ticket can start yet";
  const rows: [Spec, string, string | undefined][] = [
    [spec({ tickets: [ticket(1, { status: "todo" }), todo], pulls: [], approved: false }), "Open thread, Edit, *Approve", undefined],
    [spec({ tickets: [done(1), todo] }), "Open thread", nothing],
    [spec({ tickets: [todo, ticket(3, { after: 2 })], pulls: [] }), "Open thread", nothing],
    [spec({ tickets: [done(1), todo], session: paused }), "Open thread", nothing],
    [spec({ tickets: [writing(1), todo], session: paused }), "Open thread", undefined],
    [spec({ tickets: [done(1), ended(2, { kind: "changes", updated: true }, 5)].map((t, i) => i ? { ...t, status: "review" as const, pr: PR, syncNote: "Changes requested" } : t) }), "Open thread, *Open T-2", undefined],
  ];
  for (const [s, actions, title] of rows) assert.deepEqual([s.state.state, buttons(specActions(s)), specBanner(s, now)?.title], [s.state.state, actions, title]);

  const blocked = { ...session, paused: true, halted: "blocked" as const, message: "Waiting on prerequisites." };
  const other = ticket(4, { status: "todo" });
  const held = spec({ tickets: [done(1), other, todo, ticket(3, { after: 2 })], session: blocked });
  assert.equal(held.state.state, "Needs you");
  assert.equal(buttons(specActions(held)), "Open thread");
  assert.deepEqual(specBanner(held, now), { title: "Waiting on prerequisites.", text: "Open T-2 “Ticket 2” and choose Edit to make it ready.", action: undefined });
  const freed = spec({ tickets: [done(1), ticket(2), ticket(3, { after: 2 })], session: blocked });
  assert.equal(buttons(specActions(freed)), "Open thread, *Resume");
  assert.equal(specBanner(freed, now)?.text, undefined);
  assert.equal(specBanner(spec({ tickets: [done(1), writing(2)], session: blocked }), now)?.text, undefined);

  // A retry that could only wait for a ticket in To do starts nothing either.
  const stuck = ticket(1, { ...ended(1, { kind: "changes", updated: true }, 5), status: "review", pr: PR, syncNote: "Changes requested" });
  const stopped = { ...spec({ tickets: [stuck, todo, ticket(3, { after: 2 })] }), manager: { ...blocked, queue: [3], limit: 3 } };
  assert.equal(stopped.state.state, "Stopped");
  assert.equal(buttons(specActions(stopped)), "Open thread, *Open T-1");
});

test("a paused spec that waits for another repository's pull request names it and can be resumed", () => {
  const API = "https://github.com/team/api/pull/200";
  const waits = (over: Partial<PullFact>) => spec({ tickets: [done(1, { project: "proj_api", repository: "team/api", pr: API, unmerged: API }), ticket(2, { after: 1 })],
    pulls: [pull({ url: API, repository: "team/api", number: 200, ...over })], session: { ...session, paused: true, halted: "user" } });
  for (const [s, title, text] of [
    [waits({ checks: "pending" }), "T-2 “Ticket 2” waits for PR #200 to merge", "Choose Resume, and it starts after the merge."],
    [waits({ checks: "failing", failing: ["typecheck"] }), "1 of 4 checks failed on PR #200", "Typecheck failed. Choose Resume, and the agent fixes it."],
  ] as const) {
    assert.equal(s.state.state, "Paused");
    assert.equal(buttons(specActions(s)), "Open thread, *Resume");
    assert.deepEqual(selection(s, "resume", false).map(t => t.id), [2]);
    const banner = specBanner(s, now)!;
    assert.deepEqual([banner.title, banner.text], [title, text]);
  }
});

test("a spec without a planning thread starts one ticket at a time, and stops instead of pausing", () => {
  const alone = { thread: null };
  assert.deepEqual([true, false], [spec(), spec({}, alone)].map(choosesAmount));
  assert.equal(buttons(specActions(spec({ tickets: [writing(1), ticket(2)] }, alone))), "Stop");
});

test("a card names the next ticket only while the user picks what to run", () => {
  const lines = (s: Spec) => s.tickets.map(t => cardLine(s, t, now)?.text ?? null);
  assert.deepEqual(lines(spec({ tickets: [ticket(1), ticket(2), ticket(3, { after: 2 })], pulls: [] })), ["Next", null, "Waits for T-2 “Ticket 2”"]);
  assert.deepEqual(lines(spec({ tickets: [done(1), writing(2), ticket(3)] })), ["Today", "Writing code · 12 min", null]);
  assert.deepEqual(lines(spec({ tickets: finished, finalReview: "running" })), [null, null]);
  assert.deepEqual(lines(spec({ tickets: [done(1), writing(2, { finding: "T-2: Hides dropped specs" })] })), [null, "Fixing: hides dropped specs"]);
});

test("a ticket's page says where it is and offers what can be done about it", () => {
  const fixing = ticket(2, { running: true, run: run({ phase: "fixing", rounds: 2, bugs: 2 }) });
  const rows: [Part & { id: number }, string, string][] = [
    [ticket(2), "Ready · T-2 · next in line", "*Run"],
    [ticket(2, { after: 1 }), "Ready · T-2 · waits for T-1 “Ticket 1”", ""],
    [ticket(2, { status: "todo" }), "To do · T-2", "Edit, *Mark ready"],
    [ticket(2, { status: "todo", project: null }), "To do · T-2", "Edit"],
    [asking(2), "Needs you · T-2 · in To do", "*Answer in chat"],
    [writing(2), "Writing code · 12 min · T-2", "Open thread, Stop"],
    [fixing, "Fixing 2 bugs · review 2 of 5 · T-2", "Open thread, Stop"],
    [buggy(2), "Stopped · in Review · T-2", "Open thread, *Retry"],
    [done(2), "Done · in PR #55 · T-2", "Open thread, Open PR #55"],
  ];
  for (const [facts, line, actions] of rows) {
    const s = spec({ tickets: [writing(1), facts as TicketFacts] });
    const t = s.tickets[1]!;
    assert.deepEqual([heading(ticketHeading(s, t, now)), buttons(ticketActions(s, t))], [line, actions]);
  }
});

test("a ticket that waits for a new review offers that first, from its own page and from its spec", () => {
  const rows: [string, TicketFacts[], string, string][] = [
    ["code nobody reviewed", [done(1), awaiting(2)], "Open thread, *Re-review", "Open thread, *Re-review T-2"],
    ["code in a pull request", [done(1), awaiting(2, { status: "review", pr: PR })], "Open thread, Open PR #55, *Re-review", "Open thread, *Re-review T-2"],
    ["code whose builder's thread is archived", [done(1), awaiting(2, { status: "review", pr: PR, run: run({ outcome: { kind: "pass", pr: 55 }, rounds: 1, reviewable: false }) })], "Open thread, *Open PR #55", "Open thread, *Open T-2"],
    ["a review that was stopped", [done(1), { ...awaiting(2), run: run({ outcome: { kind: "stopped" }, rounds: 5 }) }], "Open thread, *Retry", "Open thread, *Retry"],
    ["a run that failed", [done(1), { ...awaiting(2), run: run({ outcome: { kind: "fail", reason: "The token expired" }, rounds: 2 }) }], "Open thread, *Retry", "Open thread, *Retry"],
    ["bugs after the last review", [done(1), buggy(2)], "Open thread, *Retry", "Open thread, *Retry"],
    ["code that can't be published before another ticket", [ticket(1), awaiting(2, { after: 1 })], "Open thread, *Open review", "Open thread, *Open T-2"],
  ];
  for (const [name, tickets, own, whole] of rows) {
    const s = spec({ tickets });
    assert.deepEqual([buttons(ticketActions(s, s.tickets[1]!)), buttons(specActions(s))], [own, whole], name);
  }
});

test("a spec offers the re-review its line names, also when an earlier ticket waits for a merge", () => {
  const s = spec({ strategy: "stacked", pulls: [], tickets: [ticket(1, { status: "review", pr: PR, syncNote: "Approved" }), awaiting(2, { project: "proj_api" })] });
  assert.equal(s.state.line, "T-2 “Ticket 2”: Awaiting re-review");
  assert.equal(buttons(specActions(s)), "Open thread, *Re-review T-2");
});

const round = (n: number, over: Partial<Run["rounds"][number]>) =>
  ({ round: n, threadId: "r", startedAt: at(17, 5), files: 7, finishedAt: at(17, 20), pass: false, findings: "## Bugs\n1. One\n2. Two", look: [], summary: null, confirmed: null, ...over });
const record = (over: Partial<Run>) => ({ queuedAt: at(17, 0), implementer: { threadId: "thr_builder", startedAt: at(17, 5) }, phase: "done", finishedAt: at(18, 40), outcome: null, latest: null, rounds: [], ...over }) as unknown as Run;
const events = (facts: TicketFacts, r: Run | null) => {
  const t = spec({ tickets: [facts] }).tickets[0]!;
  return ticketEvents(t, r, now).map(e => [e.at, e.text, e.tone]);
};

test("what happened to a ticket has one line per review, the newest first", () => {
  assert.deepEqual(events(ticket(1, { createdAt: at(16, 40) }), null), [["16:40", "Ticket written from the spec", undefined]]);
  assert.deepEqual(events(asking(1), record({ finishedAt: at(16, 52) })), [["16:52", "The agent stopped to ask you", "warning"], ["", "Ticket written from the spec", undefined]]);
  const latest = { seq: 1, done: ["Read the files"], message: { itemId: "m", text: "Adding tests for the tabs" }, commands: [] };
  assert.deepEqual(events(writing(1), record({ phase: "implementing", latest })), [["Now", "Adding tests for the tabs", "accent"], ["17:05", "Started", undefined]]);
  const fixing = ticket(1, { running: true, run: run({ phase: "fixing", rounds: 2, bugs: 2 }) });
  assert.deepEqual(events(fixing, record({ phase: "fixing", rounds: [round(1, { summary: "The count is wrong" }), round(2, { finishedAt: at(17, 28) })] })), [
    ["Now", "Fixing 2 bugs from review 2", "accent"], ["17:28", "Review 2 found 2 bugs", undefined], ["17:20", "Review 1: The count is wrong.", undefined], ["17:05", "Built", undefined]]);
  assert.deepEqual(events(done(1), record({ rounds: [round(1, { startedAt: at(17, 5, 29), finishedAt: at(17, 20, 29) }), round(2, { pass: true, findings: "", finishedAt: at(17, 31) })] })), [
    ["17:31", "Review 2 passed", "success"], ["29 Dec", "Review 1 found 2 bugs. Fixed.", undefined], ["29 Dec", "Built", undefined]]);
  assert.deepEqual(events(buggy(1), record({ rounds: [round(5, {})] })).slice(0, 1), [["18:40", "Stopped after review 5", "danger"]]);
});

test("work from before the final review is not read as the work that is left", () => {
  const facts = ticket(1, { finding: "T-1: Hides dropped specs\nSteps", oldRun: at(17, 0) });
  const found = events(facts, record({ rounds: [round(1, { pass: true, findings: "" })] }));
  assert.deepEqual(found.map(e => e[1]), ["The final review sent it back", "Review 1 passed", "Built"]);
  assert.deepEqual(ticketReason(spec({ tickets: [facts] }).tickets[0]!, null, spec()), { title: "The final review found a problem: hides dropped specs", text: "Steps" });
});

test("a checklist item is ticked only when a review confirmed that same item", () => {
  const checklist = ["Counts match", "Survives a reload"];
  assert.deepEqual(ticked(checklist, []), [false, false]);
  assert.deepEqual(ticked(checklist, [round(1, { confirmed: null, checklist })]), [false, false]);
  // The second review only looked at the fix.
  assert.deepEqual(ticked(checklist, [round(1, { confirmed: [1], checklist }), round(2, { confirmed: [], checklist })]), [true, false]);
  assert.deepEqual(ticked(["Counts match the list", "Survives a reload"], [round(1, { confirmed: [1, 2], checklist })]), [false, true]);
  assert.deepEqual(ticked(checklist, [round(1, { confirmed: [1, 2] })]), [false, false]);
});

test("a stopped ticket says why and that its code is kept", () => {
  const reason = (facts: TicketFacts, r: Run) => ticketReason(spec({ tickets: [facts] }).tickets[0]!, r, spec());
  const outcome = buggy(1).run!.outcome;
  assert.deepEqual(reason(buggy(1), record({ outcome, rounds: [round(5, { summary: "Each search takes 2 seconds." })] })),
    { title: "Still had bugs after 5 reviews", text: "Each search takes 2 seconds. The code is saved, and Retry continues from here." });
  assert.deepEqual(reason(asking(1), record({})), { title: "Which date?", text: "The spec names two." });
  assert.equal(reason(done(1), record({})), null);
});

test("a ticket counts its own files, and never shows zero for unknown", () => {
  const files = (facts: TicketFacts, r: Run | null, live: number | null) => { const f = ticketFiles(spec({ tickets: [facts] }).tickets[0]!, r, live); return f && [f.label, f.files]; };
  assert.deepEqual(files(writing(1), record({}), 4), ["Code so far", 4]);
  assert.equal(files(writing(1), record({}), 0), null);
  assert.deepEqual(files(done(1), record({ rounds: [round(1, {})] }), null), ["Code changes", 7]);
  assert.equal(files(ticket(1), null, null), null);
});

test("nothing that is not approved is offered to start", () => {
  const ids = (s: Spec) => selection(s, "run", true).map(t => t.id);
  const some = spec({ tickets: [ticket(1), ticket(2, { approved: false })] });
  assert.deepEqual(ids(some), [1]);
  assert.deepEqual(ids(spec({ approved: false })), []);
  assert.deepEqual([some.tickets[1]!, spec({ approved: false }).tickets[0]!].map((t, i) => buttons(ticketActions(i ? spec({ approved: false }) : some, t))), ["*Approve", "Edit"]);
  const stuck = spec({ tickets: [{ ...buggy(1), approved: false }] });
  const waits = spec({ tickets: [ticket(1), ticket(2, { after: 1, approved: false })] });
  assert.equal(buttons(ticketActions(waits, waits.tickets[1]!)), "*Approve");
  assert.equal(buttons(ticketActions(stuck, stuck.tickets[0]!)), "Open thread, *Approve");
});

test("a changed spec says what still runs, and continuing starts what its run had left", () => {
  const blocked = { ...session, paused: true, halted: "blocked" as const, message: "The spec changed.", queue: [2, 3, 4] };
  const tickets = [writing(1), ticket(2), ticket(3, { approved: false }), ticket(4, { status: "todo" })];
  const s = spec({ approved: false, reworded: true, tickets, session: blocked });
  assert.deepEqual(specBanner(s, now), { title: "The spec changed", text: "No new tickets start until you continue. 1 running ticket finishes with the old text.", action: { do: "changes", label: "See what changed" } });
  assert.deepEqual(goesOnWith(s, []).map(t => t.id), [2]);
  assert.deepEqual(goesOnWith(s, [3]).map(t => t.id), [2, 3]);
  // The user paused this one, so continuing with the text does not start it again.
  assert.deepEqual(goesOnWith(spec({ approved: false, reworded: true, tickets, session: { ...blocked, halted: "user" } }), []), []);
});

test("an open form notices only a change that saving would undo", () => {
  const opened = ticket(1, { body: "Mine" });
  assert.equal(clash(opened, { ...opened, revision: 2, syncNote: "Approved" }), false);
  assert.equal(clash(opened, { ...opened, revision: 2, specialists: [] }), false);
  for (const theirs of [{ title: "Theirs" }, { body: "Theirs" }, { project: null }, { after: 2 }, { status: "todo" }, { effort: "high" }, { specialists: ["a"] }] as Part[])
    assert.equal(clash(opened, { ...opened, revision: 2, ...theirs }), true, JSON.stringify(theirs));
  assert.equal(clash({ title: "A", body: "B", planningProject: null }, { title: "A", body: "C", planningProject: null }), true);
});

test("tokens left are for the tickets that would start, at each provider that would do the work", () => {
  const shown = (...all: Ticket["tokensLeft"][]) => tokensLeft(spec({ tickets: all.map((tokensLeft, i) => ticket(i + 1, { tokensLeft })) }).tickets);
  assert.equal(shown(), null);
  assert.equal(shown([], []), null); // Ting has not asked yet
  assert.deepEqual(shown([left(62)], [left(40)], [left(null)]), { text: "40% tokens left", tone: "secondary" });
  assert.equal(shown([left(20)])?.tone, "secondary");
  assert.deepEqual(shown([left(0)]), { text: "0% tokens left", tone: "warning" });
  assert.deepEqual(shown([left(null)]), { text: "Tokens left: unknown", tone: "secondary" });
  assert.deepEqual(shown([left(40), left(null, null, "OpenCode")], [left(62)]), { text: "Tokens left: Claude Code 40%, OpenCode unknown", tone: "secondary" });
  assert.deepEqual(shown([left(40), left(3, null, "Codex")]), { text: "Tokens left: Claude Code 40%, Codex 3%", tone: "warning" });
});

test("starting by hand asks first only when too few tokens are left", () => {
  const low = { left: 14, resetsAt: at(21, 0) };
  const ask = (canWait: boolean, ...parts: Part[]) => { const q = lowQuestion(spec({ tickets: parts.map((p, i) => ticket(i + 1, p)) }).tickets, canWait, now); return q && [q.title, q.text, q.wait]; };
  assert.deepEqual(ask(true, { tokens: low }), ["Start “Ticket 1” with 14% left?", "It may stop halfway and continue after 21:00. The code is kept.", "Wait until 21:00"]);
  assert.deepEqual(ask(true, { tokens: low }, { tokens: low }), ["Start 2 tickets with 14% left?", "They may stop halfway and continue after 21:00. The code is kept.", "Wait until 21:00"]);
  assert.deepEqual(ask(true, { tokens: { left: 14, resetsAt: null } })?.slice(1), ["It may stop halfway. The code is kept.", "Wait"]);
  assert.equal(ask(false, { tokens: low })?.[2], "Not now");
  assert.equal(ask(true, { tokens: null }), null);
  assert.equal(ask(true, { tokens: { left: 20, resetsAt: null } }), null);
  assert.equal(ask(true, { tokens: low, oldRun: "2026-12-30T10:00:00Z" }), null);
  // A run starts the one that can, and a ticket started on its own has to be able to.
  assert.equal(ask(true, { tokens: low }, { tokens: null }), null);
  assert.equal(ask(false, { tokens: low }, { tokens: null })?.[0], "Start “Ticket 1” with 14% left?");
});

test("a ticket's page offers to wait only when that starts a run and replaces none", () => {
  const free = spec();
  assert.equal(ticketCanWait(free, free.tickets[0]!), true);
  assert.equal(ticketCanWait({ ...free, thread: null }, free.tickets[0]!), false);
  const live = spec({ session });
  assert.equal(ticketCanWait(live, live.tickets[0]!), false);
});

test("the user chooses which comments to fix and where, and reads what that does", () => {
  const comment = (key: string, ticket: number | null, trusted = true) => ({ key, author: "robin", text: "Wrong count", trusted, ticket, waitsFor: null as number | null });
  const shown = { url: PR, tickets: [2, 1], comments: [comment("a", 1), comment("b", 2), comment("c", null, false)] };
  const to = (choices: [string, number | null][]) => chosenComments(shown, new Map(choices)).map(c => c.ticket);
  assert.deepEqual(to([]), [1, 2, null]);
  assert.deepEqual(to([["a", 2], ["b", null]]), [2, null, null]);
  // Someone without write access, and a ticket that can't take it anymore.
  assert.deepEqual(to([["c", 1], ["a", 9]]), [1, 2, null]);

  const s = spec({ tickets: finished, pulls: [pull({ changesRequested: true })] });
  const text = (choices: [string, number | null][], of = s) => fixText(of, chosenComments(shown, new Map(choices)));
  assert.match(text([]), /2 tickets back to Running.*then the whole spec does/);
  assert.match(text([["a", 2]]), /1 ticket back to Running/);
  assert.doesNotMatch(text([["b", null]], spec({ tickets: [done(1)] })), /whole spec/);
  assert.match(text([], spec({ tickets: [...finished, ticket(3)], session: { ...session, paused: true, halted: "user" } })), /back to Ready.*resume/);
  assert.doesNotMatch(text([["a", null], ["b", null]]), /back to/);

  // Its own ticket is being fixed, so the comment waits for that one unless the user decides otherwise.
  const busy = { url: PR, tickets: [2], comments: [{ ...comment("a", null), waitsFor: 1 }, comment("b", 2)] };
  const waits = (choices: [string, number | null][]) => chosenComments(busy, new Map(choices)).map(c => [c.ticket, c.waitsFor]);
  assert.deepEqual(waits([]), [[null, 1], [2, null]]);
  assert.deepEqual(waits([["a", 1]]), [[null, 1], [2, null]]);
  assert.deepEqual(waits([["a", 2]]), [[2, null], [2, null]]);
  assert.deepEqual(waits([["a", null]]), [[null, null], [2, null]]);
  assert.doesNotMatch(fixText(s, chosenComments(busy, new Map())), /back to/);
});

test("a ticket that was sent back says by whom until it starts again", () => {
  const first = (t: Ticket) => ticketEvents(t, null, now)[0]!.text;
  const back = (sentBackBy: "user" | "github") => ({ ...spec({ tickets: [ticket(1, { oldRun: "run 1" })] }).tickets[0]!, sentBackBy });
  assert.match(first(back("user")), /^You /);
  assert.match(first(back("github")), /GitHub/);
});

test("the notice that evidence is unpublished opens the list of the whole spec", () => {
  const s = spec({ tickets: finished, finalReview: "passed" }, { unpublishedEvidence: [2] });
  assert.deepEqual(specBanner(s, now)?.action, { do: "evidence", label: "Look through and publish" });
});

const evidence = (status: Evidence["status"], over: Partial<Evidence> = {}): Evidence => ({ mode: "automatic", status, message: "", pr: 55, repo: "team/web", ...over });
const preview = (...names: NonNullable<Evidence["preview"]>["files"][number]["name"][]) => ({ digest: "d", files: names.map(name => ({ name, content: "" })), report: {} }) as unknown as NonNullable<Evidence["preview"]>;

test("a ticket's evidence says its state and why there is nothing to look at", () => {
  const t = spec().tickets[0]!;
  const says = (e: Evidence) => [heading(evidenceHeading(t, e)), evidenceLabel(e).label, evidenceMissing(e)?.title ?? null];
  assert.deepEqual(says(evidence("ready")), ["Ready to publish · T-1 · only this ticket", "Ready to publish", null]);
  assert.deepEqual(says(evidence("published")), ["Published · in PR #55 · T-1", "Published", null]);
  assert.deepEqual(says(evidence("stale")), ["Out of date · T-1", "Out of date", "The code changed since this was captured"]);
  assert.deepEqual(says(evidence("empty")), ["No evidence yet · T-1", "Nothing to show", "The agent didn’t leave any"]);
  assert.equal(evidenceMissing(evidence("empty", { pr: undefined }))?.title, "No pull request yet");
  assert.equal(evidenceMissing(evidence("error", { message: "Invalid evidence.json." }))?.text, "Invalid evidence.json.");
  assert.equal(evidenceMissing(evidence("closed", { preview: preview() })), null);
  // Only evidence that is on the PR can stay there.
  assert.doesNotMatch(evidenceMissing(evidence("stale"))!.text, /stays on the PR/);
  assert.match(evidenceMissing(evidence("stale", { url: PR }))!.text, /stays on the PR/);
});

test("before publishing, the page names everything that goes to the PR", () => {
  const goes = (...names: Parameters<typeof preview>) => evidenceGoesTo({ ...evidence("ready"), preview: preview(...names) }).split(".")[0];
  assert.equal(goes("before.png", "after.png"), "2 screenshots and this text go to PR #55 in team/web");
  assert.equal(goes("after.png", "after.mp4", "demo.html"), "1 screenshot, 1 video, the demo and this text go to PR #55 in team/web");
  assert.equal(goes(), "This text goes to PR #55 in team/web");
});

test("publishing for a spec takes what is ready, and never what is out of date", () => {
  const s = spec({ tickets: [done(1), done(2), done(3), done(4)] });
  const entry = (ticket: number, status: Evidence["status"]) => ({ ticket, project: "proj_web", status, message: "", pr: 55, repo: "team/web", digest: status === "error" ? null : `d${ticket}` });
  const data = (...tickets: SpecEvidence["tickets"]): SpecEvidence => ({ nothing: 1, tickets });
  const none = new Map<number, string>();
  const ids = (rows: { ticket: number }[]) => rows.map(r => r.ticket);

  const rows = evidenceRows(s, data(entry(1, "ready"), entry(2, "ready"), entry(3, "stale"), entry(4, "published")), none);
  assert.deepEqual(rows.map(r => [r.title, r.note]), [["Ticket 1", "Before and after"], ["Ticket 2", "Before and after"], ["Ticket 3", "Out of date, code changed after"], ["Ticket 4", "Published"]]);
  assert.deepEqual(ids(chosenEvidence(rows, new Set())), [1, 2]);
  assert.deepEqual(ids(chosenEvidence(rows, new Set([1]))), [2]);
  assert.equal(heading(specEvidenceHeading(rows, 2)), "Ready to publish · 2 of 4 · PR #55");

  // One that failed stays chosen, so Publish tries it again.
  const after = evidenceRows(s, data(entry(1, "published"), entry(2, "ready")), new Map([[2, "GitHub is down"]]));
  assert.deepEqual(after.map(r => r.note), ["Published", "Couldn’t publish: GitHub is down"]);
  assert.deepEqual(ids(chosenEvidence(after, new Set())), [2]);

  assert.equal(heading(specEvidenceHeading(evidenceRows(s, data(entry(1, "published")), none), 0)), "Published · 1 ticket · PR #55");
  assert.equal(heading(specEvidenceHeading(evidenceRows(s, data(entry(3, "stale")), none), 0)), "Nothing to publish · PR #55");
  assert.equal(evidenceFooter(4, 4), "4 other tickets have nothing to show. Anyone who can open the PR can see what you publish.");
  assert.equal(evidenceFooter(1, 0), "1 ticket has nothing to show.");
});

test("a card shows where it can be dropped, and none while it waits for an answer", () => {
  const to = (t: TicketFacts, over: Partial<SpecFacts> = {}) => { const s = spec({ tickets: [t], ...over }); return dropOf(s, s.tickets[0]!)?.to ?? null; };
  assert.deepEqual([ticket(1, { status: "todo" }), ticket(1), ended(1, { kind: "stopped" }), writing(1), writing(1, { run: run({ phase: "reviewing", rounds: 1 }) }), done(1)].map(t => to(t)),
    ["Ready", "Running", "Running", "Ready", "Ready", "Running"]);
  assert.deepEqual([to(asking(1)), to(buggy(1)), to(done(1), { pulls: [pull({ state: "merged" })] })], [null, null, null]);
});

test("comments from people who can't hold up a spec are shown without asking the user for anything", () => {
  const facts = { tickets: finished, finalReview: "passed" as const };
  const s = spec(facts), [p] = s.pullRequests;
  assert.equal(commentedPull(s), undefined);
  const commented = { ...s, pullRequests: [{ ...p!, comments: ["a"] }] };
  assert.equal(commentedPull(commented)?.number, 55);
  assert.equal(commentedPull({ ...commented, state: { state: "Dropped", line: "Dropped" } }), undefined);
  assert.equal(buttons(specActions(commented)), buttons(specActions(s)));
});

const phoneButtons = ({ bar, more }: ReturnType<typeof phoneSpecActions>) => `${buttons(bar)} | ${buttons(more)}`;

test("a phone has at most two buttons at the bottom of a spec, and the rest in its menu", () => {
  const rows = [
    [spec({ tickets: [done(1), writing(2)] }), "Running · 1 of 2 done · PR #55", ["thread", "pause"], []],
    [spec({ pulls: [] }), "Ready to run · 0 of 2 done", ["thread", "run"], []],
    [spec({ tickets: finished, finalReview: "passed" }), "Ready to merge · 2 of 2 done", ["thread", "link"], []],
    [spec({ tickets: finished, finalReview: "running" }), "Final review · 2 of 2 done · PR #55", ["thread", "stop"], []],
    [spec({ pulls: [], approved: false }), "Needs you · read and approve · 2 tickets", ["thread", "approve"], []],
    [spec({ tickets: [writing(1), ticket(2, { approved: false })], pulls: [] }), "Running · 0 of 2 done", ["thread", "approve"], ["pause"]],
    [spec({ tickets: [asking(1), writing(2)] }), "Needs you · 1 question · 0 of 2 done · PR #55", ["pause", "view"], []],
  ] as const;
  for (const [s, title, bar, more] of rows) {
    assert.equal(heading(phoneSpecHeading(s, now)), title);
    const actions = phoneSpecActions(s);
    assert.deepEqual(actions.bar.map(a => a.do), bar, title);
    assert.deepEqual(actions.more.map(a => a.do), more, title);
  }
});

test("a question is answered on its ticket's page on a phone, unless the text changed since it was asked", () => {
  const s = spec({ tickets: [done(1), asking(2)] });
  const answer = phoneSpecActions(s).bar.at(-1)!;
  assert.ok(answer.do === "view" && answer.ticket === 2);
  assert.equal(canAnswer(s, s.tickets[1]), true);
  assert.equal(phoneButtons(phoneTicketActions(s, s.tickets[1], false)), "Open thread, *Answer | ");
  assert.equal(heading(phoneTicketHeading(s, s.tickets[1], now)), "Needs you · T-2");

  const changed = spec({ tickets: [{ ...asking(1), approved: false }] });
  assert.equal(canAnswer(changed, changed.tickets[0]), false);
  const dropped = spec({ tickets: [asking(1)], droppedAt: at(9, 0) });
  assert.equal(canAnswer(dropped, dropped.tickets[0]), false);
  assert.equal(canAnswer(s, s.tickets[0]), false);
});

test("a finished ticket can be sent back from the bottom of a phone", () => {
  const s = spec({ tickets: finished, finalReview: "passed" });
  assert.equal(buttons(phoneTicketActions(s, s.tickets[0], true).bar), "Open thread, Request changes");
});

test("a spec's line on a phone is its question, or that it can be merged", () => {
  assert.equal(phoneSpecLine(spec({ tickets: [done(1), asking(2)] }), "T-2 asks a question"), "Which date?");
  assert.equal(phoneSpecLine(spec({ tickets: [asking(1), asking(2)] }), "2 questions"), "2 questions");
  assert.equal(phoneSpecLine(spec({ tickets: finished, finalReview: "passed" }), "Ready"), "All checks pass · PR #55");
  assert.equal(phoneSpecLine(spec({ tickets: finished, finalReview: "passed", pulls: [pull({ total: null })] }), "PR #55 is ready to merge"), "PR #55 is ready to merge");
  assert.equal(phoneSpecLine(spec({ tickets: [writing(1)] }), "Building T-1 “Ticket 1”"), "Building “Ticket 1”");
});

test("a phone lists the steps with what runs first and what is done folded", () => {
  const steps = phoneSteps(spec({ tickets: [done(1), ticket(2), writing(3), ticket(4, { status: "todo" })] }));
  assert.deepEqual(steps.map(s => [s.name, s.tickets.map(t => t.id), s.folded]),
    [["Running", [3], false], ["Ready", [2], false], ["To do", [4], false], ["Done", [1], true]]);
});

test("tokens left on a phone say until when, for the ticket with the least left", () => {
  const { tickets } = spec({ tickets: [ticket(1, { tokensLeft: [left(62, at(21, 0))] }), ticket(2, { tokensLeft: [left(80, at(23, 0))] })] });
  assert.equal(tokensLeftUntil(tickets, now)?.text, "62% tokens left until 21:00");
  assert.equal(tokensLeftUntil(spec({ tickets: [ticket(1, { tokensLeft: [left(62)] })] }).tickets, now)?.text, "62% tokens left");
  assert.equal(tokensLeftUntil(spec({ tickets: [ticket(1, { tokensLeft: [left(62, at(21, 0)), left(80, at(23, 0), "Codex")] })] }).tickets, now)?.text, "Tokens left: Claude Code 62%, Codex 80%");
  assert.equal(tokensLeftUntil(spec().tickets, now), null);
});

test("a confirmation that evidence shows made-up data counts only for what was chosen then", () => {
  const row = (ticket: number, digest: string) => ({ ticket, digest }) as Parameters<typeof evidenceAsked>[0][number];
  const confirmed = evidenceAsked([row(1, "a"), row(2, "b")]);
  assert.equal(evidenceAsked([row(1, "a"), row(2, "b")]), confirmed);
  assert.notEqual(evidenceAsked([row(1, "a")]), confirmed);
  assert.notEqual(evidenceAsked([row(1, "a"), row(2, "newer")]), confirmed);
});
