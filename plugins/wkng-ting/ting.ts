// Ting's loop: pure control flow over injected tracker, pull-request, agent-thread and
// git operations, so every rule here is enforced by code and covered by tests.
import { ticketSections } from "./board.ts";
import { defaultSkills, INTERFACE_SKILL, type InterfaceCheck, type WorkerSkills } from "./execution-skills.ts";
import type { ticketStack } from "./stack.ts";
import type { ModelChoice } from "./model-choice.ts";
import { claimId, judge, openFindings, parseAnswers, type Claim } from "./findings.ts";
import { answerRules, carryOnPrompt, decisionPrompt, reconcilePrompt, retryPrompt, commitNudgePrompt, evidenceNudgePrompt, fixPrompt, implementerPrompt, reviewerPrompt, screenshotNudgePrompt, type EarlierReview } from "./prompts.ts";
import { canMerge, isTerraformState } from "./spec-rules.ts";
import { WorkerEnded } from "./worker-status.ts";
import { toKnow } from "./to-know.ts";
import { bugsIn, MAX_REVIEW_ROUNDS, runLabel, type LookLine, type RunEvent, type RunRecord, type RunTicket } from "./run-record.ts";

export const SPEC_STOPPED = "spec-stopped";
export const MAX_ISSUES_CAP = 3;
/** In the runs of December 2026, review fixes grew a change by 24% at most. */
const outgrown = (first: number, now: number) => now - first >= 200 && now > first * 1.5;
/** A fix this large gets a full review instead of one of only what it changed. */
const FULL_REVIEW_LINES = 200;
const SKIP_LABELS = ["in-progress", "needs-human", "blocked"];
const PROTECTED_BRANCHES = ["main", "master"];

export type Issue = {
  number: number;
  title: string;
  body: string;
  comments: string[];
};

/** The ticket and planning context supplied to both workers. */
export type Ticket = ({ kind: "github" } & Issue) | MarkdownTicket | TingTicket;
export type TingTicket = { kind: "ting"; spec: string; ticket: string; title: string; text: string; specText: string };
export type MarkdownTicket = {
  kind: "markdown";
  spec: string;
  /** `NN`, the board's id. */
  ticket: string;
  title: string;
  /** The whole file, Status line included. */
  text: string;
  /** Paths from the project root. */
  path: string;
  specPath: string;
  /** The spec's `spec.md` as the checkout has it (it may not be pushed); null when the spec has none. */
  specText: string | null;
};

export const ticketRun = (t: Ticket): RunTicket =>
  t.kind === "github" ? { ticket: String(t.number), spec: null } : { ticket: t.ticket, spec: t.spec };

/** The ticket's checklist items, read from its text. */
const checklistOf = (t: Ticket) => ticketSections(t.kind === "github" ? t.body : t.text)?.criteria.map(c => c.text) ?? [];

export type Candidate = { number: number; title: string; labels: string[] };

export type Workspace = { path: string; branch: string };

/** The GitHub calls Ting makes. Deliberately no merge. */
export type GitHubClient = AfkQueue & {
  getIssue(issue: number): Promise<Issue>;
  addLabel(issue: number, label: string): Promise<void>;
  removeLabel(issue: number, label: string): Promise<void>;
  comment(issue: number, body: string): Promise<void>;
  openPullRequest: PullRequests["openPullRequest"];
  findOpenPullRequest: PullRequests["findOpenPullRequest"];
  editPullRequestBody: PullRequests["editPullRequestBody"];
  branchExists: PullRequests["branchExists"];
  contains: PullRequests["contains"];
  /** The spec an issue is a sub-issue of, or null. */
  parentIssue(issue: number): Promise<{ number: number; title: string } | null>;
};

/** The nightly and CLI runs' source of GitHub issues. */
export type AfkQueue = {
  /** Open issues labelled `afk`, oldest first, pull requests excluded. */
  listAfkIssues(): Promise<Candidate[]>;
  openBlockerCount(issue: number): Promise<number>;
  openSubIssueCount(issue: number): Promise<number>;
};

/** Where tickets live: their text, and what a run tells the tracker as it goes. */
export type Tracker = {
  getTicket(t: RunTicket): Promise<Ticket>;
  started(t: RunTicket): Promise<void>;
  /** `report`: why it failed, written for a human. */
  failed(t: RunTicket, report: string): Promise<void>;
  passed(t: RunTicket): Promise<void>;
  stopped(t: RunTicket): Promise<void>;
};

type OpenPullRequest = { sha?: string; number: number; base: string; body: string };

export type PullRequests = {
  /** Returns the PR number. */
  openPullRequest(args: { draft?: boolean; head: string; base: string; title: string; body: string }): Promise<number>;
  /** The open PR from `head` in this repository, or null. */
  findOpenPullRequest(head: string): Promise<OpenPullRequest | null>;
  editPullRequestBody(pr: number, body: string): Promise<void>;
  branchExists(branch: string): Promise<boolean>;
  /** Whether the branch on GitHub already has the commit. */
  contains(branch: string, commit: string): Promise<boolean>;
};

/** A reviewed commit on its way to its PR. `expected`: the branch's tip before the push, null for a new branch. `body`: the ticket's part of the PR. */
export type PendingPublication = { branch: string; base: string; expected: string | null; tip: string; body: string };

/** Keeps a pending publication from before its push until the ticket is recorded as passed, so an interrupted one can be finished. */
export type PublicationStore = {
  load(): Promise<PendingPublication | null>;
  save(p: PendingPublication): Promise<void>;
  discard(): Promise<void>;
};

/** Shared spec branch or a single ticket branch within a GitHub stack. */
export type SpecPr = { stack?: ReturnType<typeof ticketStack>; planningPr?: number; docsCommit?: string; branch: string; base: string; title: string; managed?: { number: number; expected: string; threadId: string } };

/** GitHub issues carry a run's state as labels: in-progress while it runs, needs-human and a comment when it fails. */
export function githubTracker(github: GitHubClient): Tracker {
  const n = (t: RunTicket) => Number(t.ticket);
  return {
    getTicket: async (t) => ({ kind: "github", ...(await github.getIssue(n(t))) }),
    started: (t) => github.addLabel(n(t), "in-progress"),
    async failed(t, report) {
      await github.comment(n(t), report);
      await github.addLabel(n(t), "needs-human");
      await github.removeLabel(n(t), "in-progress");
    },
    async passed(t) {
      await github.removeLabel(n(t), "in-progress");
      await github.removeLabel(n(t), "afk"); // the PR is the next step; a human re-adds afk to retry
    },
    stopped: (t) => github.removeLabel(n(t), "in-progress"),
  };
}

