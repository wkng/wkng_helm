import { test } from "node:test";
import { evidenceRules } from "../prompts.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { principlesFile } from "../principles.ts";
import { runView, trackerConfig } from "../rpc.ts";
import { interfaceCheck, type SpecialistConfig, type WorkerSkills } from "../execution-skills.ts";
import {
  githubTracker,
  boardTracker,
  parseVerdict,
  runTing,
  runIssue,
  selectIssues,
  type Candidate,
  type TingConfig,
  type TingDeps,
  type GitHubClient,
  type MarkdownTicket,
  type PendingPublication,
  unavailableSkill,
} from "../ting.ts";
import { applyEvent, interfaceReview, queuedRecord, runLabel, type RunEvent, type RunRecord, type RunTicket } from "../run-record.ts";
import { WorkerEnded } from "../worker-status.ts";
import { FinalReviewRefused, refuseOwnAgentConfig } from "../final-review.ts";
import { createGitHub, isTrusted } from "../github.ts";

const cfg: TingConfig = {
  effort: "medium",
  maxIssues: 3,
  baseBranch: "main",
  implementerTimeoutMs: 1,
  fixTimeoutMs: 1,
  reviewerTimeoutMs: 1,
};

type FakeOpts = {
  /** The skills of the worker for each stage. */
  builder?: WorkerSkills;
  reviewer?: WorkerSkills;
  candidates?: Candidate[];
  blockers?: Record<number, number>;
  subIssues?: Record<number, number>;
  verdicts?: string[];
  branch?: string;
  reviewerDirty?: boolean;
  changedFiles?: string[];
  agentConfig?: string[];
  cleanAfterNudges?: number;
  onWait?: (threadId: string) => void;
  /** Run markdown tickets: this one, read from the project's tracker. */
  markdown?: MarkdownTicket;
  /** Branches that exist on GitHub. */
  branches?: string[];
  /** Open PRs by head branch. */
  openPrs?: Record<string, { sha?: string; number: number; base: string; body: string }>;
};

function fake(opts: FakeOpts = {}) {
  const calls: string[] = [];
  const events: string[] = [];
  const prompts: string[] = [];
  /** The effort of everything the implementer was asked, in order. */
  const efforts: (string | undefined)[] = [];
  const prs: { head: string; base: string; title: string; body: string }[] = [];
  const edits: { pr: number; body: string }[] = [];
  const bases: string[] = [];
  const verdicts = [...(opts.verdicts ?? ["VERDICT: PASS"])];
  let spawned = 0;
  let nudges = 0;
  const reviewerIds = new Set<string>();
  const github: GitHubClient = {
      listAfkIssues: async () => opts.candidates ?? [{ number: 1, title: "One", labels: ["afk"] }],
      openBlockerCount: async (n) => opts.blockers?.[n] ?? 0,
      openSubIssueCount: async (n) => opts.subIssues?.[n] ?? 0,
      getIssue: async (n) => ({ number: n, title: `Issue ${n}`, body: "body", comments: [] }),
      addLabel: async (n, l) => void calls.push(`label+ #${n} ${l}`),
      removeLabel: async (n, l) => void calls.push(`label- #${n} ${l}`),
      comment: async (n) => void calls.push(`comment #${n}`),
      openPullRequest: async (pr) => {
        calls.push(`pr ${pr.head}`);
        prs.push(pr);
        return 99;
      },
      findOpenPullRequest: async (head) => opts.openPrs?.[head] ?? null,
      editPullRequestBody: async (pr, body) => void edits.push({ pr, body }),
      branchExists: async (branch) => (opts.branches ?? []).includes(branch),
      contains: async () => false,
      parentIssue: async () => null,
  };
  const md = opts.markdown;
  const deps: TingDeps = {
    checkout: async () => "/checkout",
    principles: async () => null,
    landed: async () => null,
    log: () => {},
    record: (t, e) => void events.push(`${runLabel(t)} ${e.type}${"round" in e ? ` ${e.round}` : ""}${e.type === "done" ? ` ${e.outcome.kind}` : ""}`),
    tracker: md ? boardTracker(async () => md) : githubTracker(github),
    pulls: github,
    agents: {
      spawnImplementer: async (ticket, prompt, effort, from) => {
        efforts.push(effort);
        prompts.push(prompt(opts.builder));
        calls.push(`spawn impl ${ticket.title} from ${from}`);
        return { threadId: `impl-${++spawned}`, base: `base-of-${from}`, startedWith: { providerId: "claude-code", model: "builder-model", reasoningLevel: effort }, skills: opts.builder };
      },
      spawnReviewer: async (ticket, implementerId, base, round, prompt) => {
        prompts.push(prompt(opts.reviewer));
        calls.push(`spawn review r${round} from ${base} under ${implementerId}`);
        const id = `rev-${++spawned}`;
        reviewerIds.add(id);
        return { threadId: id, startedWith: { providerId: "claude-code", model: `reviewer-model-${round}`, reasoningLevel: "high" }, skills: opts.reviewer };
      },
      waitIdle: async (id) => opts.onWait?.(id),
      waitReport: async (id) => {
        opts.onWait?.(id);
        const output = await deps.agents.output(id);
        return /(?:VERDICT|UNAVAILABLE): /.test(output) ? output : null;
      },
      send: async (id, text, effort) => {
        efforts.push(effort);
        if (text.startsWith("Your working tree")) nudges++;
        calls.push(`send ${id}`);
      },
      output: async (id) => (reviewerIds.has(id) ? (verdicts.shift() ?? "VERDICT: FAIL") : "summary"),
      workspace: async (id) =>
        reviewerIds.has(id)
          ? { path: `/wt/${id}`, branch: `rev-branch-${id}` }
          : { path: `/wt/${id}`, branch: opts.branch ?? "bb/feature" },
      evidenceProblem: async () => null,
      archive: async (id) => void calls.push(`archive ${id}`),
      stop: async (id) => void calls.push(`stop ${id}`),
    },
    git: {
      fetchParent: async () => assert.fail("unexpected fetch"),
      requireAncestor: async () => assert.fail("unexpected ancestry check"),
      isAncestor: async () => true,
      isClean: async (path) =>
        path.includes("rev-") ? !opts.reviewerDirty : nudges >= (opts.cleanAfterNudges ?? 0),
      head: async () => "abc123",
      commitsAhead: async (_path, base) => (bases.push(base), 1),
      changedFiles: async (_path, base) => (bases.push(base), opts.changedFiles ?? ["src/a.ts"]),
      changedLines: async () => 100,
      unmergedAgentConfig: async () => opts.agentConfig ?? [],
      push: async (_path, _commit, branch) => void calls.push(`push ${branch}`),
    },
  };
  return { deps, github, calls, events, prompts, efforts, prs, edits, bases };
}

const using = (skill: string, ...specialists: string[]): WorkerSkills => ({ skill, specialists, interfaceSkill: INTERFACE_SKILL });
const one: RunTicket = { ticket: "1", spec: null };
const live = () => new AbortController().signal;

test("parseVerdict reads the last line, tolerating markdown bold", () => {
  assert.equal(parseVerdict("1. bug\nVERDICT: PASS").pass, true);
  assert.equal(parseVerdict("1. bug\n**VERDICT: FAIL**\n").pass, false);
  assert.equal(parseVerdict("1. bug\nVERDICT: FAIL").findings, "1. bug");
  assert.deepEqual(parseVerdict("Which date?\nVERDICT: DECIDE"), { pass: false, decision: true, early: false, findings: "Which date?", look: [], summary: null, confirmed: null });
  assert.deepEqual(parseVerdict("tsc fails\n**VERDICT: FAIL EARLY**"), { pass: false, decision: false, early: true, findings: "tsc fails", look: [], summary: null, confirmed: null });
  const missing = parseVerdict("looks good to me");
  assert.equal(missing.pass, false);
  assert.match(missing.findings, /no verdict/);
});

test("parseVerdict reads the reviewer's Where to look lines beside the verdict, apart from the findings", () => {
  const out = [
    "1. tickets.ts:42 drops the blocked state.",
    "",
    "**WHERE TO LOOK:**",
    "- `bb-plugin-wkng-ting/tickets.ts:42` — New ticket state shape. Every view reads it.",
    "2. git.ts:118 - Diff now paged by file.",
    "server.ts:301 – Path must stay inside the worktree.",
    "not a location line",
    "VERDICT: FAIL",
  ].join("\n");
  const v = parseVerdict(out);
  assert.equal(v.findings, "1. tickets.ts:42 drops the blocked state.");
  assert.deepEqual(v.look, [
    { path: "bb-plugin-wkng-ting/tickets.ts", line: 42, note: "New ticket state shape. Every view reads it." },
    { path: "git.ts", line: 118, note: "Diff now paged by file." },
    { path: "server.ts", line: 301, note: "Path must stay inside the worktree." },
  ]);
});

test("parseVerdict keeps at most 5 Where to look lines, and none without the heading", () => {
  const lines = Array.from({ length: 7 }, (_, i) => `a.ts:${i + 1} — note ${i + 1}`);
  assert.equal(parseVerdict(["Where to look:", ...lines, "VERDICT: PASS"].join("\n")).look.length, 5);
  assert.deepEqual(parseVerdict("1. a.ts:3 — bug\nVERDICT: PASS").look, []);
  assert.deepEqual(parseVerdict("no verdict here").look, []);
});

test("selectIssues skips claimed, blocked and parent issues and never exceeds 3", async () => {
  const candidates: Candidate[] = [
    { number: 1, title: "", labels: ["afk", "in-progress"] },
    { number: 2, title: "", labels: ["afk", "needs-human"] },
    { number: 3, title: "", labels: ["afk", "blocked"] },
    { number: 4, title: "", labels: ["afk"] },
    { number: 5, title: "", labels: ["afk"] },
    { number: 6, title: "", labels: ["afk"] },
    { number: 7, title: "", labels: ["afk"] },
    { number: 8, title: "", labels: ["afk"] },
    { number: 9, title: "", labels: ["afk"] },
  ];
  const { github } = fake({ candidates, blockers: { 4: 1 }, subIssues: { 5: 2 } });
  const picked = await selectIssues(github, 10);
  assert.deepEqual(picked.map((c) => c.number), [6, 7, 8]);
  assert.deepEqual((await selectIssues(github, 10, 7)).map((c) => c.number), [7]);
  assert.deepEqual(await selectIssues(github, 10, 4), []);
});

