// The one place that decides the state of a spec and the column of a ticket. It only reads the facts it is given.
import { dependencyReady, unmergedPull, type Placement, type StoredSpec, type StoredTicket } from "./backlog.ts";
import { isLow, resetTime, type Tokens } from "./tokens.ts";
import { canGoOn, MAX_REVIEW_ROUNDS, questionOf, requestedChanges, type RunRecord } from "./run-record.ts";

export const columns = ["To do", "Ready", "Running", "Review", "Done"] as const;
export type Column = (typeof columns)[number];

/** When several could apply, the first one wins. */
export const specStates = ["Dropped", "Merged", "Needs you", "Stopped", "Paused", "Waiting for tokens", "Running",
  "Fixing checks", "Final review", "Ready to merge", "Waiting for approval", "Ready to run", "Draft"] as const;
export type SpecState = (typeof specStates)[number];

/** How specs are grouped, in the order they are shown. */
export const specGroups = ["Needs you", "Ready to merge", "Running", "Stopped", "To do", "Merged", "Dropped"] as const;
export type SpecGroup = (typeof specGroups)[number];
const groupOf: Record<SpecState, SpecGroup> = {
  "Needs you": "Needs you", "Waiting for approval": "Needs you",
  "Ready to merge": "Ready to merge",
  // A run that waits for tokens goes on by itself.
  Running: "Running", "Fixing checks": "Running", "Final review": "Running", "Waiting for tokens": "Running",
  Stopped: "Stopped", Paused: "Stopped",
  "Ready to run": "To do", Draft: "To do",
  Merged: "Merged", Dropped: "Dropped",
};

/** `at`: when it was merged, dropped or paused, as far as Ting knows. */
export type StateOfSpec = { state: SpecState; line: string; at?: string };

/** What a ticket adds to its spec's progress, in the order it is shown. */
export const marks = ["done", "running", "needs you", "stopped"] as const;
export type Mark = (typeof marks)[number];

export type TicketFacts = StoredTicket & Placement & {
  running: boolean;
  /** The user approved this exact revision. */
  approved: boolean;
  /** What is left for the account that would build it. Null while Ting does not know. */
  tokens: Tokens | null;
  /** It waits in line, and too few tokens are left to start it. */
  heldByTokens?: boolean;
  /** What the last run left to look at; null when nothing keeps the ticket from starting. */
  result: string | null;
  /** `since`: when this phase started or the run ended. `bugs`: how many the last review found, when Ting could count them. */
  run: Pick<RunRecord, "phase" | "outcome"> & { rounds: number; since?: string | null; bugs?: number | null; /** The builder's thread can take a new review. */ reviewable?: boolean } | null;
};
type Tickets = { strategy: StoredSpec["strategy"]; tickets: TicketFacts[] };

export type PullFact = {
  url: string; repository: string; number: number; project: string | null;
  state: "open" | "merged" | "closed";
  /** For its latest commit. `unreadable`: Ting's GitHub account may not see them. */
  checks: "passing" | "failing" | "pending" | "unknown" | "unreadable";
  /** The names of the checks that failed. */
  failing: string[];
  /** How many checks there are, when Ting knows. */
  total: number | null;
  /** Null while GitHub has not said. */
  conflict: boolean | null;
  /** The agent has used its one try to fix the checks or the conflict. */
  fixFailed: boolean;
  /** The ticket that had to fix it. */
  fixTicket: number | null;
  /** Someone who can write to the repository requested changes on GitHub, and nobody has answered that yet. */
  changesRequested: boolean;
  /** Null for one that is not merged, and while Ting has not asked GitHub when it was. */
  mergedAt: string | null;
};

export type SpecFacts = Tickets & {
  /** The pull requests that ship the spec, one or more per repository. */
  pulls: PullFact[];
  approved: boolean;
  /** The user approved an earlier text of the spec, and has not continued with this one. */
  reworded: boolean;
  droppedAt: string | null;
  /** `halted`: who stopped new starts. `blocked` means that `message` says what a person has to decide. `queue`: tickets the run has yet to start. */
  session: { paused: boolean; halted: "user" | "blocked" | null; haltedAt: string | null; remaining: number; queue: number[]; message: string; /** The user let it start work with few tokens left. */ anyway: boolean } | null;
  /** `stopped`: why it does not go on without the user. `due`: one ran before and the code needs another. `turnedDown`: its findings were closed without a fix. `passed` holds only for the commits the PRs have now. */
  finalReview: "running" | "passed" | "turnedDown" | "due" | { stopped: string } | null;
};