/** Board runs report progress via the run store and never change GitHub issue labels. */
export function boardTracker(getTicket: (t: RunTicket) => Promise<MarkdownTicket | TingTicket>): Tracker {
  const nothing = async () => {};
  return { getTicket, started: nothing, failed: nothing, passed: nothing, stopped: nothing };
}

/** The prompt for a new worker, once it is known which provider it runs on. Without skills it uses the defaults. */
export type SkillPrompt = (skills?: WorkerSkills) => string;

export type TingDeps = {
  reservePublication?(): Promise<SpecPr>;
  /** Absent for stacked PRs and legacy markdown specs, which keep their own publication state. */
  publication?: PublicationStore;
  /** The project's checkout. Its object store has every worktree's commits. */
  checkout(): Promise<string>;
  /** The shared principles file reviews follow, or null when none is set. Throws when it cannot be read. */
  principles(): Promise<string | null>;
  tracker: Tracker;
  pulls: PullRequests;
  agents: {
    /** Starts from `origin/<from>`, fetched fresh; `base` is the commit it starts at. */
    spawnImplementer(ticket: Ticket, prompt: SkillPrompt, effort: string, from: string, expectedTip?: string, anchor?: string): Promise<{ threadId: string; base: string; startedWith: ModelChoice; skills?: WorkerSkills }>;
    spawnReviewer(ticket: Ticket, implementerId: string, baseBranch: string, round: number, prompt: SkillPrompt): Promise<{ threadId: string; startedWith: ModelChoice; skills?: WorkerSkills }>;
    /** Resolves when the thread is idle; throws on timeout, error, or abort. */
    waitIdle(threadId: string, timeoutMs: number): Promise<void>;
    /** A reviewer's report once it ended its review, however many turns that took, or null when it stopped without one. Throws like `waitIdle`. */
    waitReport(threadId: string, timeoutMs: number): Promise<string | null>;
    /** Without `effort` the thread keeps the one it has. */
    send(threadId: string, text: string, effort?: string): Promise<void>;
    output(threadId: string): Promise<string>;
    workspace(threadId: string): Promise<Workspace>;
    /** Why the evidence that the implementer left cannot be used, or null when it can. */
    evidenceProblem(implementer: Pick<CarryOn, "threadId">): Promise<string | null>;
    archive(threadId: string): Promise<void>;
    stop(threadId: string): Promise<void>;
  };
  git: {
    fetchParent(path: string, branch: string, expected: string, base: string): Promise<void>;
    requireAncestor(path: string, commit: string, tip: string): Promise<void>;
    isAncestor(path: string, commit: string, tip: string): Promise<boolean>;
    isClean(path: string): Promise<boolean>;
    head(path: string): Promise<string>;
    commitsAhead(path: string, base: string): Promise<number>;
    changedFiles(path: string, base: string, tip?: string): Promise<string[]>;
    /** Lines added plus removed between `base` and `tip`, lockfiles left out. */
    changedLines(path: string, base: string, tip: string): Promise<number>;
    /** Agent configuration at `tip` that differs from the merged branch `trunk`, or links outside itself. */
    unmergedAgentConfig(path: string, trunk: string, tip: string): Promise<string[]>;
    // Pushes exactly `commit` (the reviewed HEAD), not whatever the worktree points at now.
    push(path: string, commit: string, branch: string, expected?: string): Promise<void>;
  };
  /** Record a published ticket and update its held worktree. Return any notice for the spec thread. */
  landed(threadId: string, commit: string): Promise<string | null>;
  log(line: string): void;
  /** Each step of a ticket's run, for the Ting page's Run and Review tabs. */
  record(ticket: RunTicket, event: RunEvent): void;
};

export type TingConfig = {
  /** How hard the implementer thinks, for the build and every fix. */
  effort: string;
  /** What reviews do when the ticket changes interface files. Unset: nothing. */
  interfaceCheck?: InterfaceCheck;
  /** What the implementer saves about its change, including an evidence report. Default: screenshots only, without a report. */
  captureRules?: string;
  maxIssues: number;
  /** The branch PRs merge into. */
  baseBranch: string;
  implementerTimeoutMs: number;
  fixTimeoutMs: number;
  reviewerTimeoutMs: number;
};

export type RunResult =
  | { id: RunTicket; outcome: "pass"; pr: number; rounds: number }
  | { id: RunTicket; outcome: "fail"; reason: string; rounds: number }
  | { id: RunTicket; outcome: "approved"; commit: string; rounds: number }
  | { id: RunTicket; outcome: "changes"; updated: boolean; reason?: string; question?: Question; rounds: number }
  | { id: RunTicket; outcome: "stopped"; rounds: number };

/**
 * `decision`: a finding needs a product decision, so no fix can be sent.
 * `early`: a required check or the riskiest part failed, so the change itself was not reviewed.
 * `summary` and `confirmed`: see `runRound`. They never affect the rest.
 */
export type Verdict = { pass: boolean; decision: boolean; early: boolean; findings: string; look: LookLine[]; summary: string | null; confirmed: number[] | null; /** The disputed bugs it agrees are wrong. Missing when it did not say. */ falseAlarms?: string[] };

/** Files that change what a user sees, for which the implementer owes screenshots and a review can check the interface. */
const UI_FILE = /^(?!.*(?:\.test\.|\.spec\.|__tests__\/)).*\.(?:tsx|jsx|vue|svelte|css|scss|html)$/;
/** The reviewer's report of the interface check. */
const INTERFACE_LINE = /^[*`\s]*INTERFACE:/im;
const SCREENSHOT_LINE = /^[*`\s]*SCREENSHOTS:\s*(?:saved|none\b.*\w)/im;

