import assert from "node:assert/strict";
import { test } from "node:test";
import { applyEvent, applyImplementerEvents, queuedRecord, type RunEvent } from "../../run-record.ts";
import { effortText, modelsInUse, reviewModels, elapsed, liveCommand, reviewSummary, runNote, runSteps, picked, runsOnSpec, unconfirmed, usedEffort, type Run } from "../../ui/run.ts";

const T0 = Date.parse("2026-12-10T10:00:00Z");
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();

const GITHUB = { ticket: "25", spec: null };
const MARKDOWN = { ticket: "09", spec: "billing" };

function run(events: [number, RunEvent][], interrupted = false, t: { ticket: string; spec: string | null } = GITHUB): Run {
  const r = events.reduce((rec, [min, e]) => applyEvent(rec, e, at(min)), queuedRecord("proj_a", t, null, at(0)));
  return { ...r, interrupted };
}

const reasoning = { implementer: "medium", reviewer: "high" };
const states = (r: Run, now: number) => runSteps(r, reasoning, 2, T0 + now * 60_000).map((s) => `${s.state}${s.aside ? ` ${s.aside}` : ""}`);

test("elapsed shows the largest whole unit", () => {
  assert.equal(elapsed(at(0), T0 + 45_000), "45s");
  assert.equal(elapsed(at(0), T0 + 6 * 60_000), "6m");
  assert.equal(elapsed(at(0), T0 + 125 * 60_000), "2h");
});

test("an implementing run: row note and steps as in design B6", () => {
  const r = run([
    [0, { type: "started" }],
    [0, { type: "implementer", threadId: "impl" }],
  ]);
  assert.equal(runNote(r, T0 + 6 * 60_000), "implementing · 6m");
  assert.deepEqual(states(r, 6), ["done", "active 6m", "todo up to 2 rounds", "todo"]);
});

test("a run in review round 1 notes the round and its time", () => {
  const r = run([
    [0, { type: "started" }],
    [0, { type: "implementer", threadId: "impl" }],
    [0, { type: "base", commit: "a3f9c21d0e" }],
    [8, { type: "worktree", branch: "bb/x" }],
    [8, { type: "review-started", round: 1, threadId: "r1", files: 3 }],
  ]);
  assert.equal(runNote(r, T0 + 10 * 60_000), "review round 1 · 2m");
  assert.deepEqual(states(r, 10), ["done a3f9c21", "done", "active round 1 of 2", "todo"]);
});

test("legacy review failures show findings and preserve the original rounds", () => {
  const r = run([
    [0, { type: "started" }],
    [0, { type: "implementer", threadId: "impl" }],
    [8, { type: "review-started", round: 1, threadId: "r1", files: 4 }],
    [9, { type: "review", round: 1, pass: false, findings: "Counts closed tickets.", look: [] }],
    [9, { type: "fixing" }],
    [14, { type: "review-started", round: 2, threadId: "r2", files: 5 }],
    [15, { type: "review", round: 2, pass: false, findings: "Polls every second.", look: [] }],
    [15, { type: "done", outcome: { kind: "fail", reason: "review failed after 2 rounds" } }],
  ]);
  assert.equal(runNote(r), null);
  assert.deepEqual(reviewSummary(r, 2, null), {
    tone: "findings",
    title: "Changes requested",
    detail: "Continue in the implementation thread to address the findings.",
  });
  assert.deepEqual(states(r, 20), ["done", "done", "findings round 2 of 2", "todo"]);
});

test("a run the plugin lost on reload says so and has no row note", () => {
  const r = run([[0, { type: "started" }]], true);
  assert.equal(runNote(r), null);
  assert.equal(reviewSummary(r, 2, null)?.tone, "quiet");
  assert.deepEqual(states(r, 1), ["failed", "todo", "todo up to 2 rounds", "todo"]);
});

