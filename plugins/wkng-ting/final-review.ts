// The review of a whole spec once all its tickets are Done. It looks only for tickets that clash and for parts that
// nobody built. Tickets get their own reviews in ting.ts.
import { experimental_BbHttpError, type BbPluginApi } from "@get-bb/plugin-sdk";
import type { createBacklog, FinalFindings, FinalReview, OldRun, StoredTicket } from "./backlog.ts";
import { execution, ModelRefused, type ModelChoice } from "./model-choice.ts";
import { finalReviewPrompt } from "./prompts.ts";
import { MAX_REVIEW_ROUNDS } from "./run-record.ts";
import { liveParent, workerParent } from "./skill-thread.ts";
import { pullState } from "./ticket-sync.ts";
import { draftTag } from "./rpc.ts";
import { waitReport, WorkerEnded } from "./worker-status.ts";
import { pullRef } from "./git.ts";

const TIMEOUT_MS = 45 * 60_000;
/** A check runs every five minutes, so this is most of an hour without GitHub. */
const MAX_TRIES = 10;
const STOPPED = "The final review was stopped";

/** One of the spec's PRs. `tip`: its latest commit. `since`: the one the last final review covered. */
export type Change = {
  project: string; repository: string; githubToken: string; number: number; merged: boolean;
  branch: string; base: string; baseCommit: string | undefined; tip: string; since: string | null;
};
/** Where the reviewer can read a change. `since` is null when the whole change needs a review. */
export type FetchedChange = { path: string; base: string; since: string | null };

export type FinalReviewer = {
  /** Bring the change into its project's checkout. Throws `FinalReviewRefused` when no review of it can be trusted. */
  fetch(change: Change, signal: AbortSignal): Promise<FetchedChange>;
  /** Whether the reviewer's worktree is still exactly at `commit`. */
  untouched(threadId: string, commit: string, signal: AbortSignal): Promise<boolean>;
};

/** Trying again does not help. */
export class FinalReviewRefused extends Error {}

/** The reviewer starts in an open PR's branch and follows its settings, instructions and skills. */
export async function refuseOwnAgentConfig(git: { unmergedAgentConfig(path: string, base: string, tip: string): Promise<string[]> },
  path: string, c: { number: number; base: string; merged: boolean }, tip: string) {
  const edited = c.merged ? [] : await git.unmergedAgentConfig(path, c.base, tip);
  if (edited.length)
    throw new FinalReviewRefused(`PR #${c.number} has unmerged agent configuration (${edited.slice(0, 3).join(", ")}), so an automated review cannot be trusted. Review it by hand, or merge those files first.`);
}

/** The reason is the reviewer's own text, so it is shown on the spec page and goes nowhere else. */
class ReviewerGaveUp extends Error {}

/**
 * The findings in a report, or null when it has no valid verdict. A report that contradicts its verdict or names a
 * ticket outside the spec is not valid: a problem must never pass or reach the wrong ticket.
 */