const MAX_LOOK_LINES = 5;
const LOOK_HEADING = /^[#*\s]*where to look[*:\s]*$/i;
/** `path:line — note`, tolerating a list marker, backticks and an em, en or spaced hyphen dash. */
const LOOK_LINE = /^\s*(?:[-*]|\d+[.)])?\s*`?([^\s`:]+):(\d+)`?\s*(?:[—–]|\s-)\s*(.+?)\s*$/;

/** The skill that a worker says on its last line it could not load, or null. */
export function unavailableSkill(output: string, { skill, specialists }: Pick<WorkerSkills, "skill" | "specialists">) {
  const last = output.trimEnd().split("\n").at(-1)!.replace(/[*`]/g, "").trim();
  return last === `SKILL UNAVAILABLE: ${skill}` ? skill : specialists.find(name => last === `SPECIALIST UNAVAILABLE: ${name}`) ?? null;
}

/** What the agent asks the user, in one sentence, and what they need to know to answer. */
export type Question = { text: string; context: string };

/** The question an implementer stopped on, from the last lines of its reply, or null. */
function parseQuestion(output: string): Question | null {
  const found = /(?:^|\n)[*`]*QUESTION:[*`]*[ \t]*(\S[^\n]*?)[*`]*(?:\s*\n[*`]*CONTEXT:[*`]*[ \t]*([^\n]*?)[*`]*)?\s*$/.exec(output);
  return found && { text: found[1]!.trim(), context: found[2]?.trim() ?? "" };
}

/** The verdict on the output's last line, tolerating markdown bold, or null. */
function verdictLine(output: string) {
  const last = output.trimEnd().split("\n").at(-1)!.replace(/\*/g, "").trim();
  return /^VERDICT:\s*(PASS|FAIL|FAIL EARLY|DECIDE)$/i.exec(last)?.[1]!.toUpperCase() ?? null;
}

/** A line of the report just above the verdict, tolerating markdown bold. Findings can hold "Confirmed: …" in a list or indented. */
const REPORT_LINE = /^\**(SUMMARY|CONFIRMED|FALSE ALARMS):[*\s]*(.*?)(?:\*\*)?\s*$/;
const ITEM_NUMBERS = /^#?\d+(?:[\s,]+#?\d+)*\.?$/;

/** Takes the summary and the confirmed items off the end of a review. `items`: how many the ticket's checklist has. */
function takeReport(body: string[], items: number) {
  const report = new Map<string, string>();
  let end = body.length;
  for (; end > 0; end--) {
    const line = body[end - 1]!;
    const found = REPORT_LINE.exec(line);
    if (found && !report.has(found[1]!)) report.set(found[1]!, found[2]!);
    else if (line.trim()) break;
  }
  const list = report.get("CONFIRMED") ?? "";
  const numbers = ITEM_NUMBERS.test(list) ? list.match(/\d+/g)!.map(Number) : /^none\.?$/i.test(list) ? [] : null;
  const confirmed = numbers && [...new Set(numbers)].filter(n => n >= 1 && n <= items).sort((a, b) => a - b);
  const wrong = report.get("FALSE ALARMS");
  const falseAlarms = wrong === undefined ? undefined : (wrong.match(/\bR\d+-\d+\b/gi)?.map(id => id.toUpperCase()) ?? (/^none\.?$/i.test(wrong) ? [] : undefined));
  return { rest: body.slice(0, end), summary: report.get("SUMMARY") || null, confirmed, falseAlarms };
}

/** `items`: how many items the ticket's checklist has. */
export function parseVerdict(output: string, items = 0): Verdict {
  const lines = output.trimEnd().split("\n");
  const result = verdictLine(output);
  if (!result) return { pass: false, decision: false, early: false, findings: `Reviewer gave no verdict line.\n\n${output.trim()}`, look: [], summary: null, confirmed: null };
  const { rest: body, summary, confirmed, falseAlarms } = takeReport(lines.slice(0, -1), items);
  const heading = body.findIndex((l) => LOOK_HEADING.test(l));
  const look = (heading < 0 ? [] : body.slice(heading + 1))
    .map((l) => LOOK_LINE.exec(l))
    .filter((m) => m !== null)
    .slice(0, MAX_LOOK_LINES)
    .map((m) => ({ path: m[1]!, line: Number(m[2]), note: m[3]! }));
  const findings = (heading < 0 ? body : body.slice(0, heading)).join("\n").trim();
  return { pass: result === "PASS", decision: result === "DECIDE", early: result === "FAIL EARLY", findings, look, summary, confirmed, ...(falseAlarms && { falseAlarms }) };
}

export function formatResult(r: RunResult): string {
  const reviews = `${r.rounds} review${r.rounds === 1 ? "" : "s"}`;
  const label = runLabel(r.id);
  if (r.outcome === "pass") return `${label} PASS → PR #${r.pr} (${reviews})`;
  if (r.outcome === "approved") return `${label} APPROVED ${r.commit.slice(0, 8)} (${reviews})`;
  if (r.outcome === "changes") return `${label} CHANGES REQUESTED (${reviews})`;
  if (r.outcome === "stopped") return `${label} STOPPED (${reviews})`;
  return `${label} FAIL: ${r.reason}`;
}

export async function selectIssues(
  github: AfkQueue,
  max: number,
  only?: number,
): Promise<Candidate[]> {
  const cap = Math.max(0, Math.min(max, MAX_ISSUES_CAP));
  const picked: Candidate[] = [];
  for (const c of await github.listAfkIssues()) {
    if (picked.length >= cap) break;
    if (only !== undefined && c.number !== only) continue;
    if (c.labels.some((l) => SKIP_LABELS.includes(l))) continue;
    if ((await github.openBlockerCount(c.number)) > 0) continue;
    if ((await github.openSubIssueCount(c.number)) > 0) continue;
    picked.push(c);
  }
  return picked;
}

class IssueFailure extends Error {}

const defaultWorker = (role: keyof typeof defaultSkills): WorkerSkills => ({ skill: defaultSkills[role], specialists: [], interfaceSkill: INTERFACE_SKILL });

