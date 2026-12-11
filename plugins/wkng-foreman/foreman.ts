// The foreman loop: pure control flow over injected GitHub, agent-thread and git
// operations, so every rule here is enforced by code and covered by tests.
import { commitNudgePrompt, fixPrompt, implementerPrompt, reviewerPrompt } from "./prompts.ts";
import type { LookLine, RunEvent } from "./run-record.ts";

export const MAX_ISSUES_CAP = 3;
export const MAX_REVIEW_ROUNDS = 2;
const SKIP_LABELS = ["in-progress", "needs-human", "blocked"];
const PROTECTED_BRANCHES = ["main", "master"];
const FORBIDDEN_PATH = /^infra\/|\.tfstate/i; // i: macOS paths are case-insensitive

export type Issue = {
  number: number;
  title: string;
  body: string;
  comments: string[];
};

export type Candidate = { number: number; title: string; labels: string[] };

export type Workspace = { path: string; branch: string };

export type ForemanDeps = {
  github: {
    /** Open issues labelled `afk`, oldest first, pull requests excluded. */
    listAfkIssues(): Promise<Candidate[]>;
    openBlockerCount(issue: number): Promise<number>;
    openSubIssueCount(issue: number): Promise<number>;
    getIssue(issue: number): Promise<Issue>;
    addLabel(issue: number, label: string): Promise<void>;
    removeLabel(issue: number, label: string): Promise<void>;
    comment(issue: number, body: string): Promise<void>;
    /** Returns the PR number. */
    openPullRequest(args: { head: string; title: string; body: string }): Promise<number>;
  };
  agents: {
    spawnImplementer(issue: Issue, prompt: string): Promise<string>;
    spawnReviewer(issue: Issue, baseBranch: string, round: number, prompt: string): Promise<string>;
    /** Resolves when the thread is idle; throws on timeout, error, or abort. */
    waitIdle(threadId: string, timeoutMs: number): Promise<void>;
    send(threadId: string, text: string): Promise<void>;
    output(threadId: string): Promise<string>;
    workspace(threadId: string): Promise<Workspace>;
    archive(threadId: string): Promise<void>;
    stop(threadId: string): Promise<void>;
  };
  git: {
    isClean(path: string): Promise<boolean>;
    head(path: string): Promise<string>;
    commitsAhead(path: string, base: string): Promise<number>;
    changedFiles(path: string, base: string): Promise<string[]>;
    // Pushes exactly `commit` (the reviewed HEAD), not whatever the worktree points at now.
    push(path: string, commit: string, branch: string): Promise<void>;
  };
  log(line: string): void;
  /** Each step of a ticket's run, for the Foreman page's Run and Review tabs. */
  record(issue: number, event: RunEvent): void;
};

export type ForemanConfig = {
  maxIssues: number;
  baseRef: string;
  implementerTimeoutMs: number;
  fixTimeoutMs: number;
  reviewerTimeoutMs: number;
};

export type IssueResult =
  | { issue: number; outcome: "pass"; pr: number; rounds: number }
  | { issue: number; outcome: "fail"; reason: string; rounds: number }
  | { issue: number; outcome: "stopped"; rounds: number };

export type Verdict = { pass: boolean; findings: string; look: LookLine[] };