export const named = (t: Pick<StoredTicket, "id" | "title">) => `T-${t.id} “${t.title}”`;
const prNumber = (url: string) => Number(url.split("/").pop());

export function eligible(t: TicketFacts) {
  return t.status === "ready" && !!t.project && !t.pr && !t.running && !t.result;
}

export function runnable(plan: Tickets, t: TicketFacts) {
  return eligible(t) && !waitsFor(plan, t);
}

/** Finished work that was sent back. Fixing it is not a new ticket, so it does not wait for tokens. */
export const isFix = (t: StoredTicket) => t.oldRun != null;

/** What is left, while that is too little for everything that a live run or the line has yet to start. */
function lowTokens(facts: SpecFacts) {
  const { tickets, session } = facts;
  const live = isLive(facts);
  if (live && session!.anyway) return null;
  const queue = tickets.filter(t => t.heldByTokens || (live && session!.queue.includes(t.id)));
  return queue.length && queue.every(t => isLow(t.tokens) && !isFix(t)) ? queue.map(t => t.tokens!).reduce((a, b) => b.left < a.left ? b : a) : null;
}

/** Tickets that only the user's approval keeps from being started. */
export const toApprove = <T extends TicketFacts>(tickets: T[]) => tickets.filter(t => t.status === "ready" && !t.running && !t.approved);

/** What the agent on this ticket asks the user, until the answer continues the ticket. */
export function asks(t: TicketFacts) {
  return t.status === "ready" && !t.running ? questionOf(t.run?.outcome ?? null) : null;
}

/** Unfinished work that goes on from where it was when the user starts it again. */
export function resumable(t: TicketFacts) {
  return t.status === "ready" && !!t.project && !t.pr && !t.running && !!t.run && canGoOn(t.run.outcome);
}

/** The user can start this ticket now, for the first time or again. */
export function startable(plan: Tickets, t: TicketFacts) {
  return (eligible(t) || resumable(t)) && !waitsFor(plan, t);
}

/** This ticket can be chosen as the next one: it starts now, or by itself once a running ticket is Done or a pull request is merged. */
export function canBeNext(plan: Tickets, t: TicketFacts) {
  const waits = waitsFor(plan, t);
  return (eligible(t) || resumable(t)) && (!waits || waits.ticket.running || !!waits.pr);
}

/** Reviewed work in its own pull request, which a person has to merge into the spec's. */
const awaitsMerge = (plan: Tickets, t: StoredTicket) =>
  plan.strategy === "stacked" && t.status === "review" && !!t.pr && (!t.syncNote || t.syncNote === "Approved");

/** The ticket that holds this one back, with the pull request to merge when only that is missing. */
function waitsFor(plan: Tickets, t: TicketFacts): { ticket: TicketFacts; pr: string | null } | null {
  if (t.status === "done") return null;
  const prior = t.after ? plan.tickets.find(other => other.id === t.after) : undefined;
  const ahead = plan.strategy !== "stacked" || t.status !== "ready" || t.running ? undefined
    : unmergedPull(plan.tickets, t) ?? plan.tickets.find(other => other.id !== t.id && other.project === t.project && other.running);
  const ticket = prior && !dependencyReady(t, prior) ? prior : ahead;
  return ticket ? { ticket, pr: ticket.running ? null : ticket.status === "done" ? ticket.unmerged : awaitsMerge(plan, ticket) ? ticket.pr : null } : null;
}

/** The pull request that must merge before `t` can start. */
export function mergeBefore(plan: Tickets, t: TicketFacts) {
  return waitsFor(plan, t)?.pr;
}