export async function runIssue(
  deps: TingDeps,
  cfg: TingConfig,
  id: RunTicket,
  signal: AbortSignal,
  opts: {
    /** A human's notes for a retry, passed to the implementer. */
    notes?: string;
    /** Finish the saved publication of an earlier run instead of implementing again. */
    resume?: boolean;
    reviewOnly?: ReviewOnly;
    /** Continue a run that a restart cut off, with the implementer it had. */
    carryOn?: CarryOn;
    /** Set: the run adds to its spec's PR instead of opening its own. */
    specPr?: SpecPr | null;
  } = {},
): Promise<RunResult> {
  const result = await runIssueSteps(deps, cfg, id, signal, opts.notes, opts.specPr ?? null, opts.reviewOnly, opts.resume, opts.carryOn);
  const managed = opts.specPr?.managed;
  if (managed) {
    const notes: string[] = [];
    if (result.pushed) {
      notes.push(`${id.ticket} merged at ${result.pushed.slice(0, 7)}.`);
      try {
        const notice = await deps.landed(managed.threadId, result.pushed);
        if (notice) notes.push(notice);
      } catch (error) {
        notes.push(`Spec sync failed: ${String(error)}`);
      }
    }
    if (result.outcome === "changes") notes.push(`${id.ticket} changes requested. Continue in the implementation thread.`);
    if (result.outcome === "fail") notes.push(`${id.ticket} failed: ${result.reason}`);
    if (result.outcome === "stopped") notes.push(`${id.ticket} stopped`);
    const line = notes.join(" ").replace(/\s+/g, " ").slice(0, 500);
    deps.log(line);
    if (signal.reason !== SPEC_STOPPED) {
      await deps.agents.send(managed.threadId, line).catch(error => deps.log(`Could not notify ${managed.threadId}: ${error}`));
    }
  }
  deps.record(
    id,
    {
      type: "done",
      outcome: result.outcome === "changes" ? { kind: "changes", updated: result.updated, ...(result.reason && { reason: result.reason }), ...(result.question && { question: result.question }) }
        : result.outcome === "approved" ? { kind: "approved", commit: result.commit }
        : result.outcome === "pass" ? { kind: "pass", pr: result.pr } : result.outcome === "fail" ? { kind: "fail", reason: result.reason } : { kind: "stopped" },
    },
  );
  return result;
}

type ReviewOnly = { threadId: string; branch: string; base: string; previousRounds: number; /** An earlier run's review that had the interface check. */ interfaceReview?: EarlierReview; /** The reviews this change already had. */ rounds?: RunRecord["rounds"]; /** Of the builder that takes the fixes. */ skills?: WorkerSkills };

/**
 * `after`: what the implementer's earlier work ended with. After a `restart` it goes on where it was, a `retry` also
 * gets five more reviews, and after an `answer` it is already at work, because the user wrote in its thread.
 */
export type CarryOn = { threadId: string; base: string; rounds: RunRecord["rounds"]; after: "restart" | "retry" | "answer"; skills?: WorkerSkills };