const MAX_LOOK_LINES = 5;
const LOOK_HEADING = /^[#*\s]*where to look[*:\s]*$/i;
/** `path:line — note`, tolerating a list marker, backticks and an em, en or spaced hyphen dash. */
const LOOK_LINE = /^\s*(?:[-*]|\d+[.)])?\s*`?([^\s`:]+):(\d+)`?\s*(?:[—–]|\s-)\s*(.+?)\s*$/;

export function parseVerdict(output: string): Verdict {
  const lines = output.trimEnd().split("\n");
  const last = (lines.at(-1) ?? "").trim().replace(/\*/g, "");
  const match = /^VERDICT:\s*(PASS|FAIL)$/i.exec(last);
  if (!match) return { pass: false, findings: `Reviewer gave no verdict line.\n\n${output.trim()}`, look: [] };
  const body = lines.slice(0, -1);
  const heading = body.findIndex((l) => LOOK_HEADING.test(l));
  const look = (heading < 0 ? [] : body.slice(heading + 1))
    .map((l) => LOOK_LINE.exec(l))
    .filter((m) => m !== null)
    .slice(0, MAX_LOOK_LINES)
    .map((m) => ({ path: m[1]!, line: Number(m[2]), note: m[3]! }));
  const findings = (heading < 0 ? body : body.slice(0, heading)).join("\n").trim();
  return { pass: match[1]!.toUpperCase() === "PASS", findings, look };
}

export function formatResult(r: IssueResult): string {
  const reviews = `${r.rounds} review${r.rounds === 1 ? "" : "s"}`;
  if (r.outcome === "pass") return `#${r.issue} PASS → PR #${r.pr} (${reviews})`;
  if (r.outcome === "stopped") return `#${r.issue} STOPPED (${reviews})`;
  return `#${r.issue} FAIL → needs-human: ${r.reason}`;
}

export async function selectIssues(
  deps: ForemanDeps,
  max: number,
  only?: number,
): Promise<Candidate[]> {
  const cap = Math.max(0, Math.min(max, MAX_ISSUES_CAP));
  const picked: Candidate[] = [];
  for (const c of await deps.github.listAfkIssues()) {
    if (picked.length >= cap) break;
    if (only !== undefined && c.number !== only) continue;
    if (c.labels.some((l) => SKIP_LABELS.includes(l))) continue;
    if ((await deps.github.openBlockerCount(c.number)) > 0) continue;
    if ((await deps.github.openSubIssueCount(c.number)) > 0) continue;
    picked.push(c);
  }
  return picked;
}

class IssueFailure extends Error {}

export async function runIssue(
  deps: ForemanDeps,
  cfg: ForemanConfig,
  candidate: Candidate,
  signal: AbortSignal,
  /** A human's notes for a retry, passed to the implementer. */
  notes?: string,
): Promise<IssueResult> {
  const result = await runIssueSteps(deps, cfg, candidate, signal, notes);
  deps.record(
    result.issue,
    {
      type: "done",
      outcome: result.outcome === "pass" ? { kind: "pass", pr: result.pr } : result.outcome === "fail" ? { kind: "fail", reason: result.reason } : { kind: "stopped" },
    },
  );
  return result;
}