test("a run that fails before any review says why", () => {
  const r = run([
    [0, { type: "started" }],
    [0, { type: "implementer", threadId: "impl" }],
    [1, { type: "done", outcome: { kind: "fail", reason: "thread impl ended in status error" } }],
  ]);
  assert.deepEqual(reviewSummary(r, 2, null), {
    tone: "fail",
    title: "Run interrupted · thread impl ended in status error",
    detail: "Nothing was pushed. The issue is labelled needs-human.",
  });
});

test("a passed run's summary follows the PR's current state", () => {
  const r = run([
    [0, { type: "started" }],
    [0, { type: "implementer", threadId: "impl" }],
    [1, { type: "review-started", round: 1, threadId: "rev", files: 2 }],
    [2, { type: "review", round: 1, pass: true, findings: "", look: [] }],
    [3, { type: "done", outcome: { kind: "pass", pr: 10 } }],
  ]);
  const text = (pr: Parameters<typeof reviewSummary>[2]) => reviewSummary(r, 2, pr)?.title;
  assert.equal(text({ number: 10, state: "open" }), "Approved in round 1. PR #10 is open for you.");
  assert.equal(text({ number: 10, state: "merged" }), "Approved in round 1. PR #10 was merged.");
  assert.equal(text({ number: 10, state: "closed" }), "Approved in round 1. PR #10 was closed without merging.");
  assert.equal(text({ number: 11, state: "open" }), "Approved in round 1. PR #10 was opened.");
});

test("the live line names the running command and, for tests, how many passed so far", () => {
  const started = run([[0, { type: "started" }]]);
  const ev = (seq: number, type: string, data: unknown) => ({ seq, type, data });
  let r: Run = { ...applyImplementerEvents(started, [ev(1, "item/started", { item: { type: "commandExecution", id: "c1", command: "npm test" } })]), interrupted: false };
  assert.equal(liveCommand(r), "running npm test", "no count until output streams: Claude Code sends none while a command runs");
  r = { ...applyImplementerEvents(r, [ev(2, "item/commandExecution/outputDelta", { itemId: "c1", delta: "✔ a\n".repeat(14) })]), interrupted: false };
  assert.equal(liveCommand(r), "running npm test · 14 passed so far");
  const ls = { ...applyImplementerEvents(started, [ev(1, "item/started", { item: { type: "commandExecution", id: "c2", command: "ls" } })]), interrupted: false };
  assert.equal(liveCommand(ls), "running ls");
  assert.equal(liveCommand(started), null);
});

test("a markdown run's summary says nothing about labels: Ting writes nothing to the ticket", () => {
  const failed = run(
    [
      [0, { type: "started" }],
      [1, { type: "done", outcome: { kind: "fail", reason: "thread impl ended in status error" } }],
    ],
    false,
    MARKDOWN,
  );
  assert.equal(reviewSummary(failed, 2, null)?.detail, "Nothing was pushed.");
  const lost = run([[0, { type: "started" }]], true, MARKDOWN);
  assert.doesNotMatch(reviewSummary(lost, 2, null)?.title ?? "", /label/);
});

test("a spec's runs: GitHub issues by number, markdown tickets only within their own spec", () => {
  const all = [run([], false, GITHUB), run([], false, MARKDOWN), run([], false, { ticket: "09", spec: "search" })];
  assert.deepEqual([...runsOnSpec(all, null).keys()], ["25"]);
  const billing = runsOnSpec(all, "billing");
  assert.deepEqual([...billing.keys()], ["09"]);
  assert.equal(billing.get("09")?.spec, "billing");
});

test("a failed run marked resolved says so, quietly, instead of the failure", () => {
  const failed = run(
    [
      [0, { type: "started" }],
      [1, { type: "done", outcome: { kind: "fail", reason: "review failed after 2 rounds" } }],
    ],
    false,
    MARKDOWN,
  );
  assert.deepEqual(reviewSummary({ ...failed, resolvedAt: at(30) }, 2, null), { tone: "quiet", title: "Marked resolved: the work landed outside this run." });
});