async function runIssueSteps(
  deps: TingDeps,
  cfg: TingConfig,
  n: RunTicket,
  signal: AbortSignal,
  notes: string | undefined,
  specPr: SpecPr | null,
  reviewOnly?: ReviewOnly,
  resume = false,
  carryOn?: CarryOn,
): Promise<RunResult & { pushed?: string }> {
  // A later PR edit or archive failure cannot undo a successful push.
  let pushed: string | undefined;
  const { tracker, agents, git } = deps;
  const label = runLabel(n);
  let rounds = 0;
  // An answered implementer is already at work, so a stop has to reach it from the start.
  let implId: string | undefined = carryOn?.threadId;
  let revId: string | undefined;
  // A manual review borrows an idle implementer; it is only ours to stop once we give it work.
  let implIsOurs = !reviewOnly;
  // Cleanup cannot invalidate a verdict or undo publication.
  const archive = (id: string) => agents.archive(id).catch(error => deps.log(`Could not archive ${id}: ${error}`));

  /** Give the implementer more work, with this run's effort. */
  const tell = async (id: string, text: string) => {
    await agents.send(id, text, cfg.effort);
    deps.record(n, { type: "effort", effort: cfg.effort });
  };

  // A worker that ran out of time is still working. Stop it before its slot goes to another ticket.
  const settled = async <T>(id: string, wait: Promise<T>) => {
    try {
      return await wait;
    } catch (error) {
      if (signal.aborted) throw error; // the abort path stops both workers
      const reason = error instanceof Error ? error.message : String(error);
      const left = await agents.stop(id).then(() => "", (e) => ` It may still be running: ${e instanceof Error ? e.message : String(e)}`);
      throw new IssueFailure(reason + left, { cause: error });
    }
  };

  /** One fresh reviewer's verdict on `commit`, or null when it was cut off before giving one. */
  async function review(ticket: Ticket, commit: string, files: number, branch: string, round: number, prompt: SkillPrompt, items: number): Promise<Verdict | null> {
    const { threadId: id, startedWith, skills } = await agents.spawnReviewer(ticket, implId!, branch, round, prompt);
    revId = id;
    deps.record(n, { type: "review-started", round, threadId: id, commit, files, startedWith });
    if (skills?.specialists.length) deps.record(n, { type: "specialists", names: skills.specialists });
    deps.log(`${label} reviewer ${id} round ${round}`);
    let report: string | null;
    try {
      report = await settled(id, agents.waitReport(id, cfg.reviewerTimeoutMs));
    } catch (error) {
      if (!(error instanceof IssueFailure && error.cause instanceof WorkerEnded)) throw error;
      deps.log(`${label} reviewer ${id} was cut off: ${error.message}`);
      return null;
    }
    try {
      signal.throwIfAborted();
      // Nothing reads what its sub-agents still do, so they must not go on.
      if (report === null) await agents.stop(id).catch(error => deps.log(`Could not stop ${id}: ${error}`));
      const out = report?.trim() ?? "";
      const { path } = await agents.workspace(id);
      if (!(await git.isClean(path)) || (await git.head(path)) !== commit) throw new IssueFailure("The reviewer modified files. Review discarded.");
      const missing = unavailableSkill(out, skills ?? defaultWorker("reviewSkill"));
      if (missing) throw new IssueFailure(`The reviewer could not load /${missing}. Check that its provider has the skill in this project.`);
      if (out.endsWith("VERDICT: INTERRUPTED")) throw new IssueFailure(`Review interrupted · ${out.split("\n")[0]!.slice(0, 300)}`);
      if (verdictLine(out)) return parseVerdict(out, items);
      deps.log(`${label} reviewer ${id} returned no verdict`);
      return null;
    } finally {
      if (!signal.aborted) {
        await archive(id);
        revId = undefined;
      }
    }
  }

  deps.record(n, { type: "started" });
  await tracker.started(n);
  try {
    const ticket = await tracker.getTicket(n);
    const checklist = checklistOf(ticket);
    if (!resume) await deps.publication?.discard(); // new work replaces it
    const pending = resume ? await deps.publication?.load() : null;
    if (pending) {
      const pr = await finishPublication(pending, ticket);
      await tracker.passed(n);
      return { id: n, outcome: "pass", pr, rounds };
    }
    // A spec's later tickets build on its earlier ones; its first starts from the base branch.
    let from = cfg.baseBranch;
    let existing: OpenPullRequest | null = null;
    let stack = specPr?.stack;
    if (stack?.saved && deps.reservePublication) {
      specPr = await deps.reservePublication();
      stack = specPr.stack;
    }
    if (stack?.saved) {
      const pr = await stack.publish(deps.pulls, specPr!.title, stack.saved, signal);
      await tracker.passed(n);
      return { id: n, outcome: "pass", pr, rounds };
    }
    let parent = await stack?.parent(signal);
    if (specPr && parent) {
      from = parent.base;
      if (specPr.branch === from || await deps.pulls.branchExists(specPr.branch))
        throw new IssueFailure(`Ticket branch ${specPr.branch} already exists. Check it before retrying.`);
    } else if (specPr) {
      if (specPr.branch === specPr.base) throw new IssueFailure("The spec PR head and base must be different branches.");
      from = specPr.base;
      if (specPr.planningPr || specPr.managed || await deps.pulls.branchExists(specPr.branch)) {
        existing = await matchingSpecPr(deps.pulls, specPr);
        if (!existing) {
          throw new IssueFailure(`${specPr.branch} exists without an open PR. Verify its base and open a PR to ${specPr.base} before retrying.`);
        }
        from = specPr.branch;
      }
    }
    await deps.principles(); // a wrong path should not cost an implementation first
    signal.throwIfAborted();
    const impl = reviewOnly ?? carryOn ?? await agents.spawnImplementer(ticket, own => implementerPrompt(ticket, notes, own?.skill, own?.specialists, cfg.captureRules, own?.standardsSkill), cfg.effort, from, parent?.parentTip ?? existing?.sha, parent?.anchor);
    implId = impl.threadId;
    const builderSkills = impl.skills ?? defaultWorker("ticketSkill");
    let base = impl.base;
    if (!reviewOnly && !carryOn) deps.record(n, { type: "effort", effort: cfg.effort });
    deps.record(n, { type: "implementer", threadId: implId, ...("startedWith" in impl && { startedWith: impl.startedWith }) });
    deps.log(`${label} implementer ${implId} ${carryOn ? "continues" : "started"}`);
    if (!reviewOnly && builderSkills.specialists.length) deps.record(n, { type: "specialists", names: builderSkills.specialists });
    if (carryOn?.after === "restart") await tell(implId, carryOnPrompt());
    if (carryOn?.after === "retry") await tell(implId, retryPrompt(ticket));
    /** The implementer can stop to ask the user something. Only a Ting ticket goes on by itself after the answer. */
    const asked = async (id: string) => ticket.kind === "ting" ? parseQuestion(await agents.output(id)) : null;
    const waitForAnswer = (question: Question) => ({ id: n, outcome: "changes" as const, updated: false, reason: question.text, question, rounds });
    let { unanswered, claims }: ReturnType<typeof openFindings> = ticket.kind === "ting" ? openFindings(reviewOnly?.rounds ?? carryOn?.rounds ?? []) : { unanswered: null, claims: [] };
    /** Keep what the implementer says about the last review, once its latest reply says it. */
    const hearAnswers = async (id: string) => {
      if (!unanswered) return;
      const { round } = unanswered, answers = parseAnswers(await agents.output(id), unanswered.bugs);
      if (!answers.length) return;
      deps.record(n, { type: "answers", round, answers });
      claims.push(...answers.filter(a => a.wrong).map(({ bug, reason }): Claim => ({ round, bug, reason })));
      unanswered = null;
    };
    if (!reviewOnly) {
      await settled(implId, agents.waitIdle(implId, cfg.implementerTimeoutMs));
      const question = await asked(implId);
      if (question) return waitForAnswer(question);
      const missing = unavailableSkill(await agents.output(implId), builderSkills);
      if (missing) throw new IssueFailure(`The implementer could not load /${missing}. Check that the skill exists on the branch this run started from, or remove it from the ticket.`);
    }
    signal.throwIfAborted();
    await hearAnswers(implId);
    const ws = await agents.workspace(implId);
    if (reviewOnly && ws.branch !== reviewOnly.branch) throw new IssueFailure("The implementation branch changed.");
    deps.record(n, { type: "worktree", branch: ws.branch });
    let checked = await ensureCommitted(implId, ws, base, ticket.kind);
    if (!reviewOnly && checked.paths.some(path => UI_FILE.test(path)) && !SCREENSHOT_LINE.test(await agents.output(implId))) {
      await tell(implId, screenshotNudgePrompt(cfg.captureRules));
      await settled(implId, agents.waitIdle(implId, cfg.fixTimeoutMs));
      checked = await ensureCommitted(implId, ws, base, ticket.kind);
    }

    /** What each earlier review of this same change found, oldest first. */
    const completed = carryOn?.rounds.filter(r => r.finishedAt) ?? [];
    let earlier: EarlierReview[] = reviewOnly?.interfaceReview ? [reviewOnly.interfaceReview]
      : completed.map(r => ({ round: r.round, findings: r.findings ?? "" }));
    let interfaceDone = !!reviewOnly?.interfaceReview || completed.some(r => r.interfaceChecked);
    let interfaceRequested = false;
    /** The last commit whose review was completed. Unset: the next round reviews the whole change. */
    let reviewed: string | undefined;
    /** The change's size when its first review started. */
    let firstLines: number | undefined;
    const first = reviewOnly ? reviewOnly.previousRounds + 1 : (completed.at(-1)?.round ?? 0) + 1;
    // A restart does not buy a ticket more reviews, except the one that its last fix still needs.
    let limit = carryOn && carryOn.after !== "retry" ? Math.max(first, MAX_REVIEW_ROUNDS) : first + MAX_REVIEW_ROUNDS - 1;
    let reserved = false;
    let reconciled: string | undefined;
    let evidenceAsked = false;
    for (let round = first; round <= limit; round++) {
      rounds = round;
      const rules = reviewOnly || evidenceAsked ? undefined : cfg.captureRules;
      const problem = rules && await agents.evidenceProblem(impl);
      if (problem) {
        evidenceAsked = true;
        await tell(implId, evidenceNudgePrompt(problem, rules));
        await settled(implId, agents.waitIdle(implId, cfg.fixTimeoutMs));
        checked = await ensureCommitted(implId, ws, base, ticket.kind);
      }
      const implHead = checked.tip;
      if (reviewOnly) {
        await git.requireAncestor(ws.path, base, implHead);
        if (!checked.files) throw new IssueFailure("No committed changes to review.");
      }
      if (reconciled) {
        await git.requireAncestor(ws.path, base, implHead);
        await git.requireAncestor(ws.path, reconciled, implHead);
        if (!checked.files) throw new IssueFailure("No ticket changes remain after reconciliation.");
      }
      signal.throwIfAborted();
      // The reviewer starts in this branch and follows its settings, instructions and skills. Only merged versions
      // may judge the change, including edits that an earlier ticket left on a shared or stacked branch.
      const edited = await git.unmergedAgentConfig(ws.path, specPr?.base ?? cfg.baseBranch, implHead);
      if (edited.length)
        throw new IssueFailure(`An automated review cannot be trusted. This branch has unmerged agent configuration (${edited.slice(0, 3).join(", ")}). Review it by hand, or merge those files first.`);
      signal.throwIfAborted();
      const principles = await deps.principles();
      // A fix that rewrote reviewed commits can drop work without the diff showing it.
      const small = reviewed && await git.isAncestor(ws.path, reviewed, implHead) &&
        await git.changedLines(ws.path, reviewed, implHead) < FULL_REVIEW_LINES;
      const since = small ? reviewed : undefined;
      const interfaceStep = !interfaceDone && checked.paths.some(path => UI_FILE.test(path)) ? cfg.interfaceCheck : undefined;
      const checkInterface = interfaceStep === "run";
      if (checkInterface && !interfaceRequested) {
        deps.record(n, { type: "specialists", names: [INTERFACE_SKILL] });
        interfaceRequested = true;
      }
      signal.throwIfAborted();
      const reviewOnce = () => review(ticket, implHead, checked.files, ws.branch, round,
        own => reviewerPrompt(ticket, ws.branch, base, round, limit, own?.skill, own?.specialists, { earlier, since, principles, interfaceStep, interfaceSkill: own?.interfaceSkill, standardsSkill: own?.standardsSkill, checklist, notes, claims }), checklist.length);
      // A reviewer changes nothing, so one that was cut off can safely be replaced. Once.
      const verdict = await reviewOnce() ?? await reviewOnce();
      if (!verdict) throw new IssueFailure("Review interrupted twice. The reviewers returned no valid verdict.");

      signal.throwIfAborted();
      if (!verdict.early) reviewed = implHead;
      if (checkInterface && !verdict.early) {
        const reported = INTERFACE_LINE.test(verdict.findings);
        // A question can stop a review before the check. Any other verdict here means it reached the end.
        interfaceDone = reported || !verdict.decision;
        if (!reported && interfaceDone) verdict.findings = `INTERFACE: unknown, the reviewer did not say whether it checked the changed screens.\n\n${verdict.findings}`;
      }
      const bugs = verdict.pass ? 0 : bugsIn(verdict.findings);
      deps.record(n, { type: "review", round, bugs, pass: verdict.pass, findings: verdict.findings, look: verdict.look, summary: verdict.summary, confirmed: verdict.confirmed, ...(checklist.length && { checklist }), ...(checkInterface && interfaceDone && { interfaceChecked: true }) });
      const judgements = judge(claims, verdict.falseAlarms, verdict.findings);
      if (judgements.length) deps.record(n, { type: "judged", judgements });
      claims = claims.filter(c => !judgements.some(j => claimId(j) === claimId(c)));
      unanswered = !verdict.pass && bugs && ticket.kind === "ting" ? { round, bugs } : null;

      if (reviewOnly) {
        if (await git.head(ws.path) !== implHead || !(await git.isClean(ws.path)))
          throw new IssueFailure("The implementation changed during review. Request a fresh review.");
        // Without a destination nothing here is pushed, so fixes would only drift from the open PR.
        if (!specPr) return verdict.pass ? { id: n, outcome: "approved", commit: implHead, rounds } : { id: n, outcome: "changes", updated: false, rounds };
      }
      if (verdict.pass) {
        if (deps.reservePublication && !reserved) {
          deps.record(n, { type: "publishing-wait" });
          const latest = await deps.reservePublication();
          reserved = true;
          if (!specPr || specPr.branch !== latest.branch || specPr.base !== latest.base || !!stack !== !!latest.stack)
            throw new IssueFailure("Spec destination changed during review.");
          specPr = latest;
          stack = latest.stack;
          parent = await stack?.parent(signal);
          const current = stack ? null : await matchingSpecPr(deps.pulls, latest);
          if (existing && current?.number !== existing.number)
            throw new IssueFailure("Spec PR changed during review.");
          if (!existing && current && !latest.planningPr)
            throw new IssueFailure("Unexpected PR on the spec branch. Verify it before retrying.");
          existing = current;
          const tip = parent?.parentTip ?? current?.sha;
          if (current && !tip) throw new IssueFailure("Missing PR head.");
          if (tip && tip !== base) {
            deps.record(n, { type: "reconciling" });
            await git.fetchParent(ws.path, parent?.base ?? latest.branch, tip, base);
            signal.throwIfAborted();
            implIsOurs = true;
            await tell(implId, reconcilePrompt(tip));
            await settled(implId, agents.waitIdle(implId, cfg.fixTimeoutMs));
            signal.throwIfAborted();
            const question = await asked(implId);
            if (question) return waitForAnswer(question);
            base = tip;
            deps.record(n, { type: "base", commit: base });
            checked = await ensureCommitted(implId, ws, base, ticket.kind);
            reconciled = implHead;
            limit = round + MAX_REVIEW_ROUNDS;
            earlier = [{ round, findings: verdict.findings }]; // no bugs, but its known gaps belong in the PR too
            reviewed = undefined;
            firstLines = undefined;
            continue;
          }
        }
        deps.record(n, { type: "pushing" });
        const head = specPr?.branch ?? ws.branch;
        if (PROTECTED_BRANCHES.includes(head)) {
          throw new IssueFailure(`refusing to push protected branch ${head}`);
        }
        if (stack && parent && specPr) {
          const body = ticketSection(ticket, await agents.output(implId), verdict.findings, round, checked.paths);
          await stack.verify(parent, signal);
          signal.throwIfAborted();
          await git.push(ws.path, implHead, head, "0".repeat(implHead.length));
          const publication = { base: parent.base, parentTip: parent.parentTip, tip: implHead, body };
          stack.remember(publication);
          const pr = await stack.publish(deps.pulls, specPr.title, publication, signal);
          await tracker.passed(n);
          if (!reviewOnly) await archive(implId);
          return { id: n, outcome: "pass", pr, rounds };
        }
        const open = specPr ? await matchingSpecPr(deps.pulls, specPr) : null;
        if (existing && open?.number !== existing.number) {
          throw new IssueFailure(`PR #${existing.number} changed or closed during review. Refusing to push ${head}.`);
        }
        // Not forced: on a spec branch that moved since `from` was fetched, the push fails.
        signal.throwIfAborted();
        if (reserved && open?.number !== existing?.number) throw new IssueFailure("Spec PR changed before publication.");
        const expected = reserved ? (open ? base : "0".repeat(implHead.length))
          : specPr?.managed?.expected ?? (specPr?.planningPr ? base : undefined);
        const implSummary = await agents.output(implId);
        const publication: PendingPublication = {
          branch: head, base: specPr?.base ?? cfg.baseBranch, expected: expected ?? open?.sha ?? null, tip: implHead,
          body: (specPr ? ticketSection : prBody)(ticket, implSummary, verdict.findings, round, checked.paths),
        };
        await deps.publication?.save(publication);
        await git.push(ws.path, implHead, head, expected);
        if (specPr?.managed) pushed = implHead;
        const pr = await recordInPr(deps.pulls, specPr, open, publication, ticket);
        await tracker.passed(n);
        if (!reviewOnly) await archive(implId);
        return { ...(pushed && { pushed }), id: n, outcome: "pass", pr, rounds };
      }

      const { findings } = verdict;
      if (verdict.decision) {
        const reason = "A bug needs your decision.";
        if (ticket.kind === "ting") {
          // The user answers in the implementer's thread, so it has to know what the review found.
          implIsOurs = true;
          await tell(implId, decisionPrompt(findings, answerRules));
          await settled(implId, agents.waitIdle(implId, cfg.fixTimeoutMs));
          signal.throwIfAborted();
          return waitForAnswer(await asked(implId) ?? { text: verdict.summary ?? reason, context: "" });
        }
        await tracker.failed(n, failComment(`${reason}\n\n${findings}`, rounds, implId));
        return { id: n, outcome: "changes", updated: false, reason, rounds };
      }
      earlier.push({ round, findings });
      firstLines ??= await git.changedLines(ws.path, base, implHead);

      deps.record(n, { type: "fixing" });
      signal.throwIfAborted();
      implIsOurs = true;
      await tell(implId, fixPrompt(findings, builderSkills.skill, ticket.kind === "ting" ? answerRules : ""));
      await settled(implId, agents.waitIdle(implId, cfg.fixTimeoutMs));
      signal.throwIfAborted();
      const missing = unavailableSkill(await agents.output(implId), builderSkills);
      if (missing) throw new IssueFailure(`The implementer could not load /${missing} for its fixes. Check that its provider has the skill in this project.`);
      await hearAnswers(implId);
      const question = await asked(implId);
      if (question) return waitForAnswer(question);
      checked = await ensureCommitted(implId, ws, base, ticket.kind);
      const lines = await git.changedLines(ws.path, base, checked.tip);
      if (outgrown(firstLines, lines)) {
        const reason = `Review fixes grew the change from ${firstLines} to ${lines} lines. Check that they stay within the ticket.`;
        await tracker.failed(n, failComment(`${reason}\n\n${findings}`, rounds, implId));
        return { id: n, outcome: "changes", updated: true, reason, rounds };
      }
      if (round === limit) {
        const updated = checked.tip !== implHead;
        const note = updated ? "Follow-up commits await review." : "Check the findings in the implementation thread.";
        await tracker.failed(n, failComment(`Changes requested. ${note}\n\n${findings}`, rounds, implId));
        return { id: n, outcome: "changes", updated, rounds };
      }
    }
    throw new IssueFailure("No review completed.");
  } catch (error) {
    if (signal.aborted) {
      await Promise.all([revId, implIsOurs ? implId : undefined].map(id => id && agents.stop(id).catch(error => deps.log(`Could not stop ${id}: ${error}`))));
      if (revId) await agents.archive(revId).catch(error => deps.log(String(error)));
      await tracker.stopped(n);
      return { ...(pushed && { pushed }), id: n, outcome: "stopped", rounds };
    }
    const message = error instanceof Error ? error.message : String(error);
    const [reason] = message.split("\n");
    await tracker.failed(n, failComment(message, rounds, implId));
    return { ...(pushed && { pushed }), id: n, outcome: "fail", reason, rounds };
  }

  /** Do what is left of a publication: the push may have reached GitHub, and so may the PR. */
  async function finishPublication(p: PendingPublication, ticket: Ticket): Promise<number> {
    if (deps.reservePublication) specPr = await deps.reservePublication();
    if (specPr && (specPr.branch !== p.branch || specPr.base !== p.base))
      throw new IssueFailure(`This ticket was being published to ${p.branch} for ${p.base}. Restore that destination before retrying.`);
    deps.record(n, { type: "pushing" });
    const open = specPr ? await matchingSpecPr(deps.pulls, specPr) : await deps.pulls.findOpenPullRequest(p.branch);
    if (!(await deps.pulls.contains(p.branch, p.tip))) {
      const isNew = p.expected === null || /^0+$/.test(p.expected);
      const unmoved = open ? open.sha === p.expected : isNew && !(await deps.pulls.branchExists(p.branch));
      if (!unmoved) {
        await deps.publication?.discard();
        throw new IssueFailure(`${p.branch} moved before ${p.tip.slice(0, 8)} was pushed. ${ticket.kind === "ting" ? "Re-review the ticket to bring it up to date and publish it." : "Retry to implement the ticket on the new tip."}`);
      }
      signal.throwIfAborted();
      await git.push(await deps.checkout(), p.tip, p.branch, p.expected ?? undefined);
    }
    return recordInPr(deps.pulls, specPr, open, p, ticket);
  }

  async function ensureCommitted(threadId: string, ws: Workspace, base: string, kind: Ticket["kind"]) {
    const ok = async () =>
      (await deps.git.isClean(ws.path)) &&
      (await deps.git.commitsAhead(ws.path, base)) > 0;
    if (!(await ok())) {
      if (!implIsOurs) throw new IssueFailure("Commit your changes and leave the implementation worktree clean before re-review.");
      await tell(threadId, commitNudgePrompt());
      await settled(threadId, agents.waitIdle(threadId, cfg.fixTimeoutMs));
      if (!(await ok())) throw new IssueFailure("implementer left no clean commits");
    }
    const tip = await deps.git.head(ws.path);
    const files = await deps.git.changedFiles(ws.path, base, tip);
    if (kind === "ting" && files.some(path => path.startsWith(".scratch/"))) {
      throw new IssueFailure("Shared tickets cannot publish .scratch files.");
    }
    if (files.some(isTerraformState)) throw new IssueFailure("Change touches Terraform state.");
    return { tip, files: files.length, paths: files };
  }
}