/** What a ticket says while another one holds it back. */
export function waitingLine(plan: Tickets, t: TicketFacts) {
  const waits = waitsFor(plan, t);
  return waits && (waits.pr ? `Waits for PR #${prNumber(waits.pr)} to merge` : `Waits for ${named(waits.ticket)}`);
}

/** All that can keep a ticket from moving. Another value means that what Ting said about a move of it is out of date. */
export function standing(plan: Omit<Tickets, "tickets"> & { revision: number; approved: boolean; droppedAt?: string | null; pullRequests: Parameters<typeof canRequestChanges>[1]; tickets: (TicketFacts & { state: StateOfTicket })[] }, t: TicketFacts & { state: StateOfTicket }) {
  return JSON.stringify([plan.revision, plan.approved, plan.droppedAt, t.approved, t.running, t.revision, t.state.line, waitingLine(plan, t), canRequestChanges(plan, plan.pullRequests, t),
    plan.tickets.map(other => [other.id, other.state.column])]);
}

/** Why a ticket that isn't running does not go on: a person has to act, its run failed, or a person stopped it. */
function problem(plan: Tickets, t: TicketFacts): { kind: "person" | "failed" | "stopped"; line: string } | null {
  if (t.running || t.status === "done" || awaitsMerge(plan, t)) return null;
  if (t.status === "todo") return t.finding ? { kind: "person", line: "The final review asks for this ticket" } : null;
  const outcome = t.run?.outcome ?? null;
  const question = asks(t);
  if (question) return { kind: "person", line: question.text };
  if (t.status === "ready") {
    if (outcome?.kind === "stopped") return { kind: "stopped", line: "Stopped, code is saved" };
    if (outcome?.kind === "fail" && !requestedChanges(outcome)) return { kind: "failed", line: outcome.reason };
  }
  if (t.syncNote && t.syncNote !== "Changes requested")
    return { kind: "person", line: t.syncNote === "Approved" ? "Approved, not published yet" : t.syncNote };
  if (outcome?.kind === "changes" && outcome.reason) return { kind: "person", line: outcome.reason };
  if (requestedChanges(outcome)) {
    const rounds = t.run!.rounds;
    return { kind: "failed", line: `Still had bugs after ${rounds} ${rounds === 1 ? "review" : "reviews"}` };
  }
  if (t.syncNote) return { kind: "person", line: t.syncNote };
  if (t.status === "review") return { kind: "person", line: "In review" };
  if (outcome?.kind === "approved") return { kind: "person", line: "Approved, not published yet" };
  return t.run && !outcome ? { kind: "failed", line: "Interrupted" } : null;
}

/** Finished work that a person can send back with a note. A ticket with a pull request of its own is never reopened, and nothing can be added to a merged one. */
export const canRequestChanges = (plan: Tickets & { droppedAt?: string | null }, pulls: Pick<PullFact, "url" | "state">[], t: TicketFacts) =>
  plan.strategy === "single" && !plan.droppedAt && t.status === "done" && !!t.project && !t.running && !!t.pr
  && pulls.some(p => p.state === "open" && p.url.toLowerCase() === t.pr!.toLowerCase());

/** Saved code that only waits for a new review, which can start now. Without a pull request a pass also publishes it, and that has to wait for the tickets before it. */
export function awaitsReview(plan: Tickets, t: TicketFacts) {
  return !!t.project && !!t.run?.rounds && !!t.run.reviewable && problem(plan, t)?.line === "Awaiting re-review" && (!!t.pr || (t.status === "ready" && !waitsFor(plan, t)));
}

/** What a final review found in a ticket: the problem in one line, and the rest of what it said. */
export function problemIn(finding: string) {
  const [first = "", ...rest] = finding.trim().split("\n");
  return { title: first.replace(/^T-\d+\s*[:.]?\s*/, "").trim(), text: rest.join("\n").trim() };
}

/** A sentence that goes on after a colon. A word like "PR" keeps its capitals. */
export const goesOn = (text: string) => /^[A-Z](?![A-Z])/.test(text) ? text[0]!.toLowerCase() + text.slice(1) : text;