test("a lost bb request does not claim that review failed or nothing reached the shared PR", () => {
  const r = run([[1, { type: "done", outcome: { kind: "fail", reason: "BB request timed out after 75 seconds." } }]], false, { spec: "S-3", ticket: "T-6" });
  const summary = reviewSummary(r, 2, null);
  assert.equal(summary?.tone, "quiet");
  assert.match(summary?.detail ?? "", /worker thread and the Code tab/);
});

test("Done keeps the findings as history without claiming approval", () => {
  const record = run([[3, { type: "done", outcome: { kind: "changes", updated: true } }]], false, { spec: "S-3", ticket: "T-5" });
  assert.match(reviewSummary(record, 2, null)?.detail ?? "", /follow-up commits/);
  assert.equal(reviewSummary(record, 2, null, true)?.title, "Ticket marked done");
  const legacy = { ...record, outcome: { kind: "fail" as const, reason: "review failed after 2 rounds" } };
  assert.equal(reviewSummary(legacy, 2, null, true)?.title, "Ticket marked done");
});

test("a run shows the effort it used, and before that the one it will use", () => {
  const queued = run([]);
  assert.equal(usedEffort(queued, "max", "medium"), "max");
  assert.equal(usedEffort(queued, null, "medium"), "medium");
  const built = run([[0, { type: "effort", effort: "low" }], [0, { type: "implementer", threadId: "impl" }]]);
  assert.equal(usedEffort(built, "max", "medium"), "low");
  // From before Ting kept it, when every ticket followed the setting.
  assert.equal(usedEffort(run([[0, { type: "implementer", threadId: "impl" }]]), "max", "medium"), "medium");
});

const providers = [{ id: "claude-code", name: "Claude Code", needsFullAccess: false }, { id: "codex", name: "Codex", needsFullAccess: false },
  { id: "acp-opencode", name: "OpenCode", needsFullAccess: true }, { id: "pi", name: "Pi", needsFullAccess: true }];
const choice = (model: string, reasoningLevel: string, serviceTier?: string) => ({ providerId: "claude-code" as const, model, reasoningLevel, ...(serviceTier && { serviceTier }) });

test("a ticket shows the effort it will use, and the last run's when that differs", () => {
  const setting = choice("big", "medium"), high = choice("big", "high");
  const own = (effort: "low" | "max" | null) => ({ effort });
  const built = run([[0, { type: "effort", effort: "low" }], [0, { type: "implementer", threadId: "impl" }]]);
  assert.equal(effortText(own(null), null, setting, null), "medium, from the setting");
  assert.equal(effortText(own(null), high, setting, null), "high, from the spec");
  assert.equal(effortText(own("max"), high, setting, null), "max");
  assert.equal(effortText(own("low"), null, setting, built), "low");
  assert.equal(effortText(own("max"), null, setting, built), "max · last run used low");
  assert.equal(effortText(own(null), null, setting, built), "medium, from the setting · last run used low");
});

test("a builder that goes on keeps its effort when another model is chosen for the spec", () => {
  const setting = choice("big", "medium"), small = choice("small", "high");
  const built = run([[0, { type: "effort", effort: "high" }], [0, { type: "implementer", threadId: "impl", startedWith: small }]]);
  assert.equal(effortText({ effort: null }, choice("tiny", "max"), setting, built), "high, kept from the last run");
  assert.equal(effortText({ effort: null }, null, setting, built), "high, kept from the last run");
  assert.equal(effortText({ effort: null }, choice("small", "max"), setting, built), "max, from the spec · last run used high");
  assert.equal(effortText({ effort: "low" }, choice("tiny", "max"), setting, built), "low · last run used high");
  // A ticket that was sent back after its run starts with a new builder.
  assert.equal(effortText({ effort: null, oldRun: built.queuedAt }, choice("tiny", "max"), setting, built), "max, from the spec · last run used high");
});