/** A GitHub issue's PR closes it; a markdown ticket's commit closes it by setting `Status: resolved`. */
function closesLine(ticket: Ticket): string {
  if (ticket.kind === "ting") return `Implements Ting ticket ${ticket.ticket}.`;
  return ticket.kind === "github" ? `Closes #${ticket.number}` : `Implements \`${ticket.path}\` (${ticket.spec}/${ticket.ticket}); its commit sets the ticket \`Status: resolved\`.`;
}

const FOOTER = "_Opened by Ting. Not merged automatically._";

function prBody(ticket: Ticket, implSummary: string, findings: string, rounds: number, paths: string[]): string {
  return [
    closesLine(ticket),
    "",
    "## To know",
    "",
    toKnow(implSummary, findings, paths),
    "",
    "## Implementer summary",
    "",
    implSummary.trim() || "(none)",
    "",
    `## Review (passed in round ${rounds})`,
    "",
    findings.trim() || "No findings.",
    "",
    FOOTER,
  ].join("\n");
}

const SECTION_PART = 4000;
/** GitHub refuses a longer PR body. */
const PR_BODY_MAX = 65_536;
const clip = (text: string) => (text.length > SECTION_PART ? `${text.slice(0, SECTION_PART)}\n\n(cut)` : text);

function sectionHeading(ticket: Ticket): string {
  const label = ticket.kind === "github" ? `#${ticket.number}` : `${ticket.spec}/${ticket.ticket}`;
  return `## ${label}: ${ticket.title}`;
}