const reviewName = (round: number) => round > MAX_REVIEW_ROUNDS ? `Review ${round}` : `Review ${round} of ${MAX_REVIEW_ROUNDS}`;

function activity(t: TicketFacts): { line: string; spec: string; untimed?: true } {
  const round = t.run?.rounds ?? 0;
  const bugs = t.run?.bugs ? `${t.run.bugs} ${t.run.bugs === 1 ? "bug" : "bugs"}` : "bugs";
  const fixing = { line: `Fixing ${bugs} · ${goesOn(reviewName(round))}`, spec: `Fixing ${named(t)}`, untimed: true as const };
  switch (t.run?.phase) {
    // Work that goes on after a review does what that review asked for.
    case "implementing": return round ? fixing : t.finding ? { line: `Fixing: ${goesOn(problemIn(t.finding).title)}`, spec: `Fixing ${named(t)}`, untimed: true } : { line: "Writing code", spec: `Building ${named(t)}` };
    case "reviewing": return { line: round ? reviewName(round) : "Reviewing", spec: `Reviewing ${named(t)}` };
    case "fixing": return fixing;
    case "publishing-wait": return { line: "Waiting to publish", spec: `Publishing ${named(t)}` };
    case "reconciling": return { line: "Adding the latest changes", spec: `Publishing ${named(t)}` };
    case "pushing": return { line: "Publishing", spec: `Publishing ${named(t)}` };
    default: return { line: t.heldByTokens && t.tokens ? `Waiting in line · ${t.tokens.left}% of tokens left` : "Waiting in line", spec: `${named(t)} is waiting in line` };
  }
}

/** `since`: when what the line says started, or when the ticket became Done. Missing for a fix, whose line names the review instead, and when Ting does not know. */
export type StateOfTicket = { column: Column; line: string | null; waitsFor: number | null; mark: Mark | null; since?: string };

export function ticketState(plan: Tickets, t: TicketFacts): StateOfTicket {
  // Stuck work stays in the step where it got stuck.
  const step = t.run?.rounds || t.status === "review" ? "Review" : "Running";
  const waits = waitsFor(plan, t);
  const timed = !activity(t).untimed;
  const at = (column: Column, line: string | null, mark: Mark | null = null): StateOfTicket =>
    ({ column, line, waitsFor: waits?.ticket.id ?? null, mark, ...(((mark === "running" && timed) || mark === "done") && t.run?.since && { since: t.run.since }) });
  if (t.running) return at(["publishing-wait", "reconciling", "pushing"].includes(t.run?.phase ?? "") ? "Review" : step, activity(t).line, "running");
  if (t.status === "done") return at("Done", null, "done");
  const stop = problem(plan, t);
  if (stop) return at(t.status === "todo" || asks(t) ? "To do" : stop.kind === "stopped" ? "Ready" : step, stop.line, stop.kind === "person" ? "needs you" : "stopped");
  if (awaitsMerge(plan, t)) return at("Review", `Waiting for PR #${prNumber(t.pr!)} to merge`, "needs you");
  const waiting = waitingLine(plan, t);
  if (t.status === "todo") return at("To do", waiting);
  return at("Ready", waiting ?? (!t.project ? "Choose a project" : t.finding ? "Has a finding from the final review" : t.approved ? null : "Not approved yet"));
}

/** What the thread of a builder or reviewer says. `now`: its ticket's state, or null when that is about later work. `round`: null for a builder. */
export function workerLine(now: StateOfTicket | null, round: number | null) {
  return now ? now.line ?? now.column : round ? reviewName(round) : "Earlier build";
}

/** What the thread of a final reviewer says. */
export const finalReviewerLine: SpecState = "Final review";
/** What a thread that led a spec says after another one took over. */
export const formerBossLine = "Another thread leads this spec now";

/** What is wrong with a pull request, as far as GitHub has told. */
function pullProblem(p: PullFact) {
  return p.conflict ? `PR #${p.number} has conflicts` : p.checks === "failing" ? `Checks failed on PR #${p.number}${failedNames(p)}` : null;
}

function failedNames({ failing }: PullFact) {
  const more = failing.length - 3;
  return failing.length ? `: ${failing.slice(0, 3).join(", ")}${more > 0 ? ` and ${more} more` : ""}` : "";
}