function parseFinalReview(output: string, tickets: number[]): FinalFindings | { interrupted: string } | null {
  const lines = output.trimEnd().split("\n");
  const verdict = /^VERDICT:\s*(PASS|FAIL|INTERRUPTED)$/i.exec(lines.pop()!.replace(/[*`]/g, "").trim())?.[1]!.toUpperCase();
  if (!verdict) return null;
  if (verdict === "INTERRUPTED") return { interrupted: lines.find(l => l.trim())?.trim().slice(0, 300) ?? "No reason given" };
  const sections = new Map<string, { heading: string; text: string[] }[]>();
  let section: { heading: string; text: string[] }[] | undefined, fenced = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const heading = fenced ? null : /^(##|###)\s+(.+?)\s*$/.exec(line);
    if (heading?.[1] === "##") sections.set(heading[2]!.toLowerCase(), section = []);
    else if (heading && section) section.push({ heading: heading[2]!, text: [] });
    else section?.at(-1)?.text.push(line);
  }
  const problems = sections.get("problems"), missing = sections.get("missing");
  if (!problems || !missing || (verdict === "PASS") !== !(problems.length + missing.length)) return null;
  const byTicket = new Map<number, string[]>();
  const nameless: FinalFindings["missing"] = [];
  const bugs = problems.map(({ heading, text }): FinalFindings["bugs"][number] => {
    const body = text.join("\n").trim(), proof = `${heading}\n${body}`.trim();
    const severity = /^[*`]*SEVERITY:[*`\s]*(serious|normal)\b/im.exec(body)?.[1]!.toLowerCase() as "serious" | "normal" | undefined;
    const ticket = /^T-\?/.test(heading) ? null : Number(/^T-(\d+)\b/.exec(heading)?.[1]);
    if (ticket !== null) byTicket.set(ticket, [...(byTicket.get(ticket) ?? []), proof]);
    // Nobody can fix it in its own ticket, so it becomes a new one, like a missing part.
    else nameless.push({ title: heading.replace(/^T-\?[\s:]*/, "") || "Problem found by the final review", body });
    return { ticket, severity: severity ?? null, proof };
  });
  if ([...byTicket.keys()].some(ticket => !tickets.includes(ticket))) return null;
  return {
    problems: [...byTicket].map(([ticket, texts]) => ({ ticket, text: texts.join("\n\n") })),
    missing: [...nameless, ...missing.map(({ heading, text }) => ({ title: heading, body: text.join("\n").trim() }))],
    bugs,
  };
}

export function createFinalReviews(bb: BbPluginApi, store: ReturnType<typeof createBacklog>, ops: FinalReviewer & {
  busy(t: StoredTicket): boolean;
  /** What a new reviewer of this spec works with. Throws `ModelRefused` when it can't. */
  reviewer(spec: number, project: string): Promise<ModelChoice>;
  /** The project a PR belongs to, with a token for its repository and the base branch from its settings. */
  destination(pull: { project: string | null; repository: string }, planningThread: number): Promise<{ project: string; githubToken: string; base: string }>;
  oldRuns(tickets: StoredTicket[]): Promise<Map<number, OldRun>>;
  changed(): void;
  passed(spec: number): Promise<void>;
  /** The user accepted the spec without the changes its last review asked for. */
  accepted(spec: number): void;
  /** Tickets went back to Ready with a finding. */
  found(spec: number, tickets: number[]): Promise<void>;
  /** The spec does not go on without the user. */
  needsUser(spec: number, reason: string): Promise<void>;
}) {
  type Plan = ReturnType<typeof store.list>[number];
  const plan = (id: number) => store.list().find(s => s.id === id);
  let current: { spec: number; controller: AbortController } | null = null;
  let draining = false, again = false, disposed = false;
  const tries = new Map<number, number>();

  /** A PR that is pointed at another base branch counts as one nobody reviewed. */
  const reviewKey = (url: string, base: string) => `${url.toLowerCase()} into ${base}`;
  /** The latest commit of each PR, or null while one is unknown. */
  function heads(s: Plan) {
    const pulls = store.pullsOf(s);
    return pulls.every(p => p.head && p.target) ? Object.fromEntries(pulls.map(p => [reviewKey(p.url, p.target!), p.head!])) : null;
  }
  const same = (a: Record<string, string>, b: Record<string, string> | null) =>
    !!b && Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([key, commit]) => b[key] === commit);

  /** A spec with one ticket needs no final review, unless one started before its other tickets were deleted. */
  const finished = (s: Plan) => (s.tickets.length > 1 || (s.tickets.length === 1 && !!store.finalReviewOf(s.id))) && s.tickets.every(t => t.status === "done" && !ops.busy(t));
  /** The code is what the last review passed. */
  const settled = (s: Plan, r: FinalReview | null) => r?.status === "passed" && same(r.reviewed, heads(s));
  /** The last review had findings, and no code changed since. */
  const unchanged = (s: Plan, r: FinalReview | null) => r?.status === "findings" && same(r.reviewed, heads(s));
  /** Findings were closed without being solved. Agents can do that too, so only the user can accept it. */
  const turnedDown = (s: Plan, r: FinalReview | null) => finished(s) && (unchanged(s, r) || store.closedFindings(s).length > 0);
  /** Why the review does not go on without the user. */
  function halted(s: Plan, r: FinalReview | null) {
    if (!r || r.status === "running") return null;
    if (r.failed >= MAX_REVIEW_ROUNDS) return `Still had problems after ${r.failed} final reviews`;
    return r.status === "stopped" && finished(s) && same(r.started, heads(s)) ? r.reason : null;
  }
  /** All tickets are Done and their code has not been reviewed together yet. */
  function due(s: Plan) {
    const r = store.finalReviewOf(s.id);
    const pulls = store.pullsOf(s);
    return !s.droppedAt && finished(s) && pulls.some(p => p.state === "open") && !pulls.some(p => p.state === "closed") && !settled(s, r) && !turnedDown(s, r);
  }

  function fact(s: Plan): "running" | "passed" | "turnedDown" | "due" | { stopped: string } | null {
    const r = store.finalReviewOf(s.id);
    if (r?.status === "running") return "running";
    if (finished(s) && settled(s, r)) return "passed";
    if (turnedDown(s, r)) return "turnedDown";
    const stopped = halted(s, r);
    return stopped ? { stopped } : r && finished(s) ? "due" : null;
  }

  // shortcut: one final review at a time over all specs; run one per spec if they start to wait for each other.
  async function check() {
    if (draining) { again = true; return; }
    draining = true;
    try {
      do {
        again = false;
        for (const { id } of store.list()) {
          if (disposed) return;
          const s = plan(id);
          if (s && due(s) && !halted(s, store.finalReviewOf(id))) await review(id);
        }
      } while (again && !disposed);
    } finally {
      draining = false;
    }
  }

  const none: FinalReview = { status: "stopped", failed: 0, reviewed: {}, started: {}, reports: [], thread: null, reason: null, deleted: [], accepted: [] };

  async function review(id: number) {
    const controller = new AbortController();
    const { signal } = controller;
    current = { spec: id, controller };
    let started = false;
    try {
      const ready = await prepare(id, signal);
      if (!ready) return;
      started = true;
      const { s, row, changes, fetched } = ready;
      const found = await verdict(s, row, changes, fetched, signal);
      await conclude(s, row, changes, found);
    } catch (error) {
      if (disposed) return; // the next start finds the review unfinished and does it again
      const s = plan(id);
      if (!s) return;
      const reason = error instanceof Error ? error.message.split("\n")[0]! : String(error);
      const row = store.finalReviewOf(id) ?? none;
      bb.log.warn(`S-${id} final review: ${error instanceof ReviewerGaveUp ? "the reviewer gave up" : reason}`);
      if (!signal.aborted && !started && !(error instanceof FinalReviewRefused || error instanceof ModelRefused)) {
        // Nothing was started yet, so the next check can safely try again.
        tries.set(id, (tries.get(id) ?? 0) + 1);
        if (tries.get(id)! < MAX_TRIES) return;
      }
      tries.delete(id);
      const text = signal.aborted ? STOPPED : `The final review could not finish: ${reason}`;
      store.saveFinalReview(id, { ...row, status: "stopped", started: started ? row.started : heads(s) ?? {}, thread: null, reason: text });
      ops.changed();
      if (!signal.aborted) await ops.needsUser(id, "The final review could not finish. Open the spec in Ting to see why.");
    } finally {
      current = null;
    }
  }

  /** Ask GitHub what there is to review and fetch it. Null when nothing is due after all. */
  async function prepare(id: number, signal: AbortSignal) {
    const before = store.finalReviewOf(id);
    // A restart cut this one off. Its reviewer may still be working.
    if (before?.status === "running" && before.thread) await end(before.thread);
    const pulls = store.pullsOf(plan(id)!);
    const read = await Promise.all(pulls.map(async p => {
      const { project, githubToken, base: expected } = await ops.destination(p, id);
      const { state, head, branch, base, baseCommit, mergedAt } = await pullState(p.repository, githubToken, p.number);
      store.savePullState(p.repository, p.number, state, head, base, mergedAt);
      return { key: reviewKey(p.url, base), expected, project, githubToken, repository: p.repository, number: p.number, merged: state === "merged", branch, base, baseCommit, tip: head };
    }));
    signal.throwIfAborted();
    const s = plan(id);
    if (!s || !due(s)) return null;
    // Whoever can edit the PR picks its base. Compared with the wrong one, changes would stay out of the review.
    // Checked once every PR is saved, so the refusal holds until one of them changes.
    const moved = read.find(c => c.base !== c.expected);
    if (moved) throw new FinalReviewRefused(`PR #${moved.number} targets ${moved.base}, expected ${moved.expected}.`);
    const last = before ?? none;
    // The reviewer's own worktree starts from an open PR, so that one comes first.
    const changes = read.map(({ key, expected: _, ...c }) => ({ ...c, since: last.reviewed[key] ?? null })).sort((a, b) => Number(a.merged) - Number(b.merged));
    await ops.reviewer(id, changes[0]!.project);
    const fetched: FetchedChange[] = [];
    for (const c of changes) fetched.push(await ops.fetch(c, signal));
    signal.throwIfAborted();
    tries.delete(id);
    const row: FinalReview = { ...last, status: "running", started: Object.fromEntries(read.map(c => [c.key, c.tip])), thread: null, startedAt: new Date().toISOString(), reason: null };
    store.saveFinalReview(id, row);
    ops.changed();
    return { s, row, changes, fetched };
  }

  async function verdict(s: Plan, row: FinalReview, changes: Change[], fetched: FetchedChange[], signal: AbortSignal) {
    const prompt = finalReviewPrompt(s, changes.map((c, i) => ({ ...c, ...fetched[i]! })), row.reports, row.accepted);
    const tickets = s.tickets.map(t => t.id);
    // A reviewer changes nothing, so one that was cut off can safely be replaced. Once.
    const found = await reviewOnce(s, row, changes[0]!, prompt, tickets, signal) ?? await reviewOnce(s, row, changes[0]!, prompt, tickets, signal);
    if (!found) throw new Error("It was interrupted twice. The reviewers returned no valid verdict.");
    return found;
  }

  /** One fresh reviewer's findings, or null when it was cut off before giving a valid verdict. */
  async function reviewOnce(s: Plan, row: FinalReview, at: Change, prompt: string, tickets: number[], signal: AbortSignal) {
    const { threads } = bb.sdk;
    const source = (await bb.sdk.projects.get({ projectId: at.project })).sources.find(x => x.isDefault);
    if (!source) throw new Error(`Project ${at.project} has no default source`);
    const parent = await liveParent(bb, store.spec(s.id).thread);
    const choice = await ops.reviewer(s.id, at.project);
    signal.throwIfAborted();
    const thread = await threads.spawn({
      projectId: at.project, ...execution(choice),
      title: `Ting S-${s.id} final review ${row.failed + 1}`, prompt, ...workerParent(parent),
      environment: { type: "host", hostId: source.hostId, workspace: { type: "managed-worktree", baseBranch: { kind: "named", name: pullRef(at.number) } } },
    });
    const threadId = String(thread.id);
    let idle = false;
    try {
      if (!disposed) {
        store.saveFinalReviewer(threadId, s.id);
        store.saveFinalReview(s.id, { ...row, thread: threadId });
        bb.rpc.experimental_invalidate(draftTag({ threadId }));
      }
      const output = await waitReport(threads, { threadId, signal }, TIMEOUT_MS);
      // Nothing reads what its sub-agents still do, so they must not go on.
      if (output === null) await threads.stop({ threadId }).catch(error => bb.log.warn(`Could not stop ${threadId}: ${error}`));
      idle = true;
      if (!await ops.untouched(threadId, at.tip, signal)) throw new Error("The reviewer changed files, so its verdict does not count.");
      signal.throwIfAborted();
      if (output === null) return null;
      const found = parseFinalReview(output, tickets);
      if (found && "interrupted" in found) throw new ReviewerGaveUp(found.interrupted);
      return found && { ...found, output };
    } catch (error) {
      if (!(error instanceof WorkerEnded)) throw error;
      idle = true;
      return null;
    } finally {
      if (idle) await threads.archive({ threadId }).catch(error => bb.log.warn(`Could not archive ${threadId}: ${error}`));
      else await end(threadId).catch(error => bb.log.warn(`Could not stop ${threadId}: ${error}`));
    }
  }

  async function end(threadId: string) {
    try {
      const { status } = await bb.sdk.threads.get({ threadId });
      // An idle reviewer can still have sub-agents running.
      if (status !== "error") await bb.sdk.threads.stop({ threadId });
      await bb.sdk.threads.archive({ threadId });
    } catch (error) {
      if (!(error instanceof experimental_BbHttpError && error.status === 404)) throw error; // deleted meanwhile
    }
  }

  async function conclude(before: Plan, row: FinalReview, changes: Change[], { output, ...found }: FinalFindings & { output: string }) {
    const { id } = before;
    const oldRuns = await ops.oldRuns(before.tickets);
    const s = plan(id);
    if (!s) return;
    const reviewed = row.started;
    if (!found.problems.length && !found.missing.length) {
      store.saveFinalReview(id, { ...row, status: "passed", failed: 0, reviewed, reports: [], thread: null });
      ops.changed();
      if (finished(s) && settled(s, store.finalReviewOf(id))) await ops.passed(id);
      return;
    }
    // Nothing in a dropped spec goes back to work.
    if (s.droppedAt) {
      store.saveFinalReview(id, { ...row, status: "stopped", thread: null, reason: STOPPED });
      return ops.changed();
    }
    // Work went on meanwhile, so these findings can be out of date. The review runs again when all tickets are Done.
    if (!finished(s) || found.problems.some(p => !s.tickets.some(t => t.id === p.ticket))) {
      store.saveFinalReview(id, { ...row, status: "stopped", started: {}, thread: null });
      return ops.changed();
    }
    const failed = row.failed + 1;
    const { back, added } = store.finishFinalReview(id, { ...row, status: "findings", failed, reviewed, reports: [...row.reports, output], thread: null }, found,
      changes.map(c => ({ spec: id, project: c.project, repository: c.repository, number: c.number, branch: c.branch, base: c.base, anchor: c.tip })), oldRuns);
    ops.changed();
    const stopped = halted(plan(id)!, store.finalReviewOf(id));
    if (stopped) return ops.needsUser(id, stopped);
    if (back.length) await ops.found(id, back);
    if (added.length) await ops.needsUser(id, `The final review asks for ${added.map(t => `T-${t}`).join(" and ")}. Approve or delete ${added.length === 1 ? "it" : "them"}.`);
  }

  function stop(id: number) {
    if (current?.spec === id) return current.controller.abort();
    const s = plan(id);
    if (!s || !due(s) || halted(s, store.finalReviewOf(id))) return;
    store.saveFinalReview(id, { ...(store.finalReviewOf(id) ?? none), status: "stopped", started: heads(s) ?? {}, reason: STOPPED });
    ops.changed();
  }

  return {
    check, fact, due,
    /** The user approved work in this spec, so a review that had stopped may go on. */
    approved(id: number) {
      const s = plan(id)!;
      const accepts = turnedDown(s, store.finalReviewOf(id));
      if (accepts) store.acceptFindings(id);
      const r = store.finalReviewOf(id);
      if (accepts && unchanged(s, r)) {
        store.saveFinalReview(id, { ...r!, status: "passed", failed: 0, reports: [] });
        return ops.accepted(id);
      }
      if (!r || (!accepts && r.status !== "stopped" && r.failed < MAX_REVIEW_ROUNDS)) return;
      store.saveFinalReview(id, { ...r, failed: r.failed >= MAX_REVIEW_ROUNDS ? 0 : r.failed, started: {}, reason: null });
      void check();
    },
    /** The user stops the spec. The review starts again with new code, or when the user asks for it. */
    stop,
    stopAll() { for (const s of store.list()) stop(s.id); },
    dispose() {
      disposed = true;
      current?.controller.abort();
    },
  };
}