test("a spec shows who leads, builds and reviews it, and follows the settings where the user chose nothing", () => {
  const settings = { builder: choice("big", "medium"), reviewer: choice("big", "high"), providers: [...providers, { id: "claude-code", name: "Claude Code", needsFullAccess: false }] };
  const none = { thread: null, boss: null, builder: null, reviewer: null };
  const workers = ["Builder: Claude Code, big, medium", "Reviewer: Claude Code, big, high"];
  assert.deepEqual(modelsInUse(none, settings), ["Boss: Claude Code, default model", ...workers]);
  const open = { ...choice("big", "medium"), providerId: "acp-opencode", fullAccess: true as const }, gpt = { ...choice("gpt", "high", "fast"), providerId: "codex" };
  assert.deepEqual(modelsInUse({ ...none, boss: gpt, builder: open, reviewer: gpt }, settings),
    ["Boss: Codex, gpt, high, fast", "Builder: OpenCode, big, medium, Full access", "Reviewer: Codex, gpt, high, fast"]);
  // It has got a sandbox since, and Ting uses it.
  const sandboxed = { ...settings, providers: [{ id: "acp-opencode", name: "OpenCode", needsFullAccess: false }] };
  assert.equal(modelsInUse({ ...none, builder: open }, sandboxed)[1], "Builder: OpenCode, big, medium");
  // With a thread it is what that thread has now, whatever was chosen before.
  const led = { ...none, thread: "thr_1", boss: gpt };
  assert.equal(modelsInUse(led, settings, { providerId: "acp-opencode", choice: open })[0], "Boss: OpenCode, big, medium, Full access");
  assert.equal(modelsInUse(led, settings, { providerId: "codex", choice: null })[0], "Boss: Codex");
  assert.deepEqual(modelsInUse(led, settings), workers);
});

test("full access is confirmed for one provider, and asked again for another", () => {
  const open = { ...choice("big", "medium"), providerId: "acp-opencode" }, confirmed = { ...open, fullAccess: true as const };
  assert.deepEqual([null, choice("big", "high"), { ...open, providerId: "codex" }, confirmed].map(c => unconfirmed(c, providers)), [null, null, null, null]);
  assert.equal(unconfirmed(open, providers), "OpenCode");
  assert.equal(unconfirmed(picked(confirmed, { ...open, model: "small" }), providers), null);
  assert.equal(unconfirmed(picked(confirmed, { ...open, providerId: "pi" }), providers), "Pi");
  assert.equal("fullAccess" in picked(confirmed, choice("big", "high")), false);
  assert.equal(unconfirmed(picked(picked(confirmed, choice("big", "high")), open), providers), "OpenCode");
});

test("run details name the models that did the work, and nothing for a run from before Ting kept them", () => {
  const review = (round: number, startedWith?: ReturnType<typeof choice>) => ({ type: "review-started" as const, round, threadId: `rev${round}`, files: 1, ...(startedWith && { startedWith }) });
  const labels = (r: Run) => runSteps(r, { implementer: "low", reviewer: "high" }, 5).slice(1, 3).map(s => s.label);
  const old = run([[0, { type: "implementer", threadId: "impl" }], [1, review(1)]]);
  assert.deepEqual([labels(old), reviewModels(old)], [["Implementer · low", "Reviewer · high · read only"], []]);
  const changed = run([[0, { type: "implementer", threadId: "impl", startedWith: choice("small", "low") }], [1, review(1, choice("big", "high"))], [2, review(2, choice("tiny", "medium"))]]);
  assert.deepEqual(labels(changed), ["Implementer · small · low", "Reviewer · tiny · medium · read only"]);
  assert.deepEqual(reviewModels(changed), ["Review 1: big, high", "Review 2: tiny, medium"]);
});