/** What Ting still has to hear from GitHub before a pull request can be merged. */
function pullWait(p: PullFact) {
  return p.checks !== "passing" ? `Waiting for checks on PR #${p.number}` : p.conflict === null ? `Waiting for GitHub to look for conflicts on PR #${p.number}` : null;
}

const isUnreadable = (p: PullFact) => p.checks === "unreadable" && !p.conflict;

/** What only the user can solve about a pull request. */
export function pullNeedsUser(p: PullFact) {
  if (p.changesRequested) return `Changes requested on PR #${p.number}`;
  if (p.fixFailed && pullProblem(p)) return p.conflict ? `PR #${p.number} still has conflicts` : `Checks still fail on PR #${p.number}${failedNames(p)}`;
  return isUnreadable(p) ? `Ting can't read the checks on PR #${p.number}. Give its GitHub account access to checks and commit statuses in ${p.repository}` : null;
}

const isFinished = (facts: { tickets: StoredTicket[] }) => facts.tickets.length > 0 && facts.tickets.every(t => t.status === "done");
/** Everything is built and merged, so nothing can be added anymore. Tickets finished by hand can leave a spec without any pull request, and then nothing is left to merge. */
export const isMergedSpec = (facts: { tickets: StoredTicket[]; pulls: Pick<PullFact, "state">[] }) => isFinished(facts) && facts.pulls.every(p => p.state === "merged");
/** The user paused it before everything was built, so nothing new starts until they resume it. */
export const isPaused = (facts: { tickets: StoredTicket[]; session: Pick<NonNullable<SpecFacts["session"]>, "halted"> | null }) => facts.session?.halted === "user" && !isFinished(facts);
const isLive = ({ session }: Pick<SpecFacts, "session">) => !!session && !session.paused && session.remaining > 0;

/** The pull request that holds up everything that is left, once nothing else can run. A live run starts only its own tickets. */
function mergeToContinue(facts: SpecFacts, live: boolean) {
  const startable = facts.tickets.filter(t => !live || facts.session!.queue.includes(t.id));
  if (facts.tickets.some(t => t.running) || startable.some(t => runnable(facts, t))) return null;
  const held = facts.tickets.flatMap(t => {
    if (awaitsMerge(facts, t)) return [t.pr!];
    const pr = startable.includes(t) && eligible(t) && waitsFor(facts, t)?.pr;
    return pr ? [pr] : [];
  }).map(url => {
    const number = prNumber(url);
    const pull = facts.pulls.find(p => p.url.toLowerCase() === url.toLowerCase());
    return { number, url, pull, heldBy: pull && (pullProblem(pull) ?? pullNeedsUser(pull) ?? pullWait(pull)) };
  });
  return held.find(p => !p.heldBy) ?? held[0];
}

/** Why the pull request that has to merge next can't be merged yet. */
export const mergeHeldBy = (facts: SpecFacts) => mergeToContinue(facts, isLive(facts))?.heldBy ?? null;

/** The pull requests that nothing but a problem GitHub reported keeps from being merged. */
export function pullsToFix(facts: SpecFacts) {
  const next = isFinished(facts) ? facts.pulls : [mergeToContinue(facts, isLive(facts))?.pull];
  return next.filter(p => !!p && p.state === "open" && !p.fixFailed && !!pullProblem(p)) as PullFact[];
}

export function specState(facts: SpecFacts): StateOfSpec {
  const { pull: _, ticket: __, ...state } = decide(facts);
  return state;
}

/** The pull request a person has to do something about, while the spec needs them for that. */
export const pullForUser = (facts: SpecFacts) => decide(facts).pull ?? null;

/** The ticket that the spec's line names, while the spec needs the user for it. */
export const ticketForUser = (facts: SpecFacts) => decide(facts).ticket ?? null;