/** One ticket's part of its spec's PR. */
function ticketSection(ticket: Ticket, implSummary: string, findings: string, rounds: number, paths: string[]): string {
  return [
    sectionHeading(ticket),
    "",
    closesLine(ticket),
    "",
    "### To know",
    "",
    toKnow(implSummary, findings, paths),
    "",
    "### Implementer summary",
    "",
    clip(implSummary.trim()) || "(none)",
    "",
    `### Review (passed in round ${rounds})`,
    "",
    clip(findings.trim()) || "No findings.",
  ].join("\n");
}

async function matchingSpecPr(pulls: PullRequests, specPr: SpecPr) {
  const open = await pulls.findOpenPullRequest(specPr.branch);
  if (specPr.planningPr && open?.number !== specPr.planningPr)
    throw new IssueFailure(`Planning PR #${specPr.planningPr} changed or closed. Check the spec before running tickets.`);
  if (specPr.managed) {
    const { number, expected } = specPr.managed;
    if (open?.number !== number) throw new IssueFailure(`PR #${number} changed or closed. Refusing to push ${specPr.branch}.`);
    if (!canMerge(expected, open.sha ?? null)) {
      throw new IssueFailure(`Remote ${specPr.branch} moved. Expected ${expected}, found ${open.sha ?? "no tip"}. Refusing to merge.`);
    }
  }
  if (open && open.base !== specPr.base) {
    throw new IssueFailure(`PR #${open.number} targets ${open.base}, expected ${specPr.base}. Refusing to push ${specPr.branch}.`);
  }
  return open;
}