test("pass on first review: pushes the branch, opens a PR, never merges", async () => {
  const { deps, calls, prs } = fake();
  const result = await runIssue(deps, cfg, one, live());
  assert.deepEqual(result, { id: one, outcome: "pass", pr: 99, rounds: 1 });
  assert.equal(prs[0]?.title, "Issue 1");
  assert.match(prs[0]!.body, /^Closes #1$/m);
  assert.ok(calls.includes("push bb/feature"));
  assert.ok(calls.includes("pr bb/feature"));
  assert.ok(calls.includes("label+ #1 in-progress"));
  assert.ok(calls.includes("label- #1 in-progress"));
  assert.ok(calls.includes("label- #1 afk"), "a PR exists, so the next run must not pick the issue again");
  assert.ok(!calls.some((c) => c.includes("needs-human")));
  assert.ok(calls.includes("spawn review r1 from bb/feature under impl-1"));
});

test("fail then pass: findings go to the same implementer, each review is a fresh thread", async () => {
  const { deps, calls } = fake({ verdicts: ["1. broken\nVERDICT: FAIL", "VERDICT: PASS"] });
  const result = await runIssue(deps, cfg, one, live());
  assert.equal(result.outcome, "pass");
  assert.equal(result.rounds, 2);
  assert.equal(calls.filter((c) => c.startsWith("spawn impl")).length, 1);
  assert.deepEqual(calls.filter((c) => c.startsWith("spawn review")), [
    "spawn review r1 from bb/feature under impl-1",
    "spawn review r2 from bb/feature under impl-1",
  ]);
  assert.ok(calls.includes("send impl-1"));
});

test("five findings rounds: labels needs-human, comments, and never pushes", async () => {
  const { deps, calls } = fake({ verdicts: Array(5).fill("VERDICT: FAIL") });
  const result = await runIssue(deps, cfg, one, live());
  assert.equal(result.outcome, "changes");
  assert.equal(calls.filter(c => c === "send impl-1").length, 5);
  assert.equal(result.rounds, 5);
  assert.equal(calls.filter((c) => c.startsWith("spawn review")).length, 5);
  assert.ok(calls.includes("label+ #1 needs-human"));
  assert.ok(calls.includes("comment #1"));
  assert.ok(!calls.some((c) => c.startsWith("push") || c.startsWith("pr ")));
});

test("a reviewer that changes files has its PASS discarded", async () => {
  const { deps, calls } = fake({ reviewerDirty: true, verdicts: ["VERDICT: PASS", "VERDICT: PASS"] });
  const result = await runIssue(deps, cfg, one, live());
  assert.equal(result.outcome, "fail");
  assert.ok(!calls.some((c) => c.startsWith("push")));
});

test("never pushes main even when the review passes", async () => {
  const { deps, calls } = fake({ branch: "main" });
  const result = await runIssue(deps, cfg, one, live());
  assert.equal(result.outcome, "fail");
  assert.ok(!calls.some((c) => c.startsWith("push")));
});

test("infrastructure definitions use normal review and publication without deployment", async () => {
  const { deps, calls, prompts } = fake({ changedFiles: ["infra/main.tf", "infra/variables.tf", "infra/.env.example"] });
  const result = await runIssue(deps, cfg, one, live());
  assert.equal(result.outcome, "pass");
  assert.ok(calls.some(c => c.startsWith("spawn review")));
  assert.ok(calls.some(c => c.startsWith("push")));
  for (const prompt of prompts) {
    assert.match(prompt, /Infrastructure code/);
    assert.match(prompt, /explicit human approval/);
    assert.match(prompt, /Terraform state/);
  }
});

test("Terraform state and backups fail before any review", async () => {
  for (const file of ["infra/terraform.tfstate.backup", "envs/prod/terraform.tfstate", "TEST.TFSTATE"]) {
    const { deps, calls } = fake({ changedFiles: ["src/a.ts", file] });
    const result = await runIssue(deps, cfg, one, live());
    assert.equal(result.outcome, "fail");
    assert.ok(!calls.some((c) => c.startsWith("spawn review")));
  }
});

test("uncommitted work gets one nudge, then fails", async () => {
  const fixed = fake({ cleanAfterNudges: 1 });
  assert.equal((await runIssue(fixed.deps, cfg, one, live())).outcome, "pass");
  const stuck = fake({ cleanAfterNudges: 5 });
  const result = await runIssue(stuck.deps, cfg, one, live());
  assert.equal(result.outcome, "fail");
  assert.match(result.outcome === "fail" ? result.reason : "", /no clean commits/);
});

test("stop: aborting mid-run stops threads and releases the issue without needs-human", async () => {
  const controller = new AbortController();
  const { deps, calls } = fake({
    onWait: () => {
      controller.abort();
      throw new Error("aborted");
    },
  });
  const result = await runIssue(deps, cfg, one, controller.signal);
  assert.equal(result.outcome, "stopped");
  assert.ok(calls.includes("stop impl-1"));
  assert.ok(calls.includes("label- #1 in-progress"));
  assert.ok(!calls.some((c) => c.includes("needs-human")));
});

test("runTing handles at most 3 issues", async () => {
  const candidates = [1, 2, 3, 4, 5].map((n) => ({ number: n, title: "", labels: ["afk"] }));
  const { deps, calls } = fake({ candidates, verdicts: Array(5).fill("VERDICT: PASS") });
  const results = await runTing(deps, fake({ candidates }).github, { ...cfg, maxIssues: 99 }, live());
  assert.equal(results.length, 3);
  assert.equal(calls.filter((c) => c.startsWith("spawn impl")).length, 3);
});

test("an issue that an outsider wrote never reaches an agent, and neither do an outsider's comments", async t => {
  let author = "NONE";
  t.mock.method(globalThis, "fetch", async (url: string) => Response.json(url.includes("/comments")
    ? [{ body: "From the team", author_association: "MEMBER" }, { body: "From outside", author_association: "NONE" }]
    : { number: 7, title: "Export", body: "Do this", labels: [], author_association: author }));
  const github = createGitHub("o/r", "token", live());
  await assert.rejects(github.getIssue(7), /not written by a repository collaborator/);
  author = "OWNER";
  assert.deepEqual((await github.getIssue(7)).comments, ["From the team"]);
});

test("only collaborators' issue text is trusted", () => {
  for (const a of ["OWNER", "MEMBER", "COLLABORATOR"]) assert.equal(isTrusted(a), true);
  for (const a of ["CONTRIBUTOR", "FIRST_TIMER", "NONE", undefined]) assert.equal(isTrusted(a), false);
});

test("a run reports its steps in order, ending in its outcome", async () => {
  const { deps, events } = fake({ verdicts: ["1. broken\nVERDICT: FAIL", "VERDICT: PASS"] });
  await runIssue(deps, cfg, one, live());
  assert.deepEqual(events, [
    "#1 started",
    "#1 effort",
    "#1 implementer",
    "#1 worktree",
    "#1 review-started 1",
    "#1 review 1",
    "#1 fixing",
    "#1 effort",
    "#1 review-started 2",
    "#1 review 2",
    "#1 pushing",
    "#1 done pass",
  ]);
});

test("findings end in a changes outcome; a retry's notes reach the implementer", async () => {
  const { deps, events, prompts } = fake({ verdicts: ["VERDICT: FAIL", "VERDICT: FAIL"] });
  await runIssue(deps, cfg, one, live(), { notes: "Reuse the 60s refresh. Don't poll." });
  assert.equal(events.at(-1), "#1 done changes");
  assert.match(prompts[0]!, /Reuse the 60s refresh\. Don't poll\./);
});

const mdTicket: MarkdownTicket = {
  kind: "markdown",
  spec: "bulk-export",
  ticket: "09",
  title: "Export as CSV",
  text: "# 09: Export as CSV\n\nStatus: ready-for-agent\n\n## What to build\n\nA CSV button.",
  path: ".scratch/bulk-export/issues/09-export-csv.md",
  specPath: ".scratch/bulk-export/spec.md",
  specText: "# Bulk export\n\n## Problem\n\nUsers copy rows by hand.",
};
const md: RunTicket = { ticket: "09", spec: "bulk-export" };
const trackerWrites = (calls: string[]) => calls.filter((c) => c.startsWith("label") || c.startsWith("comment"));

test("a markdown ticket that passes opens a PR titled by the ticket, naming its file, closing no issue, and writes nothing to a tracker", async () => {
  const { deps, calls, prs, events } = fake({ markdown: mdTicket });
  const result = await runIssue(deps, cfg, md, live());
  assert.deepEqual(result, { id: md, outcome: "pass", pr: 99, rounds: 1 });
  assert.deepEqual(trackerWrites(calls), []);
  assert.equal(prs[0]?.title, "Export as CSV");
  assert.ok(prs[0]!.body.includes(".scratch/bulk-export/issues/09-export-csv.md"));
  assert.doesNotMatch(prs[0]!.body, /Closes #/);
  assert.equal(events[0], "bulk-export/09 started");
  assert.equal(events.at(-1), "bulk-export/09 done pass");
});

test("a markdown ticket that fails or is stopped writes nothing to a tracker; the run record is its state", async () => {
  const failed = fake({ markdown: mdTicket, verdicts: ["VERDICT: FAIL", "VERDICT: FAIL"] });
  assert.equal((await runIssue(failed.deps, cfg, md, live())).outcome, "changes");
  assert.deepEqual(trackerWrites(failed.calls), []);
  assert.equal(failed.events.at(-1), "bulk-export/09 done changes");

  const controller = new AbortController();
  const stopped = fake({ markdown: mdTicket, onWait: () => { controller.abort(); throw new Error("aborted"); } });
  assert.equal((await runIssue(stopped.deps, cfg, md, controller.signal)).outcome, "stopped");
  assert.deepEqual(trackerWrites(stopped.calls), []);
});

test("a markdown ticket's implementer gets its whole file, its spec's path and text, and closes it by committing Status: resolved", async () => {
  const { deps, prompts } = fake({ markdown: mdTicket });
  await runIssue(deps, cfg, md, live());
  const [impl, review] = prompts;
  assert.ok(impl!.includes(mdTicket.text));
  assert.ok(impl!.includes(mdTicket.specPath));
  assert.ok(impl!.includes(mdTicket.specText!), "the spec may not be pushed, so its text is inlined");
  assert.match(impl!, /`Status:` line of `\.scratch\/bulk-export\/issues\/09-export-csv\.md` to `resolved`/);
  assert.match(impl!, /references bulk-export\/09/);
  assert.doesNotMatch(impl!, /#\d/);
  assert.ok(review!.includes(mdTicket.text));
});

test("stopping an aborted GitHub run can still release its in-progress label", async (t) => {
  const controller = new AbortController();
  const tracker = githubTracker(createGitHub("o/r", "token", controller.signal));
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    init.signal?.throwIfAborted();
    requests.push(`${init.method} ${new URL(url).pathname}`);
    return new Response(null, { status: 204 });
  });
  controller.abort();
  await tracker.stopped(one);
  assert.deepEqual(requests, ["DELETE /repos/o/r/issues/1/labels/in-progress"]);
});

const specPr = { base: "main", branch: "ting/spec-7", title: "Bulk export" };

test("one PR per spec: a spec's first ticket starts from main, pushes the spec branch and opens the spec's PR", async () => {
  const { deps, calls, prs, prompts } = fake();
  const result = await runIssue(deps, cfg, one, live(), { specPr });
  assert.deepEqual(result, { id: one, outcome: "pass", pr: 99, rounds: 1 });
  assert.ok(calls.includes("spawn impl Issue 1 from main"));
  assert.ok(calls.includes("push ting/spec-7"));
  assert.ok(!calls.includes("push bb/feature"));
  assert.equal(prs[0]?.head, "ting/spec-7");
  assert.equal(prs[0]?.title, "Bulk export");
  assert.match(prs[0]!.body, /^## #1: Issue 1$/m);
  assert.match(prs[0]!.body, /^Closes #1$/m);
  assert.match(prompts[1]!, /git --no-pager diff base-of-main\.\.\.HEAD/);
});

test("one PR per spec: a later ticket starts from the spec branch, is checked against where it started, and adds to the open PR", async () => {
  const { deps, calls, prs, edits, bases, prompts } = fake({
    branches: ["ting/spec-7"],
    openPrs: { "ting/spec-7": { number: 41, base: "main", body: "intro\n\n## #1: Issue 1\n\nCloses #1\n" } },
  });
  const two: RunTicket = { ticket: "2", spec: null };
  const result = await runIssue(deps, cfg, two, live(), { specPr });
  assert.deepEqual(result, { id: two, outcome: "pass", pr: 41, rounds: 1 });
  assert.ok(calls.includes("spawn impl Issue 2 from ting/spec-7"));
  assert.ok(calls.includes("push ting/spec-7"));
  assert.deepEqual(prs, []);
  assert.equal(edits[0]?.pr, 41);
  assert.match(edits[0]!.body, /^Closes #1$/m, "earlier tickets stay in the body");
  assert.match(edits[0]!.body, /^Closes #2$/m);
  assert.deepEqual([...new Set(bases)], ["base-of-ting/spec-7"], "the spec's earlier commits are not this ticket's");
  assert.match(prompts[1]!, /Commits below `base-of-ting\/spec-7` are not part of this change/);
});

test("one PR per spec: a markdown ticket's section names its file and closes no issue", async () => {
  const { deps, prs } = fake({ markdown: mdTicket });
  await runIssue(deps, cfg, md, live(), { specPr });
  assert.match(prs[0]!.body, /^## bulk-export\/09: Export as CSV$/m);
  assert.ok(prs[0]!.body.includes(".scratch/bulk-export/issues/09-export-csv.md"));
  assert.doesNotMatch(prs[0]!.body, /Closes #/);
});

test("markdown spec PR starts from and targets the tracker's base branch", async () => {
  const { deps, calls, prs } = fake({ markdown: mdTicket });
  await runIssue(deps, cfg, md, live(), { specPr: { ...specPr, base: "feat/drop-agentcore" } });
  assert.ok(calls.includes("spawn impl Export as CSV from feat/drop-agentcore"), calls.join(", "));
  assert.equal(prs[0]?.base, "feat/drop-agentcore");
  assert.equal(prs[0]?.head, specPr.branch);
});

test("later markdown tickets build on the shared head and keep the feature PR", async () => {
  const base = "feat/drop-agentcore";
  const { deps, calls, edits, prs } = fake({
    markdown: mdTicket, branches: [specPr.branch],
    openPrs: { [specPr.branch]: { number: 42, base, body: "First ticket" } },
  });
  await runIssue(deps, cfg, md, live(), { specPr: { ...specPr, base } });
  assert.ok(calls.includes("spawn impl Export as CSV from ting/spec-7"));
  assert.equal(edits[0]?.pr, 42);
  assert.deepEqual(prs, []);
});

test("a missing or misdirected markdown spec PR stops the run before implementation", async () => {
  for (const openPrs of [undefined, { [specPr.branch]: { number: 42, base: "main", body: "" } }]) {
    const { deps, calls } = fake({ markdown: mdTicket, branches: [specPr.branch], openPrs });
    const result = await runIssue(deps, cfg, md, live(), { specPr: { ...specPr, base: "feat/drop-agentcore" } });
    assert.equal(result.outcome, "fail");
    assert.deepEqual(calls, []);
  }
});

test("a GitHub ticket never builds on a spec branch that has no open PR", async () => {
  const { deps, calls } = fake({ branches: [specPr.branch] });
  const result = await runIssue(deps, cfg, one, live(), { specPr });
  assert.equal(result.outcome, "fail");
  assert.ok(!calls.some((c) => c.startsWith("spawn impl")), calls.join(", "));
});

test("a spec PR retargeted to main during review receives no push", async () => {
  const base = "feat/drop-agentcore";
  const { deps, calls } = fake({ markdown: mdTicket, branches: [specPr.branch] });
  let first = true;
  deps.pulls.findOpenPullRequest = async () => {
    const pr = { number: 42, base: first ? base : "main", body: "" };
    first = false;
    return pr;
  };
  const result = await runIssue(deps, cfg, md, live(), { specPr: { ...specPr, base } });
  assert.equal(result.outcome, "fail");
  assert.ok(calls.some(c => c.startsWith("spawn review")));
  assert.ok(!calls.some(c => c.startsWith("push")));
});

test("GitHub reports whether a branch has a commit, and an unknown commit or branch as not", async (t) => {
  const answers: Record<string, Response> = {
    identical: Response.json({ status: "identical" }), ahead: Response.json({ status: "ahead" }),
    diverged: Response.json({ status: "diverged" }), behind: Response.json({ status: "behind" }),
    unknown: new Response("Not Found", { status: 404 }), down: new Response("busy", { status: 502 }),
  };
  t.mock.method(globalThis, "fetch", async (url: string) => answers[/compare\/(\w+)\.\.\.ting%2Fspec-7/.exec(url)![1]!]!);
  const github = createGitHub("o/r", "token", live());
  for (const commit of ["identical", "ahead", "diverged", "behind", "unknown"])
    assert.equal(await github.contains("ting/spec-7", commit), ["identical", "ahead"].includes(commit), commit);
  await assert.rejects(github.contains("ting/spec-7", "down"), /502/);
});

test("GitHub receives and returns the spec PR base", async (t) => {
  const github = createGitHub("o/r", "token", live());
  const base = "feat/drop-agentcore";
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    if (init.method === "POST") {
      assert.equal(JSON.parse(String(init.body)).base, base);
      return Response.json({ number: 42 });
    }
    return Response.json([{ number: 42, body: null, head: { sha: "tip" }, base: { ref: base } }]);
  });
  await github.openPullRequest({ head: specPr.branch, base, title: specPr.title, body: "" });
  assert.equal((await github.findOpenPullRequest(specPr.branch))?.base, base);
});

const managed = {
  branch: "bb/export", base: "dev", title: "Export",
  managed: { number: 42, expected: "base-of-bb/export", threadId: "thr_spec" },
};
const draftPr = { number: 42, base: "dev", body: "Planning", sha: managed.managed.expected };

test("a reviewed markdown ticket advances only its registered draft PR from the expected tip", async () => {
  const { deps, calls, edits, prs } = fake({ markdown: mdTicket, branches: [managed.branch], openPrs: { [managed.branch]: draftPr } });
  const pushes: unknown[] = [];
  deps.git.push = async (_path, commit, branch, expected) => { pushes.push({ commit, branch, expected }); };
  const result = await runIssue(deps, cfg, md, live(), { specPr: managed });
  assert.equal(result.outcome, "pass");
  assert.ok(calls.includes("spawn impl Export as CSV from bb/export"));
  assert.deepEqual(pushes, [{ commit: "abc123", branch: "bb/export", expected: "base-of-bb/export" }]);
  assert.equal(edits[0].pr, 42);
  assert.match(edits[0].body, /Planning[\s\S]*bulk-export\/09/);
  assert.equal(prs.length, 0);
});

test("remote movement before or during review and PR replacement block a managed push", async () => {
  for (const [before, after] of [
    [{ ...draftPr, sha: "moved" }, draftPr],
    [draftPr, { ...draftPr, sha: "moved" }],
    [{ ...draftPr, number: 44 }, draftPr],
    [draftPr, null],
  ] as const) {
    const { deps, calls } = fake({ markdown: mdTicket, branches: [managed.branch] });
    let checked = false;
    deps.pulls.findOpenPullRequest = async () => {
      if (checked) return after;
      checked = true;
      return before;
    };
    const result = await runIssue(deps, cfg, md, live(), { specPr: managed });
    assert.ok(result.outcome === "fail");
    assert.match(result.reason, /moved|PR #42/);
    assert.ok(!calls.some(c => c.startsWith("push")));
  }
});

test("the spec thread gets one line after landing, including a skipped worktree update, or after failure", async () => {
  for (const fail of [false, true]) {
    const { deps } = fake({ markdown: mdTicket, openPrs: { [managed.branch]: draftPr } });
    const messages: string[] = [];
    deps.agents.send = async (id, text) => { if (id === "thr_spec") messages.push(text); };
    deps.landed = async (id, commit) => {
      assert.equal(id, "thr_spec");
      assert.equal(commit, "abc123");
      return "Skipped worktree update because it has uncommitted edits.";
    };
    if (fail) deps.tracker.getTicket = async () => { throw new Error("Missing file\ncontext"); };
    await runIssue(deps, cfg, md, live(), { specPr: managed });
    assert.deepEqual(messages, [fail ? "09 failed: Missing file" : "09 merged at abc123. Skipped worktree update because it has uncommitted edits."]);
  }
});

test("stopping a spec during review stops both workers without waking the parent", async () => {
  const controller = new AbortController();
  const { deps, calls } = fake({
    markdown: mdTicket, openPrs: { [managed.branch]: draftPr },
    onWait(id) { if (id.startsWith("rev-")) controller.abort("spec-stopped"); },
  });
  const result = await runIssue(deps, cfg, md, controller.signal, { specPr: managed });
  assert.equal(result.outcome, "stopped");
  assert.deepEqual(calls.filter(c => c.startsWith("stop ")).sort(), ["stop impl-1", "stop rev-2"]);
  assert.ok(calls.indexOf("archive rev-2") > calls.indexOf("stop rev-2"));
  assert.ok(!calls.some(c => c.startsWith("push ") || c === "send thr_spec"));
});

test("Ting reviews code and opens a spec PR without a tracker file or GitHub issue", async () => {
  const { deps, prs, calls } = fake();
  const ticket = { kind: "ting" as const, spec: "S-1", ticket: "T-3", title: "Native", text: "Build", specText: "Design" };
  deps.tracker = boardTracker(async () => ticket);
  const result = await runIssue(deps, cfg, ticket, live(), { specPr: { branch: "ting/spec-abc", base: "dev", title: "Shared" } });
  assert.equal(result.outcome, "pass");
  assert.equal(prs[0].head, "ting/spec-abc");
  assert.match(prs[0].body, /T-3/);
  assert.doesNotMatch(prs[0].body, /undefined|Status: resolved|Closes #/);
  assert.ok(!calls.some(c => c.startsWith("label")));
});

test("a shared ticket never publishes changes to a legacy scratch tracker", async () => {
  const { deps, prs, calls } = fake({ changedFiles: [".scratch/other/issues/01-build.md"] });
  const ticket = { kind: "ting" as const, spec: "S-4", ticket: "T-9", title: "Native", text: "Build", specText: "Design" };
  deps.tracker = boardTracker(async () => ticket);
  const result = await runIssue(deps, cfg, ticket, live(), { specPr: { branch: "ting/spec-abc", base: "dev", title: "Shared" } });
  assert.equal(result.outcome, "fail");
  assert.equal(prs.length, 0);
  assert.ok(!calls.some(c => c.startsWith("push ")));
});

test("the first ticket uses the planning draft and stops if that PR closed or was replaced", async () => {
  for (const number of [null, 11, 12]) {
    const { deps, calls, prs, edits } = fake({
      openPrs: number ? { [specPr.branch]: { number, base: "main", body: "Planning docs" } } : {},
    });
    const result = await runIssue(deps, cfg, one, live(), { specPr: { ...specPr, planningPr: 11 } });
    assert.equal(result.outcome, number === 11 ? "pass" : "fail");
    assert.equal(calls.some(c => c.startsWith("spawn impl")), number === 11);
    assert.equal(prs.length, 0);
    if (number === 11) {
      assert.ok(calls.includes("spawn impl Issue 1 from ting/spec-7"));
      assert.equal(edits[0]?.pr, 11);
      assert.match(edits[0]!.body, /^Planning docs/);
    }
  }
});

test("a later ticket builds on the latest linked PR commit and guards that tip when pushing", async () => {
  const branch = "bb/plan-s3";
  const sha = "base-of-" + branch;
  const { deps, edits, prs } = fake({ openPrs: { [branch]: { number: 84, base: "main", body: "Ticket one", sha } } });
  const pushes: unknown[] = [];
  deps.git.push = async (_path, commit, head, expected) => { pushes.push({ commit, head, expected }); };
  const result = await runIssue(deps, cfg, one, live(), { specPr: { ...specPr, branch, planningPr: 84 } });
  assert.equal(result.outcome, "pass");
  assert.deepEqual(pushes, [{ commit: "abc123", head: branch, expected: sha }]);
  assert.equal(prs.length, 0);
  assert.equal(edits[0].pr, 84);
  assert.match(edits[0].body, /^Ticket one/);
});

test("a stacked run publishes the reviewed ticket to a new branch and resumes after opening its PR failed", async t => {
  const { ticketStack } = await import("../stack.ts");
  const { deps, calls, prs, edits } = fake();
  const ticket = { kind: "ting" as const, spec: "S-1", ticket: "T-2", title: "Export", text: "Build", specText: "Design" };
  deps.tracker = boardTracker(async () => ticket);
  const branch = "ting/spec-abc-t2";
  const base = "ting/spec-abc-t1";
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const path = url.split("/repos/o/r")[1];
    if (path === "/pulls/98") return Response.json({ state: "open", base: { ref: "main" },
      head: { ref: base, sha: "parent", repo: { full_name: "o/r" } } });
    assert.equal(path, "/git/ref/heads/" + branch);
    return Response.json({ object: { sha: "abc123" } });
  });
  let saved: Parameters<typeof ticketStack>[0]["saved"] = null;
  const stack = () => ticketStack({ branch, trunk: "main", layers: [{ number: 98, branch: base }], saved },
    "o/r", "token", p => { saved = { ...p, repository: "o/r" }; });
  const run = () => runIssue(deps, cfg, ticket, live(), { specPr: { branch, title: "Export", base: "main", stack: stack() } });
  const open = deps.pulls.openPullRequest;
  deps.pulls.openPullRequest = async () => { throw Error("busy"); };
  assert.equal((await run()).outcome, "fail");
  assert.ok(calls.includes("spawn impl Export from " + base));
  deps.pulls.openPullRequest = open;
  assert.equal((await run()).outcome, "pass");
  assert.equal(prs[0].head, branch);
  assert.equal(prs[0].base, base);
  assert.match(prs[0].body, /T-2/);
  assert.equal(calls.filter(c => c.startsWith("spawn impl")).length, 1);
  assert.equal(calls.filter(c => c.startsWith("push ")).length, 1);
  assert.equal(edits.length, 0);
  assert.equal(prs.length, 1);
});

test("a sibling publication requires a verified merge and fresh review before the guarded push", async () => {
  for (const outcome of ["pass", "conflict", "review-failed"]) {
    const { deps, calls, events, edits, prompts } = fake({ verdicts: ["VERDICT: PASS",
      outcome === "review-failed" ? "VERDICT: FAIL" : "VERDICT: PASS", "VERDICT: FAIL"] });
    const ticket = { kind: "ting" as const, spec: "S-3", ticket: "T-7", title: "Parallel", text: "", specText: "" };
    deps.tracker = boardTracker(async () => ticket);
    let tip = "abc123";
    const next = { ...specPr, planningPr: 84 };
    const merged = "c".repeat(40);
    const parent = "b".repeat(40);
    deps.reservePublication = async () => {
      deps.pulls.findOpenPullRequest = async () => ({ number: 84, base: "main", sha: parent, body: "Sibling" });
      return next;
    };
    deps.git.fetchParent = async (_path, branch, expected, base) => {
      assert.deepEqual([branch, expected, base], [next.branch, parent, "base-of-main"]);
    };
    deps.agents.send = async (_, message) => {
      if (message.includes("git merge --no-edit " + parent) && outcome !== "conflict") tip = merged;
    };
    deps.git.head = async () => tip;
    deps.git.requireAncestor = async (_, ancestor, head) => {
      if (head !== merged || ![parent, "abc123"].includes(ancestor)) throw Error("unresolved conflict");
    };
    deps.git.push = async (_, commit, head, expected) => {
      assert.deepEqual([commit, head, expected], [merged, specPr.branch, parent]);
      calls.push("published");
    };
    const result = await runIssue(deps, cfg, ticket, live(), { specPr });
    assert.equal(result.outcome, outcome === "pass" ? "pass" : outcome === "review-failed" ? "changes" : "fail");
    assert.equal(calls.includes("published"), outcome === "pass");
    assert.ok(events.includes("S-3/T-7 reconciling"));
    if (outcome === "pass") {
      assert.equal(result.rounds, 2);
      assert.ok(prompts.at(-1)!.includes(`git --no-pager diff ${parent}...HEAD`), "a full review of the merged change");
      assert.match(edits[0].body, /^Sibling/);
    }
  }
});

test("parallel stacked tickets append to the newly published layer after another review", async t => {
  const { ticketStack } = await import("../stack.ts");
  const { deps, prs } = fake({ verdicts: ["VERDICT: PASS", "VERDICT: PASS"] });
  const ticket = { kind: "ting" as const, spec: "S-1", ticket: "T-2", title: "Export", text: "", specText: "" };
  deps.tracker = boardTracker(async () => ticket);
  const branch = "ting/spec-abc-t2";
  const first = "ting/spec-abc-t1";
  const parent = "b".repeat(40);
  const merged = "c".repeat(40);
  let tip = "abc123";
  const target = (layers: { number: number; branch: string }[]) => ({
    branch, base: "main", title: ticket.title,
    stack: ticketStack({ branch, trunk: "main", layers, saved: null }, "o/r", "token", () => {}),
  });
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const path = url.split("/repos/o/r")[1];
    if (path === "/pulls/98") return Response.json({ state: "open", base: { ref: "main" },
      head: { ref: first, sha: parent, repo: { full_name: "o/r" } } });
    assert.equal(path, "/git/ref/heads/" + branch);
    return Response.json({ object: { sha: merged } });
  });
  deps.reservePublication = async () => target([{ number: 98, branch: first }]);
  deps.git.fetchParent = async (_, ref, sha) => { assert.deepEqual([ref, sha], [first, parent]); };
  deps.agents.send = async (_, message) => { if (message.includes(parent)) tip = merged; };
  deps.git.head = async () => tip;
  deps.git.requireAncestor = async (_, ancestor, head) => {
    assert.equal(head, merged);
    assert.ok([parent, "abc123"].includes(ancestor));
  };
  const result = await runIssue(deps, cfg, ticket, live(), { specPr: target([]) });
  assert.equal(result.outcome, "pass", JSON.stringify(result));
  assert.equal(result.rounds, 2);
  assert.equal(prs[0].base, first);
});

test("archive timeouts do not discard a verified review or turn a published PR into a failed run", async () => {
  const { deps, prs } = fake();
  deps.agents.archive = async () => { throw Error("BB request timed out after 75 seconds."); };
  const result = await runIssue(deps, cfg, one, live());
  assert.equal(result.outcome, "pass");
  assert.equal(prs.length, 1);
});

test("a worker that outlives its wait is stopped once, and a failed stop is reported", async () => {
  const cases = [
    { verdicts: [], late: "impl-1", waits: 1 },
    { verdicts: [], late: "rev-2", waits: 1 },
    { verdicts: ["bug\nVERDICT: FAIL"], late: "impl-1", waits: 2 }, // the fix
  ];
  for (const { verdicts, late, waits } of cases) {
    let seen = 0;
    const { deps, calls } = fake({ verdicts, onWait(id) { if (id === late && ++seen === waits) throw Error("Thread did not finish within 1 minutes."); } });
    const result = await runIssue(deps, cfg, one, live());
    assert.ok(result.outcome === "fail" && result.reason.includes("did not finish"));
    assert.deepEqual(calls.filter(c => c.startsWith("stop ")), ["stop " + late]);
  }
  const { deps } = fake({ onWait() { throw Error("Late."); } });
  deps.agents.stop = async () => { throw Error("Host offline"); };
  const result = await runIssue(deps, cfg, one, live());
  assert.ok(result.outcome === "fail" && result.reason === "Late. It may still be running: Host offline");
});

test("a failed wait does not archive a still-active reviewer or push", async () => {
  const { deps, calls } = fake({ onWait(id) { if (id.startsWith("rev")) throw Error("BB unavailable"); } });
  assert.equal((await runIssue(deps, cfg, one, live())).outcome, "fail");
  assert.ok(!calls.some(c => c.startsWith("archive rev") || c.startsWith("push ")));
});

test("a reviewer that is cut off is replaced once, in the same round", async () => {
  const slept = "API Error: Your computer went to sleep mid-response.";
  const recovered = fake({ verdicts: [slept, "VERDICT: PASS"] });
  assert.equal((await runIssue(recovered.deps, cfg, one, live())).outcome, "pass");
  assert.deepEqual(recovered.events.filter(e => e.includes("review-started")), ["#1 review-started 1", "#1 review-started 1"]);

  const crashed = fake({ onWait(id) { if (id === "rev-2") throw new WorkerEnded("thread rev-2 ended in status error"); } });
  assert.equal((await runIssue(crashed.deps, cfg, one, live())).outcome, "pass");

  const twice = fake({ verdicts: [slept, slept, "VERDICT: PASS"] });
  const result = await runIssue(twice.deps, cfg, one, live());
  assert.match(result.outcome === "fail" ? result.reason : "", /interrupted twice/);
  assert.ok(!twice.calls.some(c => c.startsWith("push ")));
  // Its sub-agents can still be running, and nothing reads their work any more.
  assert.deepEqual(twice.calls.filter(c => / rev-/.test(c)), ["stop rev-2", "archive rev-2", "stop rev-3", "archive rev-3"]);

  const deliberate = fake({ verdicts: ["No database here.\nVERDICT: INTERRUPTED", "VERDICT: PASS"] });
  assert.equal((await runIssue(deliberate.deps, cfg, one, live())).outcome, "fail");
});

test("a re-review sends clear bugs back to the implementer and publishes once a later round passes", async () => {
  const { deps, calls } = fake({ verdicts: ["bug\nVERDICT: FAIL", "VERDICT: PASS"] });
  const ticket = { kind: "ting" as const, spec: "S-3", ticket: "T-5", title: "Follow-up", text: "", specText: "" };
  deps.tracker = boardTracker(async () => ticket);
  deps.git.requireAncestor = async () => {};
  const result = await runIssue(deps, cfg, ticket, live(), {
    specPr, reviewOnly: { threadId: "original", branch: "bb/feature", base: "before", previousRounds: 5 },
  });
  assert.equal(result.outcome, "pass");
  assert.deepEqual(calls, ["spawn review r6 from bb/feature under original", "archive rev-1", "send original",
    "spawn review r7 from bb/feature under original", "archive rev-2", "push ting/spec-7", "pr ting/spec-7"]);
});

test("manual review uses the existing implementation, and only a pass publishes it", async () => {
  for (const verdict of ["PASS", "DECIDE", "INTERRUPTED"]) {
    const { deps, calls, events } = fake({ verdicts: ["check\nVERDICT: " + verdict] });
    const ticket = { kind: "ting" as const, spec: "S-3", ticket: "T-5", title: "Follow-up", text: "", specText: "" };
    deps.tracker = boardTracker(async () => ticket);
    deps.git.requireAncestor = async (_, base, tip) => assert.deepEqual([base, tip], ["before", "abc123"]);
    const result = await runIssue(deps, cfg, ticket, live(), {
      specPr, reviewOnly: { threadId: "original", branch: "bb/feature", base: "before", previousRounds: 2 },
    });
    assert.equal(result.outcome, verdict === "PASS" ? "pass" : verdict === "DECIDE" ? "changes" : "fail");
    assert.ok(events.includes("S-3/T-5 review-started 3"));
    assert.deepEqual(calls, ["spawn review r3 from bb/feature under original", "archive rev-1",
      ...(verdict === "PASS" ? ["push ting/spec-7", "pr ting/spec-7"] : verdict === "DECIDE" ? ["send original"] : [])]);
  }
});

test("a re-review does not count when the code changed meanwhile", async () => {
  for (const change of ["commit", "edit"]) {
    const { deps, calls } = fake({ verdicts: ["VERDICT: PASS"] });
    const ticket = { kind: "ting" as const, spec: "S-3", ticket: "T-5", title: "Follow-up", text: "", specText: "" };
    deps.tracker = boardTracker(async () => ticket);
    deps.git.requireAncestor = async () => {};
    const { output } = deps.agents, { head, isClean } = deps.git;
    let reviewed = false;
    deps.agents.output = async id => { reviewed ||= id.startsWith("rev-"); return output(id); };
    deps.git.head = async path => reviewed && change === "commit" && !path.includes("rev-") ? "def456" : head(path);
    deps.git.isClean = async path => !(reviewed && change === "edit" && !path.includes("rev-")) && isClean(path);
    const result = await runIssue(deps, cfg, ticket, live(), {
      specPr, reviewOnly: { threadId: "original", branch: "bb/feature", base: "before", previousRounds: 2 },
    });
    assert.match(result.outcome === "fail" ? result.reason : "", /changed during review/, change);
    assert.ok(!calls.some(c => c.startsWith("push")), change);
  }
});

test("a run that a restart cut off continues with its own implementer, and keeps the reviews it had", async () => {
  const round = (n: number, findings: string | null) => ({ round: n, threadId: "r", startedAt: "", files: 1, finishedAt: findings && "2026-12-30", pass: findings ? false : null, findings, look: [], summary: null, confirmed: null });
  const carryOn = { threadId: "impl-0", base: "before", rounds: [round(1, "1. Off by one"), round(2, null)], after: "restart" as const };
  const f = fake();
  assert.deepEqual(await runIssue(f.deps, cfg, one, live(), { carryOn }), { id: one, outcome: "pass", pr: 99, rounds: 2 });
  assert.ok(!f.calls.some(c => c.startsWith("spawn impl")));
  assert.equal(f.calls.filter(c => c === "send impl-0").length, 1);
  assert.match(f.prompts[0]!, /Off by one/);
  assert.ok(f.bases.every(base => base === "before"));

  // The last fix still gets its review, and no more than that.
  const last = fake({ verdicts: ["1. Bug\nVERDICT: FAIL", "VERDICT: PASS"] });
  const result = await runIssue(last.deps, cfg, one, live(), { carryOn: { ...carryOn, rounds: [1, 2, 3, 4, 5].map(n => round(n, "Bug")) } });
  assert.deepEqual([result.outcome, result.rounds], ["changes", 6]);
});

/** A Ting ticket whose implementer replies with these, in order, and then with a plain summary. */
function askingRun(replies: string[], opts: FakeOpts = {}) {
  const f = fake(opts);
  const ticket = { kind: "ting" as const, spec: "S-3", ticket: "T-5", title: "Tabs", text: "Add tabs", specText: "" };
  f.deps.tracker = boardTracker(async () => ticket);
  const { output, send } = f.deps.agents;
  const sent: string[] = [];
  f.deps.agents.output = async id => id.startsWith("impl") ? replies[0] ?? "summary" : output(id);
  f.deps.agents.send = async (id, text, effort) => { sent.push(text); replies.shift(); return send(id, text, effort); };
  let record = queuedRecord("proj", ticket, null, "");
  f.deps.record = (_, e) => { record = applyEvent(record, e, "2026-12-30"); };
  return { ...f, ticket, sent, record: () => record, run: (extra?: Parameters<typeof runIssue>[4]) => runIssue(f.deps, cfg, ticket, live(), extra) };
}
const QUESTION = "I looked at the design.\n\n**QUESTION:** Should the tabs remember the last choice?\nCONTEXT: Per browser is simple. I recommend that.";

test("an implementer's question stops its ticket without a nudge, a review or a push, and keeps the question", async () => {
  const f = askingRun([QUESTION], { cleanAfterNudges: 1 });
  const question = { text: "Should the tabs remember the last choice?", context: "Per browser is simple. I recommend that." };
  assert.deepEqual(await f.run(), { id: f.ticket, outcome: "changes", updated: false, reason: question.text, question, rounds: 0 });
  assert.deepEqual(f.record().outcome, { kind: "changes", updated: false, reason: question.text, question });
  assert.deepEqual(f.sent, []);
  assert.ok(!f.calls.some(c => /review|push|archive/.test(c)));
});

test("after the answer the same implementer goes on without being told anything, and keeps its reviews", async () => {
  const round = { round: 1, threadId: "r", startedAt: "", files: 1, finishedAt: "2026-12-30", pass: false, findings: "1. Off by one", look: [], summary: null, confirmed: null };
  const f = askingRun([]);
  const result = await f.run({ carryOn: { threadId: "impl-0", base: "before", rounds: [round], after: "answer" } });
  assert.deepEqual([result.outcome, result.rounds], ["pass", 2]);
  assert.deepEqual(f.sent, []);
  assert.ok(!f.calls.some(c => c.startsWith("spawn impl")));
});

test("a question can also come while fixing, and a review's question reaches the user through the implementer", async () => {
  const fixing = askingRun(["summary", QUESTION], { verdicts: ["1. Bug\nVERDICT: FAIL"] });
  assert.match((await fixing.run() as { reason?: string }).reason!, /remember the last choice/);

  const decide = askingRun(["summary", QUESTION], { verdicts: ["## Bugs\n1. Which date counts?\nSUMMARY: The date is unclear\nVERDICT: DECIDE"] });
  const result = await decide.run();
  assert.equal(result.outcome === "changes" && result.question?.text, "Should the tabs remember the last choice?");
  assert.equal(decide.sent.length, 1);
  assert.match(decide.sent[0]!, /Which date counts/);
  assert.ok(!decide.calls.some(c => c.startsWith("push")));

  const silent = askingRun([], { verdicts: ["## Bugs\n1. Which date counts?\nSUMMARY: The date is unclear\nVERDICT: DECIDE"] });
  const unasked = await silent.run();
  assert.equal(unasked.outcome === "changes" && unasked.question?.text, "The date is unclear");
});

/** What the run's record says about each answer: the round, the bug, whether it was called wrong and whether a review agreed. */
const answersOf = (record: RunRecord) => record.rounds.flatMap(r => (r.answers ?? []).map(a => [r.round, a.bug, a.wrong, a.agreed]));
const TWO_BUGS = "## Bugs\n1. Off by one\n2. Wrong date\n\nVERDICT: FAIL";
const DISPUTE = "Done.\n\nBUG 1: fixed, counts from one\nBUG 2: wrong, the ticket asks for this date";

test("a bug the implementer calls wrong is a false alarm only when the next review agrees and doesn't list it again", async () => {
  for (const [next, agreed] of [
    ["FALSE ALARMS: R1-2\nVERDICT: PASS", true],
    // Notes say why a finding is no bug, so an ID there doesn't list it again.
    ["## Bugs\nNone.\n\n## Notes\n- R1-2: not a bug, the ticket does ask for this date.\n\nFALSE ALARMS: R1-2\nVERDICT: PASS", true],
    ["FALSE ALARMS: none\nVERDICT: PASS", false],
    ["## Bugs\n1. R1-2 The date is still wrong\n\nFALSE ALARMS: R1-2\nVERDICT: FAIL", false],
    // It stopped before it could check.
    ["## Bugs\n1. The build fails\n\nVERDICT: FAIL EARLY", null],
  ] as const) {
    const f = askingRun(["summary", DISPUTE, "summary"], { verdicts: [TWO_BUGS, next, "VERDICT: PASS"] });
    assert.equal((await f.run()).outcome, "pass");
    assert.deepEqual(answersOf(f.record()), [[1, 1, false, null], [1, 2, true, agreed]]);
    assert.ok(f.prompts.some(p => p.includes("R1-2: the ticket asks for this date")));
  }
});

test("a run that goes on after a restart still has its disputed bugs judged", async () => {
  const first = askingRun(["summary", DISPUTE], { verdicts: [TWO_BUGS, "FALSE ALARMS: R1-2\nVERDICT: PASS"] });
  await first.run();
  const [failed] = first.record().rounds;
  const rounds = [{ ...failed!, answers: failed!.answers!.map(a => ({ ...a, agreed: null })) }];
  const f = askingRun([], { verdicts: ["FALSE ALARMS: R1-2\nVERDICT: PASS"] });
  const events: RunEvent[] = [];
  f.deps.record = (_, e) => void events.push(e);
  await f.run({ carryOn: { threadId: "impl-0", base: "before", rounds, after: "restart" } });
  assert.ok(f.prompts.some(p => p.includes("R1-2: the ticket asks for this date")));
  assert.deepEqual(answersOf(events.reduce<RunRecord>((r, e) => applyEvent(r, e, "2026-12-30"), { ...first.record(), rounds })), [[1, 1, false, null], [1, 2, true, true]]);
});

test("a retry goes on in the same thread and gets five more reviews", async () => {
  const rounds = [1, 2, 3, 4, 5].map(n => ({ round: n, threadId: "r", startedAt: "", files: 1, finishedAt: "2026-12-30", pass: false, findings: "Bug", look: [], summary: null, confirmed: null }));
  const f = askingRun([], { verdicts: ["1. Bug\nVERDICT: FAIL", "1. Bug\nVERDICT: FAIL", "VERDICT: PASS"] });
  const result = await f.run({ carryOn: { threadId: "impl-0", base: "before", rounds, after: "retry" } });
  assert.deepEqual([result.outcome, result.rounds], ["pass", 8]);
  assert.match(f.sent[0]!, /Add tabs/);
  assert.ok(!f.calls.some(c => c.startsWith("spawn impl")));
});

test("a manual review without a destination approves the commit and never sends, pushes or archives the worker", async () => {
  for (const verdict of ["PASS", "FAIL", "INTERRUPTED"]) {
    const { deps, calls, events } = fake({ verdicts: ["check\nVERDICT: " + verdict] });
    const ticket = { kind: "ting" as const, spec: "S-3", ticket: "T-5", title: "Follow-up", text: "", specText: "" };
    deps.tracker = boardTracker(async () => ticket);
    deps.git.requireAncestor = async (_, base, tip) => assert.deepEqual([base, tip], ["before", "abc123"]);
    const result = await runIssue(deps, cfg, ticket, live(), {
      reviewOnly: { threadId: "original", branch: "bb/feature", base: "before", previousRounds: 2 },
    });
    assert.equal(result.outcome, verdict === "PASS" ? "approved" : verdict === "FAIL" ? "changes" : "fail");
    assert.ok(events.includes("S-3/T-5 review-started 3"));
    assert.deepEqual(calls, ["spawn review r3 from bb/feature under original", "archive rev-1"]);
  }
});

test("a manual review reconciles with a moved spec branch before publishing, and stopping it then stops the implementer", async () => {
  for (const stop of [false, true]) {
    const { deps, calls } = fake({ verdicts: ["VERDICT: PASS", "VERDICT: PASS"] });
    const ticket = { kind: "ting" as const, spec: "S-3", ticket: "T-5", title: "Follow-up", text: "", specText: "" };
    deps.tracker = boardTracker(async () => ticket);
    const controller = new AbortController();
    const parent = "b".repeat(40);
    let tip = "abc123";
    deps.pulls.findOpenPullRequest = async () => ({ number: 84, base: "main", sha: parent, body: "Sibling" });
    deps.reservePublication = async () => ({ ...specPr, planningPr: 84 });
    deps.git.requireAncestor = async () => {};
    deps.git.fetchParent = async () => {};
    deps.git.head = async () => tip;
    deps.agents.send = async () => {
      tip = "c".repeat(40);
      if (stop) controller.abort();
    };
    const result = await runIssue(deps, cfg, ticket, controller.signal, {
      specPr: { ...specPr, planningPr: 84 }, reviewOnly: { threadId: "original", branch: "bb/feature", base: "before", previousRounds: 2 },
    });
    assert.equal(result.outcome, stop ? "stopped" : "pass");
    assert.equal(calls.includes("push ting/spec-7"), !stop);
    assert.equal(calls.includes("stop original"), stop);
  }
});

/** GitHub as far as a publication changes it. The named step fails once, after taking effect when `late`. */
function publishing(fault: { step: "push" | "pr" | "edit" | "label" | null; late: boolean }, start: { tip: string; body: string } | null) {
  const f = fake();
  const store: { saved: PendingPublication | null } = { saved: null };
  const remote = { tip: start?.tip ?? null as string | null, history: start ? [start.tip] : [], pr: start && { number: 7, body: start.body } };
  let failing = fault.step;
  const step = async (name: typeof fault.step, effect: () => void) => {
    const fail = failing === name;
    if (fail) failing = null;
    if (!fail || fault.late) effect();
    if (fail) throw Error(`${name} failed: 502`);
  };
  const pushes: (string | undefined)[] = [];
  f.deps.publication = {
    load: async () => store.saved,
    save: async (p) => void (store.saved = p),
    discard: async () => void (store.saved = null),
  };
  f.deps.git.push = (path, commit, _branch, expected) => step("push", () => {
    pushes.push(path);
    assert.ok(!remote.history.includes(commit), "pushed twice");
    if (expected !== undefined) assert.equal(expected, remote.tip ?? "0".repeat(expected.length));
    remote.tip = commit;
    remote.history.push(commit);
  });
  Object.assign(f.deps.pulls, {
    contains: async (_: string, commit: string) => remote.history.includes(commit),
    branchExists: async () => remote.tip !== null,
    findOpenPullRequest: async () => remote.pr && { ...remote.pr, sha: remote.tip!, base: "main" },
    openPullRequest: async ({ body }: { body: string }) => { await step("pr", () => { assert.equal(remote.pr, null); remote.pr = { number: 7, body }; }); return 7; },
    editPullRequestBody: async (_: number, body: string) => step("edit", () => { remote.pr!.body = body; }),
  } satisfies Partial<TingDeps["pulls"]>);
  const passed = f.deps.tracker.passed;
  f.deps.tracker.passed = async (t) => { await step("label", () => {}); await passed(t); };
  const implementations = () => f.calls.filter(c => c.startsWith("spawn impl")).length;
  return { ...f, store, remote, pushes, implementations };
}

test("an interrupted publication is finished by the next run: one push, one PR entry, no new implementer", async () => {
  const branch = { tip: "base-of-ting/spec-7", body: "Ticket one" };
  const linked = { ...specPr, planningPr: 7 };
  const scenarios = [
    { target: specPr, start: null, steps: ["push", "pr", "label"] },
    { target: linked, start: branch, steps: ["push", "edit", "label"] },
    { target: null, start: null, steps: ["push", "pr", "label"] },
  ] as const;
  for (const { target, start, steps } of scenarios) for (const step of steps) for (const late of [false, true]) {
    const name = JSON.stringify({ target, step, late });
    const run = publishing({ step, late }, start);
    const first = await runIssue(run.deps, cfg, one, live(), { specPr: target });
    assert.equal(first.outcome, "fail", name);
    assert.ok(run.store.saved, name);
    const second = await runIssue(run.deps, cfg, one, live(), { specPr: target, resume: true });
    assert.ok(second.outcome === "pass" && second.pr === 7, name + JSON.stringify(second));
    assert.equal(run.implementations(), 1, name);
    assert.equal(run.pushes.length, 1, name);
    assert.equal(run.remote.pr!.body.split("Closes #1").length, 2, name);
    if (start) assert.match(run.remote.pr!.body, /^Ticket one/);
  }
});

test("a branch that moved without the reviewed commit is never overwritten; one that moved past it still gets its PR entry", async () => {
  const start = { tip: "base-of-ting/spec-7", body: "Ticket one" };
  const target = { ...specPr, planningPr: 7 };
  const ahead = publishing({ step: "edit", late: false }, start);
  await runIssue(ahead.deps, cfg, one, live(), { specPr: target });
  ahead.remote.tip = "sibling";
  ahead.remote.history.push("sibling");
  assert.equal((await runIssue(ahead.deps, cfg, one, live(), { specPr: target, resume: true })).outcome, "pass");
  assert.equal(ahead.pushes.length, 1);

  const moved = publishing({ step: "push", late: false }, start);
  await runIssue(moved.deps, cfg, one, live(), { specPr: target });
  moved.remote.tip = "sibling";
  const result = await runIssue(moved.deps, cfg, one, live(), { specPr: target, resume: true });
  assert.ok(result.outcome === "fail" && /moved before abc123 was pushed/.test(result.reason));
  assert.equal(moved.pushes.length, 0);
  assert.equal(moved.store.saved, null, "the next run may start over");
});

test("implementing again drops the earlier commit, so a later retry cannot publish it", async () => {
  const run = publishing({ step: "push", late: false }, null);
  await runIssue(run.deps, cfg, one, live(), { specPr });
  assert.ok(run.store.saved);
  run.deps.agents.output = async () => "VERDICT: FAIL";
  assert.equal((await runIssue(run.deps, cfg, one, live(), { specPr, notes: "Do it differently" })).outcome, "changes");
  assert.equal(run.store.saved, null);
});

test("a spec PR near GitHub's size limit gets a short entry that still closes the issue", async () => {
  const run = publishing({ step: null, late: false }, { tip: "base-of-ting/spec-7", body: "x".repeat(65_300) });
  run.deps.agents.output = async () => "y".repeat(500) + "\nVERDICT: PASS";
  assert.equal((await runIssue(run.deps, cfg, one, live(), { specPr: { ...specPr, planningPr: 7 } })).outcome, "pass");
  const { body } = run.remote.pr!;
  assert.ok(body.length <= 65_536);
  assert.match(body, /## #1: Issue 1\n\nCloses #1/);
  assert.doesNotMatch(body, /Implementer summary/);
});

test("a bug found in the last round is fixed, then awaits a person", async () => {
  const { deps, calls } = fake({ verdicts: Array(5).fill("bug\nVERDICT: FAIL") });
  let fixes = 0;
  deps.agents.send = async () => { fixes++; };
  deps.git.head = async () => "tip" + fixes;
  const result = await runIssue(deps, cfg, one, live());
  assert.deepEqual(result, { id: one, outcome: "changes", updated: true, rounds: 5 });
  assert.equal(fixes, 5);
  assert.equal(calls.filter(c => c.startsWith("spawn review")).length, 5);
  assert.ok(!calls.some(c => c.startsWith("push")));
});

test("clear bugs keep the run going until a round passes, and each reviewer gets the earlier rounds", async () => {
  const { deps, calls, prompts } = fake({ verdicts: ["bug A\nVERDICT: FAIL", "bug B\nVERDICT: FAIL", "bug C\nVERDICT: FAIL", "VERDICT: PASS"] });
  const result = await runIssue(deps, cfg, one, live());
  assert.equal(result.outcome, "pass");
  assert.equal(result.rounds, 4);
  assert.ok(calls.some(c => c.startsWith("push")));
  const reviews = prompts.slice(1);
  assert.doesNotMatch(reviews[0]!, /earlier-reviews/);
  assert.match(reviews[3]!, /Round 1:\nbug A\n\nRound 2:\nbug B\n\nRound 3:\nbug C/);
});

/** The commit each review starts from. Fix n leaves tip<n>; `lines(from, to)` sizes the change between two commits. */
async function reviewScopes(verdicts: string[], lines: (from: string, to: string) => number, isAncestor = true) {
  const { deps, prompts, calls } = fake({ verdicts });
  let fixes = 0;
  deps.agents.send = async (id) => { fixes++; calls.push(`send ${id}`); };
  deps.git.head = async () => "tip" + fixes;
  deps.git.changedLines = async (_path, from, to) => lines(from, to);
  deps.git.isAncestor = async () => isAncestor;
  const result = await runIssue(deps, cfg, one, live());
  const reviews = prompts.slice(1);
  return { result, calls, reviews, scopes: reviews.map(p => /git --no-pager diff (\S+)\.\.\.HEAD/.exec(p)?.[1]) };
}
const BASE = "base-of-main";

test("a round after a small fix gets the last reviewed commit and the earlier bugs, not the whole change", async () => {
  const { result, reviews, scopes } = await reviewScopes(["bug A\nVERDICT: FAIL", "bug B\nVERDICT: FAIL", "VERDICT: PASS"],
    (from) => from === BASE ? 1000 : 199);
  assert.equal(result.outcome, "pass");
  assert.deepEqual(scopes, [BASE, "tip0", "tip1"]);
  assert.ok(!reviews[1]!.includes(BASE));
  assert.match(reviews[1]!, /bug A/);
  assert.match(reviews[2]!, /bug A[\s\S]*bug B/);
});

test("a round after a fix of 200 lines or more is a full review, and the next small one is not", async () => {
  const { scopes, reviews } = await reviewScopes(["bug A\nVERDICT: FAIL", "bug B\nVERDICT: FAIL", "VERDICT: PASS"],
    (from) => from === BASE ? 1000 : from === "tip0" ? 200 : 5);
  assert.deepEqual(scopes, [BASE, BASE, "tip1"]);
  assert.match(reviews[1]!, /bug A/);
});

test("a round after a fix that rewrote reviewed commits is full, however small", async () => {
  const { scopes } = await reviewScopes(["bug\nVERDICT: FAIL", "VERDICT: PASS"], () => 5, false);
  assert.deepEqual(scopes, [BASE, BASE]);
});

test("a failed required check goes straight back, and its commit does not count as reviewed", async () => {
  const early = await reviewScopes(["tests fail\nVERDICT: FAIL EARLY", "bug\nVERDICT: FAIL", "VERDICT: PASS"], (from) => from === BASE ? 1000 : 5);
  assert.equal(early.result.outcome, "pass");
  assert.equal(early.calls.filter(c => c === "send impl-1").length, 2);
  assert.deepEqual(early.scopes, [BASE, BASE, "tip1"], "round 1 never reviewed the change");

  const later = await reviewScopes(["bug\nVERDICT: FAIL", "tests fail\nVERDICT: FAIL EARLY", "VERDICT: PASS"], (from) => from === BASE ? 1000 : 5);
  assert.deepEqual(later.scopes, [BASE, "tip0", "tip0"], "round 2 never reviewed the first fix");
});

test("an unreadable principles file stops the run before any work and names the setting", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ting-principles-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const path of [join(dir, "missing.md"), dir, "PRINCIPLES.md"]) {
    const { deps, calls } = fake();
    deps.principles = () => principlesFile(path);
    const result = await runIssue(deps, cfg, one, live());
    const reason = result.outcome === "fail" ? result.reason : "";
    assert.match(reason, /Principles file/, path);
    assert.ok(!reason.includes(path), "the reason can end up on a GitHub issue");
    assert.ok(!calls.some(c => c.startsWith("spawn")), path);
  }
});

test("a principles file is checked again for each review, and reaches only the reviewer, by path", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ting-principles-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "PRINCIPLES.md");
  writeFileSync(path, "Least that works");
  const { deps, prompts, calls } = fake({ verdicts: ["bug\nVERDICT: FAIL", "VERDICT: PASS"] });
  deps.principles = () => principlesFile(path);
  deps.agents.send = async () => rmSync(path);
  const result = await runIssue(deps, cfg, one, live());
  assert.match(result.outcome === "fail" ? result.reason : "", /Principles file/);
  assert.equal(calls.filter(c => c.startsWith("spawn review")).length, 1);
  assert.ok(!prompts[0]!.includes(path));
  assert.ok(prompts[1]!.includes(path));
  assert.ok(!prompts[1]!.includes("Least that works"));
});

test("an empty principles setting adds nothing to the review", async () => {
  for (const setting of ["", "  "]) assert.equal(await principlesFile(setting), null);
  const { deps, prompts } = fake();
  assert.equal((await runIssue(deps, cfg, one, live())).outcome, "pass");
  assert.doesNotMatch(prompts[1]!, /principle/i);
});

test("a run stops when review fixes make the change much larger than the one first reviewed", async () => {
  for (const [sizes, rounds] of [
    [[1000, 1240, 1500], 3], // grows with the ticket, never past half
    [[1000, 1300, 1501], 2], // past half over two fixes
    [[40, 200], 2], // a small ticket may grow a lot
    [[100, 300], 1],
  ] as [number[], number][]) {
    const { deps, calls } = fake({ verdicts: [...sizes.slice(1).map(() => "bug\nVERDICT: FAIL"), "VERDICT: PASS"] });
    let fixes = 0;
    deps.agents.send = async () => { fixes++; };
    deps.git.head = async () => "tip" + fixes;
    deps.git.changedLines = async (_path, _base, tip) => sizes[Number(tip.slice(3))]!;
    const result = await runIssue(deps, cfg, one, live());
    const stopped = rounds < sizes.length;
    assert.equal(result.rounds, rounds, sizes.join());
    assert.equal(result.outcome, stopped ? "changes" : "pass", sizes.join());
    assert.equal(calls.some(c => c.startsWith("push")), !stopped);
    if (stopped) assert.match("reason" in result ? result.reason ?? "" : "", new RegExp(`from ${sizes[0]} to ${sizes[rounds]} lines`));
  }
});

test("a bug that needs a product decision stops the run at once, without a fix or a push", async () => {
  const { deps, calls } = fake({ verdicts: ["Which date counts?\nVERDICT: DECIDE"] });
  const result = await runIssue(deps, cfg, one, live());
  assert.deepEqual(result, { id: one, outcome: "changes", updated: false, reason: "A bug needs your decision.", rounds: 1 });
  assert.ok(calls.includes("label+ #1 needs-human"));
  assert.ok(!calls.some(c => c.startsWith("send") || c.startsWith("push")));
});

test("an implementer that changed the UI is asked once for screenshots, and only if its summary has no line about them", async () => {
  for (const [file, summary, asked] of [
    ["src/page.tsx", "Done.", 1],
    ["src/page.tsx", "Done.\nSCREENSHOTS: saved", 0],
    ["src/page.tsx", "Done.\n**SCREENSHOTS: none, no visible change**", 0],
    ["src/page.tsx", "Done.\nSCREENSHOTS: none", 1],
    ["src/page.test.tsx", "Done.", 0],
    ["src/api.ts", "Done.", 0],
  ] as const) {
    const { deps, calls } = fake({ changedFiles: [file] });
    const output = deps.agents.output;
    deps.agents.output = async id => id.startsWith("impl") ? summary : output(id);
    assert.equal((await runIssue(deps, cfg, one, live())).outcome, "pass");
    assert.equal(calls.filter(c => c === "send impl-1").length, asked, `${file}: ${summary}`);
  }
});

test("evidence rules reach the implementer only when set, and a fix keeps the ticket's own captures", async () => {
  for (const captureRules of [undefined, evidenceRules]) {
    const { deps, prompts } = fake({ verdicts: ["issue\nVERDICT: FAIL", "VERDICT: PASS"] });
    deps.agents.send = async (_, text) => { prompts.push(text); };
    assert.equal((await runIssue(deps, { ...cfg, captureRules }, one, live())).outcome, "pass");
    assert.equal(prompts[0]!.includes("mockOnly"), !!captureRules);
    assert.match(prompts[2]!, /must still show the whole ticket/);
  }
});

test("an implementer whose evidence Ting cannot use is told why once, before the review, and the ticket goes on either way", async () => {
  for (const [captureRules, problem, asked] of [[evidenceRules, "mockOnly is wrong.", 1], [evidenceRules, null, 0], [undefined, "mockOnly is wrong.", 0]] as const) {
    const { deps, calls } = fake({ verdicts: ["issue\nVERDICT: FAIL", "VERDICT: PASS"] });
    const nudges: number[] = [];
    deps.agents.evidenceProblem = async () => problem;
    const send = deps.agents.send;
    deps.agents.send = async (id, text, effort) => {
      if (problem && text.includes(problem)) nudges.push(calls.filter(c => c.startsWith("spawn review")).length);
      return send(id, text, effort);
    };
    assert.equal((await runIssue(deps, { ...cfg, captureRules }, one, live())).outcome, "pass");
    assert.deepEqual(nudges, asked ? [0] : []);
  }
});

test("custom skill settings drive the implementer, fixes and each review", async () => {
  const { deps, prompts } = fake({ verdicts: ["issue\nVERDICT: FAIL", "VERDICT: PASS"], builder: using("local:build"), reviewer: using("local:check") });
  deps.agents.send = async (_, text) => { prompts.push(text); };
  const result = await runIssue(deps, cfg, one, live());
  assert.equal(result.outcome, "pass");
  assert.deepEqual(prompts.map(p => p.split(" ")[0]), ["/local:build", "/local:check", "/local:build", "/local:check"]);
  assert.ok(prompts.every(p => p.includes("<ting>") && p.includes("</ting>")));
});

test("the implementer builds, continues and fixes with the run's effort, and the record says so once it was used", async () => {
  const ticket = { kind: "ting" as const, spec: "S-3", ticket: "T-5", title: "Follow-up", text: "", specText: "" };
  const reviewOnly = { threadId: "original", branch: "bb/feature", base: "before", previousRounds: 1 };
  const run = async (verdicts: string[], extra: NonNullable<Parameters<typeof runIssue>[4]> = {}) => {
    const f = fake({ verdicts });
    f.deps.tracker = boardTracker(async () => ticket);
    f.deps.git.requireAncestor = async () => {};
    let record = { ...queuedRecord("proj", ticket, null, ""), effort: "low" };
    f.deps.record = (_, e) => { record = applyEvent(record, e, "") as typeof record; };
    await runIssue(f.deps, { ...cfg, effort: "max" }, ticket, live(), extra);
    return { efforts: f.efforts, recorded: record.effort };
  };
  const failThenPass = ["bug\nVERDICT: FAIL", "VERDICT: PASS"];
  assert.deepEqual(await run(failThenPass), { efforts: ["max", "max"], recorded: "max" });
  assert.deepEqual(await run(["VERDICT: PASS"], { carryOn: { threadId: "impl-0", base: "before", rounds: [], after: "restart" } }), { efforts: ["max"], recorded: "max" });
  assert.deepEqual(await run(failThenPass, { specPr, reviewOnly }), { efforts: ["max"], recorded: "max" });
  // A re-review that asks the implementer for nothing keeps what built the ticket.
  assert.deepEqual(await run(["VERDICT: PASS"], { specPr, reviewOnly }), { efforts: [], recorded: "low" });
});

test("specialists reach only the worker for their stage and are recorded once", async () => {
  const { deps, prompts, events } = fake({ builder: { ...using("tdd", "polish"), standardsSkill: "house-rules" }, reviewer: { ...using("code-review", "audit"), standardsSkill: "house-rules" } });
  await runIssue(deps, cfg, one, live());
  const [impl, review] = prompts;
  assert.match(impl, /specialist skills [^:]*: `polish`/);
  assert.doesNotMatch(impl, /audit/);
  assert.match(review, /specialist skills, [^:]*: `audit`/);
  assert.doesNotMatch(review, /polish/);
  assert.match(impl, /Load the `house-rules` skill/);
  assert.match(review, /Standards reviewer to load the `house-rules` skill/);
  assert.equal(events.filter(e => e === "#1 specialists").length, 2);

  const plain = fake();
  await runIssue(plain.deps, cfg, one, live());
  assert.ok(plain.prompts.every(p => !p.includes("specialist skills")));
  assert.ok(!plain.events.includes("#1 specialists"));
});

test("unmerged agent configuration stops every review, whichever skills are used", async () => {
  for (const extra of [{}, { builder: using("team:build"), reviewer: using("team:review", "audit") }]) {
    const { deps, calls } = fake({ agentConfig: [".claude/settings.json"], ...extra });
    const result = await runIssue(deps, cfg, one, live());
    assert.match(result.outcome === "fail" ? result.reason : "", /unmerged agent configuration/);
    assert.ok(!calls.some(c => c.startsWith("spawn review") || c.startsWith("push")));
    assert.equal((await runIssue(fake(extra).deps, cfg, one, live())).outcome, "pass");
  }
});

test("a final review refuses an open pull request that changes its own agents, and accepts a merged one", async () => {
  const git = { unmergedAgentConfig: async () => [".claude/settings.json"] };
  await assert.rejects(refuseOwnAgentConfig(git, "/checkout", { number: 7, base: "main", merged: false }, "tip"), FinalReviewRefused);
  await refuseOwnAgentConfig(git, "/checkout", { number: 7, base: "main", merged: true }, "tip");
});

test("an implementer that cannot load a specialist stops the run by name, without a commit nudge", async () => {
  const { deps, calls } = fake({ cleanAfterNudges: 1, builder: using("team:build", "team:polish") });
  deps.agents.output = async () => "Skill tool: unknown skill.\n\n**SPECIALIST UNAVAILABLE: `team:polish`**\n";
  const result = await runIssue(deps, cfg, one, live());
  assert.match(result.outcome === "fail" ? result.reason : "", /could not load \/team:polish/);
  assert.ok(!calls.some(c => c.startsWith("send") || c.startsWith("spawn review") || c.startsWith("push")));
});

test("a worker that cannot load its own skill stops the run before anything is reviewed or published", async () => {
  const said = (skill: string) => `I found no such skill.\n\nSKILL UNAVAILABLE: ${skill}`;
  const built = fake({ builder: using("build"), reviewer: using("check") });
  built.deps.agents.output = async () => said("build");
  const implemented = await runIssue(built.deps, cfg, one, live());
  assert.match(implemented.outcome === "fail" ? implemented.reason : "", /could not load \/build/);
  assert.ok(!built.calls.some(c => c.startsWith("spawn review") || c.startsWith("push")));

  const reviewed = fake({ builder: using("build"), reviewer: using("check"), verdicts: [said("check")] });
  const result = await runIssue(reviewed.deps, cfg, one, live());
  assert.match(result.outcome === "fail" ? result.reason : "", /reviewer could not load \/check/);
  assert.ok(!reviewed.calls.some(c => c.startsWith("push")));
});

test("a builder that goes on gets its fixes with the skill of its own provider", async () => {
  const ticket = { kind: "ting" as const, spec: "S-3", ticket: "T-5", title: "Follow-up", text: "", specText: "" };
  const { deps, calls } = fake({ verdicts: ["bug\nVERDICT: FAIL", "VERDICT: PASS"], reviewer: using("check") });
  const sent: string[] = [];
  deps.tracker = boardTracker(async () => ticket);
  const { send } = deps.agents;
  deps.agents.send = async (...args) => { sent.push(`${args[0]} ${args[1].split(" ")[0]}`); return send(...args); };
  const carryOn = { threadId: "impl-0", base: "before", rounds: [], after: "restart" as const, skills: using("build") };
  assert.equal((await runIssue(deps, cfg, ticket, live(), { carryOn })).outcome, "pass");
  assert.equal(sent[1], "impl-0 /build");
  assert.ok(!calls.some(c => c.startsWith("spawn impl")));
});

test("only a requested specialist on the last line counts as unavailable", () => {
  assert.equal(unavailableSkill("SPECIALIST UNAVAILABLE: other", using("build", "polish")), null);
  assert.equal(unavailableSkill("SPECIALIST UNAVAILABLE: polish\nLoaded on retry. Done.", using("build", "polish")), null);
});

const INTERFACE_SKILL = "interfaces:better-interface";
/** The run settings of a ticket with these specialists. `names`: null for a tracker whose tickets cannot name any. */
const choice = (names: string[] | null, project?: SpecialistConfig): Partial<TingConfig> =>
  ({ interfaceCheck: interfaceCheck(project, names) });
const naming = choice([INTERFACE_SKILL]);
/** Which reviews of a run, counted from 1, were asked for the interface check, and which to note that the ticket leaves it out. */
async function interfaceChecks(opts: FakeOpts, extra: Partial<TingConfig> = naming, reviewOnly?: Parameters<typeof runIssue>[4]) {
  const run = fake(opts);
  const reviews: string[] = [];
  const recorded: Extract<RunEvent, { type: "review" }>[] = [];
  const { spawnReviewer } = run.deps.agents;
  run.deps.agents.spawnReviewer = async (...args) => { reviews.push(args[4]()); return spawnReviewer(...args); };
  run.deps.git.requireAncestor = async () => {};
  const { record } = run.deps;
  run.deps.record = (t, e) => { if (e.type === "review") recorded.push(e); record(t, e); };
  const result = await runIssue(run.deps, { ...cfg, ...extra }, one, live(), reviewOnly);
  const asked = (text: string) => reviews.flatMap((p, i) => p.includes(text) ? [i + 1] : []);
  return { ...run, result, reviews, recorded, checks: asked("INTERFACE: checked, <screens>"), notes: asked(`does not name \`${INTERFACE_SKILL}\``) };
}
const page = ["src/api.ts", "src/page.tsx"];

test("a ticket without interface files gets neither the check nor the note, whether or not it names the skill", async () => {
  for (const names of [[], [INTERFACE_SKILL]]) {
    const { checks, notes, events, result } = await interfaceChecks({ changedFiles: ["src/api.ts", "src/page.test.tsx"], verdicts: ["VERDICT: FAIL", "VERDICT: PASS"] }, choice(names));
    assert.equal(result.outcome, "pass");
    assert.deepEqual([checks, notes], [[], []]);
    assert.ok(!events.includes("#1 specialists"));
  }
});

test("a ticket that changes the interface without naming the check gets a note and no check", async () => {
  const { checks, notes, events, result } = await interfaceChecks({ changedFiles: page }, choice([]));
  assert.equal(result.outcome, "pass");
  assert.deepEqual([checks, notes], [[], [1]]);
  assert.ok(!events.includes("#1 specialists"));
});

test("a ticket whose tracker cannot name specialists gets neither the check nor the note", async () => {
  const { checks, notes, result } = await interfaceChecks({ changedFiles: page }, choice(null));
  assert.equal(result.outcome, "pass");
  assert.deepEqual([checks, notes], [[], []]);
});

test("a ticket that names the check and changes the interface gets it once, in the first review that reaches the end", async () => {
  const done = "INTERFACE: checked, the list\n1. bug\n";
  for (const [verdicts, expected] of [
    [[done + "VERDICT: PASS"], [1]],
    [[done + "VERDICT: FAIL", "VERDICT: FAIL", "VERDICT: PASS"], [1]],
    [["tests fail\nVERDICT: FAIL EARLY", done + "VERDICT: FAIL", "VERDICT: PASS"], [1, 2]],
    [["1. bug\nVERDICT: FAIL", "VERDICT: PASS"], [1]], // it forgot the line
  ] as const) {
    const { checks, notes, events, result } = await interfaceChecks({ changedFiles: page, verdicts: [...verdicts] });
    assert.equal(result.outcome, "pass");
    assert.deepEqual([checks, notes], [expected, []]);
    assert.equal(events.filter(e => e === "#1 specialists").length, 1);
  }
});

test("a fix that first touches the interface still gets the check", async () => {
  const changedFiles = ["src/api.ts"];
  const { checks } = await interfaceChecks({ changedFiles, verdicts: ["VERDICT: FAIL", "VERDICT: FAIL", "VERDICT: PASS"],
    onWait: id => { if (id === "rev-2") changedFiles.push("src/page.tsx"); } });
  assert.deepEqual(checks, [2]);
});

test("a skill that is missing or an app that cannot start is reported and does not fail the ticket", async () => {
  const { result, prs } = await interfaceChecks({ changedFiles: page, verdicts: ["INTERFACE: not checked, the skill is not installed\nVERDICT: PASS"] });
  assert.equal(result.outcome, "pass");
  assert.match(prs[0]!.body, /not checked, the skill is not installed/);

  const silent = await interfaceChecks({ changedFiles: page, verdicts: ["VERDICT: PASS"] });
  assert.equal(silent.result.outcome, "pass");
  assert.match(silent.prs[0]!.body, /INTERFACE: unknown/);
});

test("turning the interface check off in a project stops it, whether or not the ticket names it", async () => {
  const { specialists: project } = trackerConfig.parse({ kind: "ting", code: null, pullRequests: "spec",
    specialists: { mode: "suggest", skills: [], interfaceCheck: "off" } });
  for (const names of [[], [INTERFACE_SKILL]]) {
    const { checks, notes, result } = await interfaceChecks({ changedFiles: page }, choice(names, project));
    assert.equal(result.outcome, "pass");
    assert.deepEqual([checks, notes], [[], []]);
  }
});

test("a re-review does not repeat the interface check, but gets what it found", async () => {
  const first = await interfaceChecks({ changedFiles: page, verdicts: ["INTERFACE: checked\nThe menu has no name\nVERDICT: FAIL", ...Array(4).fill("VERDICT: FAIL")] });
  assert.deepEqual(first.recorded.map(e => !!e.interfaceChecked), [true, false, false, false, false]);
  let record = queuedRecord("proj_a", one, null, "now");
  for (const e of first.recorded) {
    record = applyEvent(record, { type: "review-started", round: e.round, threadId: "rev", files: 1 }, "now");
    record = applyEvent(record, e, "now");
  }
  const reviewOnly = { threadId: "impl-1", branch: "bb/feature", base: "before", previousRounds: 5 };
  const again = await interfaceChecks({ changedFiles: page }, naming, { reviewOnly: { ...reviewOnly, interfaceReview: interfaceReview(record.rounds) } });
  assert.deepEqual(again.checks, []);
  assert.match(again.reviews[0]!, /Round 1:\nINTERFACE: checked\nThe menu has no name/);

  const never = await interfaceChecks({ changedFiles: page }, naming, { reviewOnly: { ...reviewOnly, interfaceReview: interfaceReview([]) } });
  assert.deepEqual(never.checks, [1]);
});

const checklistBody = "## What to build\nAn export.\n\n## Acceptance criteria\n\n- [ ] Has a button\n- [ ] Saves a file\n- [ ] Says when it is done";
/** Runs a ticket with this body, and gives the saved rounds as Ting's run RPC returns them. */
async function savedRounds(verdicts: string[], body = checklistBody) {
  const run = fake({ verdicts });
  run.github.getIssue = async (number) => ({ number, title: "Export", body, comments: [] });
  let record = queuedRecord("proj_a", one, null, "now");
  run.deps.record = (_, e) => { record = applyEvent(record, e, "now"); };
  const result = await runIssue(run.deps, cfg, one, live());
  const { rounds } = runView.parse({ ...JSON.parse(JSON.stringify(record)), interrupted: false });
  return { ...run, result, rounds, reported: rounds.map(r => [r.summary, r.confirmed]) };
}

test("each review's summary line and confirmed checklist items are saved with its round, apart from the findings", async () => {
  const { result, rounds, reported, prs, prompts } = await savedRounds([
    "## Bugs\n1. No file\nWHERE TO LOOK:\nsrc/a.ts:3 — the write\n\nSUMMARY: The button works, but no file is saved.\nCONFIRMED: 1\n\nVERDICT: FAIL",
    "## Bugs\nNone.\n**SUMMARY:** All of `export` works.\n**CONFIRMED: 3, 1, 2**\n**VERDICT: PASS**",
  ]);
  assert.equal(result.outcome, "pass");
  assert.deepEqual(reported, [["The button works, but no file is saved.", [1]], ["All of `export` works.", [1, 2, 3]]]);
  assert.deepEqual(rounds.map(r => r.findings), ["## Bugs\n1. No file", "## Bugs\nNone."]);
  assert.deepEqual(rounds[1]!.checklist, ["Has a button", "Saves a file", "Says when it is done"]);
  assert.deepEqual(rounds[0]!.look, [{ path: "src/a.ts", line: 3, note: "the write" }]);
  assert.doesNotMatch(prs[0]!.body, /CONFIRMED/);
  assert.match(prompts[1]!, /1\. Has a button\n2\. Saves a file\n3\. Says when it is done/);
});

const knownGap = "Known gap: `src/a.ts:3` the label says 1 file. Steps: export, rename the folder, then undo twice.";

test("a review with only known gaps passes, asks for no fix and keeps them on the ticket and in the spec PR", async () => {
  const { deps, calls, prs } = fake({ verdicts: [`## Bugs\nNone.\n\n## Notes\n- ${knownGap}\n\nSUMMARY: Works, with one known gap.\nVERDICT: PASS`] });
  const ticket = { kind: "ting" as const, spec: "S-3", ticket: "T-7", title: "Export", text: "", specText: "" };
  deps.tracker = boardTracker(async () => ticket);
  let record = queuedRecord("proj_a", ticket, null, "now");
  deps.record = (_, e) => { record = applyEvent(record, e, "now"); };
  const result = await runIssue(deps, cfg, ticket, live(), { specPr });
  assert.deepEqual([result.outcome, result.rounds], ["pass", 1]);
  assert.ok(!calls.some(c => c.startsWith("send")), "the implementer gets nothing to fix");
  assert.deepEqual(record.rounds.map(r => [r.pass, r.findings?.includes(knownGap)]), [[true, true]]);
  assert.ok(prs[0]!.body.includes(knownGap));
});

test("the review after another ticket was merged in gets the known gaps of the review that passed", async () => {
  const { deps, prompts } = fake({ verdicts: [`## Notes\n- ${knownGap}\nVERDICT: PASS`, "VERDICT: PASS"] });
  const ticket = { kind: "ting" as const, spec: "S-3", ticket: "T-7", title: "Export", text: "", specText: "" };
  deps.tracker = boardTracker(async () => ticket);
  let tip = "abc123";
  deps.reservePublication = async () => {
    deps.pulls.findOpenPullRequest = async () => ({ number: 84, base: "main", sha: "b".repeat(40), body: "Sibling" });
    return { ...specPr, planningPr: 84 };
  };
  deps.git.requireAncestor = async () => {};
  deps.git.fetchParent = async () => {};
  deps.git.head = async () => tip;
  deps.agents.send = async () => { tip = "c".repeat(40); };
  const result = await runIssue(deps, cfg, ticket, live(), { specPr });
  assert.deepEqual([result.outcome, result.rounds], ["pass", 2]);
  assert.ok(prompts.at(-1)!.includes(knownGap));
});

test("a missing or malformed summary or checklist is saved as unknown and never changes the verdict", async () => {
  for (const [report, expected] of [
    ["", [null, null]],
    ["SUMMARY:\nCONFIRMED:\n", [null, null]],
    ["SUMMARY: Works.\n", ["Works.", null]],
    ["CONFIRMED: none\n", [null, []]],
    ["SUMMARY: Works.\nCONFIRMED: 1, the button\n", ["Works.", null]],
    ["SUMMARY: Works.\nCONFIRMED: all\n", ["Works.", null]],
    ["SUMMARY: Works,\nbut slowly.\nCONFIRMED: 2\n", [null, [2]]],
  ] as const) {
    assert.deepEqual((await savedRounds([report + "VERDICT: PASS"])).reported, [expected], report);
    const failed = await savedRounds([report + "VERDICT: FAIL", "VERDICT: PASS"]);
    assert.deepEqual(failed.rounds.map(r => r.pass), [false, true], report);
  }
});

test("a confirmed number that is not in the ticket's checklist is ignored", async () => {
  const report = "SUMMARY: Works.\nCONFIRMED: 0, 2, 4, 2\nVERDICT: PASS";
  assert.deepEqual((await savedRounds([report])).rounds[0]!.confirmed, [2]);
  assert.deepEqual((await savedRounds([report], "No checklist here.")).rounds[0]!.confirmed, []);
});

test("findings that look like the summary or checklist lines stay in the findings and leave the report alone", async () => {
  const bug = "## Bugs\n1. No file\n   Confirmed: ran export(), the folder stayed empty.";
  const note = "## Notes\n- Confirmed: the round 1 bug is fixed.";
  const quoted = "## Notes\nThe reviewer prints:\nCONFIRMED: 3";
  const { rounds, reported, prs } = await savedRounds([
    bug + "\nSUMMARY: No file is saved.\nCONFIRMED: 1\nVERDICT: FAIL EARLY",
    bug + "\nSUMMARY: No file is saved.\nVERDICT: FAIL", // no list of its own
    quoted + "\nSUMMARY: Half works.\nCONFIRMED: 1\nVERDICT: FAIL",
    note + "\nSUMMARY: Works.\nCONFIRMED: 1, 2\nVERDICT: PASS",
  ]);
  assert.deepEqual(reported, [["No file is saved.", [1]], ["No file is saved.", null], ["Half works.", [1]], ["Works.", [1, 2]]]);
  assert.deepEqual(rounds.map(r => r.findings), [bug, bug, quoted, note]);
  assert.match(prs[0]!.body, /Confirmed: the round 1 bug is fixed/);
});

test("a run keeps the model that each builder and reviewer started with", async () => {
  const ticket = { spec: null, ticket: "1" };
  const run = async (before = queuedRecord("proj", ticket, null, ""), extra: Parameters<typeof runIssue>[4] = {}) => {
    const f = fake({ verdicts: ["VERDICT: FAIL", "VERDICT: PASS"] });
    let record = before;
    f.deps.record = (_, e) => { record = applyEvent(record, e, "now"); };
    await runIssue(f.deps, cfg, ticket, live(), extra);
    return { record, models: [record.implementer!.startedWith?.model, ...record.rounds.map(r => r.startedWith?.model)] };
  };
  const { record, models } = await run();
  assert.deepEqual(models, ["builder-model", "reviewer-model-1", "reviewer-model-2"]);
  const carryOn = { threadId: record.implementer!.threadId, base: "before", rounds: [], after: "restart" as const };
  assert.equal((await run(record, { carryOn })).models[0], "builder-model");
  const { startedWith: _, ...old } = record.implementer!;
  assert.equal((await run({ ...record, implementer: old }, { carryOn })).models[0], undefined);
});