function decide(facts: SpecFacts): StateOfSpec & { pull?: string; ticket?: number } {
  const { tickets, session } = facts;
  const running = tickets.filter(t => t.running);
  const open = facts.pulls.filter(p => p.state !== "merged");
  const finished = isFinished(facts);
  const active = !!session && !session.paused;
  const live = isLive(facts);
  const problems = tickets.flatMap(t => { const p = problem(facts, t); return p ? [{ ...p, t }] : []; });

  if (facts.droppedAt) {
    const left = open.find(p => p.state === "open");
    return { state: "Dropped", line: left ? `PR #${left.number} is still open` : "Dropped", at: facts.droppedAt };
  }
  if (isMergedSpec(facts)) {
    const dates = facts.pulls.map(p => p.mergedAt);
    // The spec was merged with its last pull request, so one unknown date leaves that unknown.
    const last = dates.every(date => date !== null) ? dates.sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) : undefined;
    return { state: "Merged", line: "Merged", ...(last && { at: last }) };
  }

  const unfixed = open.filter(p => p.fixFailed && pullProblem(p));
  // What is still wrong with a pull request says more than the state of the ticket that could not fix it.
  const asks = problems.find(p => p.kind === "person" && !unfixed.some(o => o.fixTicket === p.t.id));
  if (asks) return { state: "Needs you", line: `${named(asks.t)}: ${asks.line}`, ticket: asks.t.id };
  if (facts.reworded && !finished) return { state: "Needs you", line: "The spec changed after you approved it" };
  const closed = open.find(p => p.state === "closed");
  if (closed) return { state: "Needs you", line: `PR #${closed.number} was closed without a merge`, pull: closed.url };
  // On a PR without any ticket's work, such as the one with the planning docs, there is nothing to send back yet.
  const requested = open.find(p => p.changesRequested && (finished || tickets.some(t => t.pr?.toLowerCase() === p.url.toLowerCase())));
  if (requested) return { state: "Needs you", line: pullNeedsUser(requested)!, pull: requested.url };
  if (facts.finalReview === "turnedDown") return { state: "Needs you", line: "What the final review asked for was closed without a fix" };
  if (unfixed[0]) return { state: "Needs you", line: pullNeedsUser(unfixed[0])!, pull: unfixed[0].url };
  const merge = mergeToContinue(facts, live);
  const holdsMerge = merge?.heldBy;
  const unreadable = (finished ? open : merge?.pull ? [merge.pull] : []).find(isUnreadable);
  if (unreadable) return { state: "Needs you", line: pullNeedsUser(unreadable)!, pull: unreadable.url };
  if (merge && !holdsMerge) return { state: "Needs you", line: `Merge PR #${merge.number} to continue`, pull: merge.url };
  if (session?.halted === "blocked" && !finished) return { state: "Needs you", line: session.message };

  const failed = problems.filter(p => p.kind === "failed");
  // A new run goes on past older failures, and pauses itself when two of its own tickets fail.
  if ((failed.length > 1 && !active) || (problems.length && !running.length && !live)) {
    const { t, kind, line } = failed[0] ?? problems[0]!;
    return { state: "Stopped", line: kind === "stopped" ? `${named(t)} was stopped, code is saved`
      : line === "Interrupted" ? `${named(t)} was interrupted`
      : line.startsWith("Still had bugs") ? `${named(t)} s${line.slice(1)}` : `${named(t)}: ${line}` };
  }
  if (facts.finalReview && typeof facts.finalReview === "object" && !running.length)
    return { state: "Stopped", line: facts.finalReview.stopped };
  if (isPaused(facts))
    return running.length ? { state: "Paused", line: `${running.length} ${running.length === 1 ? "ticket" : "tickets"} still finishing` }
      : { state: "Paused", line: "You paused it", ...(session!.haltedAt && { at: session!.haltedAt }) };
  const low = lowTokens(facts);
  if (low) {
    const reset = low.resetsAt && resetTime(low.resetsAt, new Date());
    return { state: "Waiting for tokens", line: `${low.left}% left${reset ? `. Starts again ${reset.on}` : ""}` };
  }
  const working = running.find(t => t.run?.phase !== "queued") ?? running[0];
  if (working) return { state: "Running", line: activity(working).spec };
  if (holdsMerge) return { state: "Fixing checks", line: holdsMerge };
  if (live) return { state: "Running", line: "Starting the next ticket" };

  if (finished) {
    const broken = open.map(pullProblem).find(Boolean);
    if (broken) return { state: "Fixing checks", line: broken };
    if (facts.finalReview === "running") return { state: "Final review", line: tickets.length > 1 ? `Checking that the ${tickets.length} tickets work together` : "Checking the whole spec" };
    if (facts.finalReview === "due" || (tickets.length > 1 && !facts.finalReview))
      return { state: "Final review", line: `${tickets.length > 1 ? `All ${tickets.length} tickets are` : "The ticket is"} Done. The final review has not run yet` };
    const waiting = open.map(pullWait).find(Boolean);
    if (waiting) return { state: "Fixing checks", line: waiting };
    return { state: "Ready to merge", line: open.length === 1 ? `PR #${open[0]!.number} is ready to merge`
      : `PRs ${open.map(p => `#${p.number}`).join(" and ")} are ready to merge` };
  }
  if (tickets.length && !facts.approved) return { state: "Waiting for approval", line: "Approve the plan to start" };
  const waiting = toApprove(tickets);
  if (waiting.length) return { state: "Ready to run", line: waiting.length === 1 ? `Approve ${named(waiting[0]!)} to run it` : `Approve ${waiting.length} tickets to run them` };
  if (tickets.some(t => t.status !== "todo")) return { state: "Ready to run", line: "Ready to run" };
  return { state: "Draft", line: tickets.length ? "No ticket is ready yet" : "Draft, no tickets yet" };
}