/** Open the PR for a pushed commit, or add the ticket to its spec's open PR unless an earlier attempt did. Returns its number. */
async function recordInPr(pulls: PullRequests, specPr: SpecPr | null, open: OpenPullRequest | null, p: PendingPublication, ticket: Ticket): Promise<number> {
  if (!specPr) return open?.number ?? pulls.openPullRequest({ head: p.branch, base: p.base, title: ticket.title, body: p.body });
  const mark = `<!-- ting:${p.tip} -->`;
  const section = `${p.body}\n\n${mark}`;
  if (!open) {
    const intro = `${FOOTER} One PR for this spec: each ticket Ting finishes adds its commits and a section below.`;
    return pulls.openPullRequest({ head: p.branch, base: p.base, title: specPr.title, body: `${intro}\n\n${section}` });
  }
  if (!open.body.includes(mark)) {
    const add = (text: string) => `${open.body.trimEnd()}\n\n${text}`;
    const full = add(section);
    await pulls.editPullRequestBody(open.number, full.length <= PR_BODY_MAX ? full
      : add([sectionHeading(ticket), closesLine(ticket), "This PR's description is full. The summary and review are in Ting.", mark].join("\n\n")));
  }
  return open.number;
}

function failComment(message: string, rounds: number, implId: string | undefined): string {
  return [
    "> *This was generated by AI.*",
    "",
    "**Ting stopped on this issue and needs a human.**",
    "",
    `Reviews run: ${rounds}. Implementer thread: ${implId ?? "(not started)"}.`,
    "",
    "<details><summary>Why</summary>",
    "",
    message.slice(0, 60_000),
    "",
    "</details>",
  ].join("\n");
}

export async function runTing(
  deps: TingDeps,
  github: AfkQueue,
  cfg: TingConfig,
  signal: AbortSignal,
  only?: number,
): Promise<RunResult[]> {
  const picked = await selectIssues(github, cfg.maxIssues, only);
  if (!picked.length) {
    deps.log("no eligible afk issues");
    return [];
  }
  deps.log(`selected ${picked.map((c) => `#${c.number}`).join(", ")}`);
  const results = await Promise.all(picked.map((c) => runIssue(deps, cfg, { ticket: String(c.number), spec: null }, signal)));
  for (const r of results) deps.log(formatResult(r));
  return results;
}