async function runIssueSteps(
  deps: ForemanDeps,
  cfg: ForemanConfig,
  candidate: Candidate,
  signal: AbortSignal,
  notes: string | undefined,
): Promise<IssueResult> {
  const n = candidate.number;
  const { github, agents, git } = deps;
  let rounds = 0;
  let implId: string | undefined;
  let revId: string | undefined;

  deps.record(n, { type: "started" });
  await github.addLabel(n, "in-progress");
  try {
    const issue = await github.getIssue(n);
    implId = await agents.spawnImplementer(issue, implementerPrompt(issue, notes));
    deps.record(n, { type: "implementer", threadId: implId });
    deps.log(`#${n} implementer ${implId} started`);
    await agents.waitIdle(implId, cfg.implementerTimeoutMs);
    const ws = await agents.workspace(implId);
    deps.record(n, { type: "worktree", branch: ws.branch });
    await ensureCommitted(implId, ws);

    let findings = "";
    for (let round = 1; round <= MAX_REVIEW_ROUNDS; round++) {
      rounds = round;
      const implHead = await git.head(ws.path);
      revId = await agents.spawnReviewer(
        issue,
        ws.branch,
        round,
        reviewerPrompt(issue, ws.branch, round, MAX_REVIEW_ROUNDS),
      );
      deps.record(n, { type: "review-started", round, threadId: revId, files: (await git.changedFiles(ws.path, cfg.baseRef)).length });
      deps.log(`#${n} reviewer ${revId} round ${round}`);
      let verdict: Verdict;
      try {
        await agents.waitIdle(revId, cfg.reviewerTimeoutMs);
        const out = await agents.output(revId);
        const revWs = await agents.workspace(revId);
        const untouched =
          (await git.isClean(revWs.path)) && (await git.head(revWs.path)) === implHead;
        verdict = untouched
          ? parseVerdict(out)
          : { pass: false, findings: "The reviewer modified files; its review was discarded.", look: [] };
      } finally {
        await agents.archive(revId);
        revId = undefined;
      }

      deps.record(n, { type: "review", round, pass: verdict.pass, findings: verdict.findings, look: verdict.look });

      if (verdict.pass) {
        deps.record(n, { type: "pushing" });
        if (PROTECTED_BRANCHES.includes(ws.branch)) {
          throw new IssueFailure(`refusing to push protected branch ${ws.branch}`);
        }
        await git.push(ws.path, implHead, ws.branch);
        const implSummary = await agents.output(implId);
        const pr = await github.openPullRequest({
          head: ws.branch,
          title: issue.title,
          body: prBody(n, implSummary, verdict.findings, round),
        });
        await github.removeLabel(n, "in-progress");
        await github.removeLabel(n, "afk"); // the PR is the next step; a human re-adds afk to retry
        await agents.archive(implId);
        return { issue: n, outcome: "pass", pr, rounds };
      }

      findings = verdict.findings;
      if (round === MAX_REVIEW_ROUNDS) break;
      deps.record(n, { type: "fixing" });
      await agents.send(implId, fixPrompt(findings));
      await agents.waitIdle(implId, cfg.fixTimeoutMs);
      await ensureCommitted(implId, ws);
    }
    throw new IssueFailure(`review failed after ${MAX_REVIEW_ROUNDS} rounds\n\n${findings}`);
  } catch (error) {
    if (signal.aborted) {
      for (const id of [revId, implId]) if (id) await agents.stop(id).catch(() => {});
      await github.removeLabel(n, "in-progress");
      return { issue: n, outcome: "stopped", rounds };
    }
    const message = error instanceof Error ? error.message : String(error);
    const [reason] = message.split("\n");
    await github.comment(n, failComment(message, rounds, implId));
    await github.addLabel(n, "needs-human");
    await github.removeLabel(n, "in-progress");
    return { issue: n, outcome: "fail", reason, rounds };
  }

  async function ensureCommitted(threadId: string, ws: Workspace): Promise<void> {
    const ok = async () =>
      (await deps.git.isClean(ws.path)) &&
      (await deps.git.commitsAhead(ws.path, cfg.baseRef)) > 0;
    if (!(await ok())) {
      await deps.agents.send(threadId, commitNudgePrompt());
      await deps.agents.waitIdle(threadId, cfg.fixTimeoutMs);
      if (!(await ok())) throw new IssueFailure("implementer left no clean commits");
    }
    const forbidden = (await deps.git.changedFiles(ws.path, cfg.baseRef)).filter((f) =>
      FORBIDDEN_PATH.test(f),
    );
    if (forbidden.length) {
      throw new IssueFailure(`change touches infra/ or Terraform state: ${forbidden.join(", ")}`);
    }
  }
}

function prBody(n: number, implSummary: string, findings: string, rounds: number): string {
  return [
    `Closes #${n}`,
    "",
    "## Implementer summary",
    "",
    implSummary.trim() || "(none)",
    "",
    `## Review (passed in round ${rounds})`,
    "",
    findings.trim() || "No findings.",
    "",
    "_Opened by wkng-foreman. Not merged automatically._",
  ].join("\n");
}

function failComment(message: string, rounds: number, implId: string | undefined): string {
  return [
    "> *This was generated by AI.*",
    "",
    "**wkng-foreman stopped on this issue and needs a human.**",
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

export async function runForeman(
  deps: ForemanDeps,
  cfg: ForemanConfig,
  signal: AbortSignal,
  only?: number,
): Promise<IssueResult[]> {
  const picked = await selectIssues(deps, cfg.maxIssues, only);
  if (!picked.length) {
    deps.log("no eligible afk issues");
    return [];
  }
  deps.log(`selected ${picked.map((c) => `#${c.number}`).join(", ")}`);
  const results = await Promise.all(picked.map((c) => runIssue(deps, cfg, c, signal)));
  for (const r of results) deps.log(formatResult(r));
  return results;
}