/** The groups that have specs. Finished ones are folded, with the newest first. */
export function groupSpecs<T extends { id: number; state: StateOfSpec }>(specs: T[]) {
  return specGroups.map(group => {
    const own = specs.filter(s => groupOf[s.state.state] === group);
    const folded = group === "Merged" || group === "Dropped";
    const time = (s: T) => s.state.at ? Date.parse(s.state.at) : 0;
    return { group, folded, specs: folded ? own.sort((a, b) => time(b) - time(a) || b.id - a.id) : own };
  }).filter(g => g.specs.length > 0);
}

/** How far a spec is, with one mark per ticket. A ticket that has not started has none. */
export function progressOf(tickets: { state: { mark: Mark | null } }[]) {
  const all = tickets.map(t => t.state.mark);
  return { done: all.filter(m => m === "done").length, total: all.length,
    marks: [...marks, null].flatMap(mark => all.filter(m => m === mark)) };
}

/** "today", "yesterday" or "26 Dec", in the local time of whoever reads it. */
export function dayOf(at: string, now: Date) {
  const date = new Date(at);
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(date)) / 86_400_000);
  if (days === 0 || days === 1) return days ? "yesterday" : "today";
  const month = date.toLocaleDateString("en-GB", { month: "short" });
  return `${date.getDate()} ${month}${date.getFullYear() === now.getFullYear() ? "" : ` ${date.getFullYear()}`}`;
}

/** The line on a spec, with the day it was merged, dropped or paused. */
export function datedLine({ state, line, at }: StateOfSpec, now: Date) {
  if (!at) return line;
  const day = dayOf(at, now);
  return state === "Dropped" && line !== "Dropped" ? `Dropped ${day} · ${line}` : `${line} ${day}`;
}

/** "under a minute", "12 min" or "1 h 5 min". */
export function durationOf(since: string, now: Date) {
  const minutes = Math.floor((now.getTime() - Date.parse(since)) / 60_000);
  if (minutes < 1) return "under a minute";
  const hours = Math.floor(minutes / 60);
  return [hours && `${hours} h`, minutes % 60 && `${minutes % 60} min`].filter(Boolean).join(" ");
}

/** A ticket's line, with how long it has been going on or the day it became Done. */
export function timedLine({ line, since, mark }: StateOfTicket, now: Date) {
  if (mark === "done") {
    const day = since && dayOf(since, now);
    return day ? day[0]!.toUpperCase() + day.slice(1) : line;
  }
  return line && since ? `${line} · ${durationOf(since, now)}` : line;
}
