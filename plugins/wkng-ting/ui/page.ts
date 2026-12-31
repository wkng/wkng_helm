// What the page of a spec and the page of a ticket say and offer. The states come from ../states.ts.
// Wording follows boards 2, 2b and 3 of the Paper page "Ting board · all states".
import type { Comments } from "../backlog-service";
import type { PluginRpcResult } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../rpc";
import { bugsIn, latestLines, requestedChanges } from "../run-record.ts";
import { asks, awaitsReview, canBeNext, canRequestChanges, dayOf, durationOf, eligible, goesOn, isFix, isPaused, mergeBefore, named, problemIn, progressOf, resumable, startable, timedLine, toApprove, type Column, type SpecState } from "../states.ts";
import { isLow, lowest, resetTime } from "../tokens.ts";
import type { TicketView } from "./route.ts";
import type { Run } from "./run.ts";

export type Spec = PluginRpcResult<typeof rpcContract.backlog>[number];
export type Ticket = Spec["tickets"][number];
type Pull = Spec["pullRequests"][number];
export type Evidence = PluginRpcResult<typeof rpcContract.evidence>;
export type SpecEvidence = PluginRpcResult<typeof rpcContract.specEvidence>;
export type Tone = "plain" | "secondary" | "accent" | "success" | "warning" | "danger";

/** Something the user can do. `primary`: the one that moves the work on. */
export type Action = { label: string; primary?: true } & (
  | { do: "plan" | "run" | "resume" | "retry" | "pause" | "stop" | "accept" | "finalReview" | "bringBack" | "acceptSuggestion" | "declineSuggestion" | "readReview" | "edit" | "continue" | "startAnyway" | "changes" | "fixComments" }
  | { do: "approve"; tickets: number[] }
  | { do: "reReview"; ticket: number }
  | { do: "markReady" | "answer" | "requestChanges" }
  | { do: "thread"; thread: string }
  | { do: "link"; url: string }
  | { do: "code" | "evidence" }
  | { do: "view"; ticket: number; view: TicketView | null }
);
export type Heading = { label: string; tone: Tone; details: string[] };
export type Banner = { title: string; tone?: "success"; text?: string; aside?: string; action?: Action; /** Answers, shown as buttons. */ choices?: Action[] };

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const inWords = (items: string[]) => items.length < 3 ? items.join(" and ") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
const prNumber = (url: string) => Number(url.split("/").pop());
const openPull = (url: string): Action => ({ do: "link", label: `Open PR #${prNumber(url)}`, url });
const openThread = (thread: string | null | undefined): Action[] => thread ? [{ do: "thread", label: "Open thread", thread }] : [];
const isDone = (spec: Spec) => spec.tickets.length > 0 && spec.tickets.every(t => t.status === "done");
const openPulls = (spec: Spec) => spec.pullRequests.filter(p => p.state === "open");
/** The pull request that the agent is fixing now. */
const beingFixed = (spec: Spec) => openPulls(spec).find(p => spec.tickets.some(t => t.running && t.id === p.fixTicket));
/** The tickets that solve what the final review found. */
const solving = (spec: Spec) => spec.tickets.filter(t => t.running && t.finding);

/** The pull request with requested changes, while the spec needs the user for them. */
export const requestedPull = (spec: Spec) => openPulls(spec).find(p => p.changesRequested && p.url === spec.pullForUser);

/** The pull request whose comments the page shows: the one the user has to answer, or else one that somebody who can't hold up the spec commented on. */
export const commentedPull = (spec: Spec) => requestedPull(spec) ?? (spec.state.state === "Dropped" ? undefined : openPulls(spec).find(p => p.comments.length && !p.changesRequested));

/** Where each comment goes, null for one that is left out or still `waitsFor` its own ticket. `choices`: what the user changed, by the key of the comment. */
export const chosenComments = ({ comments, tickets }: Comments, choices: ReadonlyMap<string, number | null>) => comments.map(c => {
  const choice = choices.get(c.key);
  return !c.trusted || choice === undefined || (choice !== null && !tickets.includes(choice)) ? c : { ...c, ticket: choice, waitsFor: null };
});

/** What Fix these does with the comments that are not left out. */
export function fixText(spec: Spec, comments: Comments["comments"]) {
  const waits = comments.find(c => c.waitsFor);
  if (waits) return `T-${waits.waitsFor} has to be Done again before it can take its comment. Wait for it, choose another ticket or leave the comment out.`;
  const n = new Set(comments.flatMap(c => c.ticket ?? [])).size;
  if (!n) return "Nothing to fix. To go on without changes, dismiss the review on GitHub.";
  const [they, start, get] = n === 1 ? ["It", "starts", "gets"] : ["They", "start", "get"];
  if (isPaused({ tickets: spec.tickets, session: spec.manager })) return `Fix these sends ${count(n, "ticket")} back to Ready. ${they} ${start} when you resume the spec.`;
  return `Fix these sends ${count(n, "ticket")} back to Running. ${they} ${get} reviewed again${spec.tickets.length > 1 ? ", then the whole spec does" : ""}.`;
}

const specTone: Record<SpecState, Tone> = {
  "Needs you": "warning", "Waiting for approval": "warning", "Ready to merge": "warning",
  Running: "accent", "Fixing checks": "accent", "Final review": "accent",
  Merged: "success", Stopped: "danger",
  Draft: "secondary", "Ready to run": "secondary", Paused: "secondary", "Waiting for tokens": "secondary", Dropped: "secondary",
};

export function specHeading(spec: Spec, now: Date): Heading {
  const { state, line, at } = spec.state;
  const { done, total } = progressOf(spec.tickets);
  const label = state === "Waiting for approval" ? "Needs you"
    : state !== "Running" ? state : beingFixed(spec) ? "Fixing checks" : solving(spec).length ? "Fixing" : state;
  const questions = spec.tickets.filter(asks).length;
  const day = at && dayOf(at, now);
  const pulls = spec.pullRequests.filter(p => p.state !== "closed").map(p => `#${p.number}`);
  const pull = pulls.length ? `${pulls.length > 1 ? "PRs" : "PR"} ${inWords(pulls)}` : "";
  const parts = !total ? ["no tickets yet"]
    : state === "Merged" ? [day, count(total, "ticket"), pull]
    : state === "Waiting for approval" ? ["read and approve", count(total, "ticket")]
    : state === "Dropped" ? [day, `${done} of ${total} done`]
    : requestedPull(spec) ? [goesOn(line), `${done} of ${total} done`]
    : [state === "Needs you" && questions ? count(questions, "question")
      : state === "Paused" ? at ? day : line : "", `${done} of ${total} done`, pull];
  return { label, tone: specTone[state], details: [`S-${spec.id}`, ...parts.filter((p): p is string => !!p)] };
}

/** Whether the user picks how much of the spec to start. Ting reports a longer run in the planning thread, so without one it starts one ticket at a time. */
export const choosesAmount = (spec: Spec) => !!spec.thread && !isDone(spec) && ["Ready to run", "Paused"].includes(spec.state.state) && selection(spec, "run", false).length > 0;

const approvedTickets = (spec: Spec) => spec.approved ? spec.tickets.filter(t => t.approved) : [];
export const nextTicket = (spec: Spec) => approvedTickets(spec).find(t => startable(spec, t));

/** The tickets that an action starts, which the user has approved. `whole`: everything that is left, and not only the next ticket. */
export function selection(spec: Spec, action: "run" | "resume" | "retry", whole: boolean) {
  const tickets = approvedTickets(spec);
  if (action === "retry") return tickets.filter(t => resumable(t) || (eligible(t) && spec.manager?.queue.includes(t.id)));
  const next = nextTicket(spec) ?? tickets.find(t => canBeNext(spec, t));
  return whole ? tickets.filter(t => eligible(t) || resumable(t)) : next ? [next] : [];
}

/** What is left at each provider that would do the work of these tickets, by its name. */
function leftByProvider(starting: Ticket[]) {
  const names = [...new Set(starting.flatMap(t => t.tokensLeft.map(p => p.provider)))];
  return names.map(name => ({ name, least: lowest(starting.flatMap(t => t.tokensLeft.filter(p => p.provider === name))) }));
}

/** What is left for the tickets that a button starts. Null until Ting has asked. */
export function tokensLeft(starting: Ticket[]): { text: string; tone: Tone } | null {
  const all = leftByProvider(starting);
  if (!all.length) return null;
  const tone = all.some(p => isLow(p.least)) ? "warning" : "secondary";
  const [one, ...others] = all;
  if (others.length) return { text: `Tokens left: ${all.map(p => `${p.name} ${p.least ? `${p.least.left}%` : "unknown"}`).join(", ")}`, tone };
  return { text: one!.least ? `${one!.least.left}% tokens left` : "Tokens left: unknown", tone };
}

/** The same with when that is over, for where there is room for it. */
export function tokensLeftUntil(starting: Ticket[], now: Date) {
  const left = tokensLeft(starting);
  const all = leftByProvider(starting);
  // Several providers reset at their own times.
  const resetsAt = all.length === 1 && all[0]!.least?.resetsAt;
  const reset = resetsAt && resetTime(resetsAt, now);
  return left && reset ? { ...left, text: `${left.text} until ${reset.time}` } : left;
}

export type LowQuestion = { title: string; text: string; wait: string };

/** What to ask before these tickets start by hand with few tokens left. Null when there is nothing to ask. `canWait`: a run can start them after the reset. */
export function lowQuestion(starting: Ticket[], canWait: boolean, now: Date): LowQuestion | null {
  const low = starting.filter(t => isLow(t.tokens) && !isFix(t));
  // A run starts what it can, and leaves the rest for after the reset. Tickets that start one by one have to be able to start, all of them.
  if (!low.length || (canWait && low.length < starting.length)) return null;
  const { left, resetsAt } = low.map(t => t.tokens!).reduce((a, b) => b.left < a.left ? b : a);
  const reset = resetsAt && resetTime(resetsAt, now);
  return {
    title: `Start ${low.length === 1 ? `“${low[0]!.title}”` : count(low.length, "ticket")} with ${left}% left?`,
    text: `${low.length === 1 ? "It" : "They"} may stop halfway${reset ? ` and continue after ${reset.time}` : ""}. The code is kept.`,
    wait: !canWait ? "Not now" : reset ? `Wait until ${reset.time}` : "Wait",
  };
}

/** From its own page, a ticket can wait for the reset only as a run of its spec, and not in place of one that is there. */
export const ticketCanWait = (spec: Spec, t: Ticket) => !!spec.thread && !spec.manager && canBeNext(spec, t);

/** What a run that stood still for an approval goes on with, once the user approves the spec's text and `approving`. */
export function goesOnWith(spec: Spec, approving: number[]) {
  if (!spec.thread || spec.manager?.halted !== "blocked") return [];
  return spec.tickets.filter(t => spec.manager!.queue.includes(t.id) && (t.approved || approving.includes(t.id)) && (eligible(t) || resumable(t)));
}

/** What only waits for the user's approval. It is the main button, unless a page has another. */
function approvals(spec: Spec): Action[] {
  if (!spec.approved) return [{ do: "approve", label: "Approve", tickets: spec.tickets.map(t => t.id), primary: true }];
  const open = toApprove(spec.tickets).filter(t => !asks(t));
  return open.length ? [{ do: "approve", label: open.length === 1 ? `Approve T-${open[0]!.id}` : `Approve ${open.length} tickets`, tickets: open.map(t => t.id), primary: true }] : [];
}
const secondary = ({ primary: _, ...action }: Action) => action as Action;

/** The button that starts work, while there is a ticket to start. */
const starts = (spec: Spec, action: Action & { do: "run" | "resume" }): Action[] => selection(spec, action.do, false).length ? [action] : [];

/** Whether a pull request holds code of this spec. */
export const hasCode = (spec: Spec) => spec.pullRequests.some(p => p.state !== "closed");
const specCode = (spec: Spec): Action[] => hasCode(spec) ? [{ do: "code", label: "Code changes" }] : [];

/** The buttons on the code changes of a spec. */
export const specCodeActions = (spec: Spec): Action[] =>
  [...openThread(spec.thread), ...openPulls(spec).map(p => ({ ...openPull(p.url), primary: true as const }))];
/** The same for one ticket. Its pull request may hold other tickets too, so it is never the main button. */
export const ticketCodeActions = (t: Ticket): Action[] => [...openThread(t.run?.thread), ...(t.pr ? [openPull(t.pr)] : [])];

/** Who answers a question about a line: the builder, or the spec's thread once the builder is finished and its worktree gone. */
export const threadToAsk = (spec: Spec, t: Ticket) => t.status === "done" ? spec.thread : t.run?.thread ?? spec.thread;

/** The user approved an earlier text, so nothing new starts until they continue with this one. */
export const rewordedSpec = (spec: Spec) => spec.oldText !== null && !isDone(spec);

/** What changed after the user approved it, for a ticket that waits for an answer. It goes on only with an approved text. */
function reworded(spec: Spec, t: Ticket) {
  return !asks(t) || (spec.approved && t.approved) ? null : `${spec.approved ? named(t) : "The spec"} changed after you approved it`;
}
const approveChanges = (t: Ticket): Action => ({ do: "approve", label: "Approve changes", tickets: [t.id], primary: true });

const openTicket = (t: Ticket): Action => ({ do: "view", label: `Open T-${t.id}`, ticket: t.id, view: null, primary: true });

export function specActions(spec: Spec): Action[] {
  const thread = openThread(spec.thread);
  const running = spec.tickets.some(t => t.running);
  const stop: Action = { do: "stop", label: "Stop" };
  // Without a planning thread nothing starts by itself, so there is nothing to pause.
  const pause: Action[] = running || (spec.manager && !spec.manager.paused) ? [spec.thread ? { do: "pause", label: "Pause" } : stop] : [];
  if (beingFixed(spec)) return [...thread, stop];
  const approve = approvals(spec);
  const start = (action: Action & { do: "run" | "resume" }) => [...starts(spec, action).map(a => approve.length ? secondary(a) : a), ...approve];
  switch (spec.state.state) {
    case "Draft": return spec.tickets.length && spec.thread ? thread
      : [spec.thread ? { do: "thread", label: "Plan in chat", thread: spec.thread, primary: true } : { do: "plan", label: "Plan in chat", primary: true }];
    case "Ready to run": return [...thread, ...start({ do: "run", label: "Run", primary: true })];
    case "Waiting for approval": return [...thread, { do: "edit", label: "Edit" }, ...approve];
    case "Paused": return [...thread, ...start({ do: "resume", label: "Resume", primary: true })];
    case "Running": return [...thread, ...pause, ...approve];
    case "Waiting for tokens": return [...thread, ...pause,
      // A ticket in line can wait for tokens without a run, and then there is none to continue.
      ...(spec.manager && !spec.manager.paused ? [{ do: "startAnyway" as const, label: "Continue now" }] : []), ...approve];
    case "Stopped": {
      if (isDone(spec)) return [...thread, { do: "finalReview", label: "Run final review", primary: true }];
      if (selection(spec, "retry", true).some(t => canBeNext(spec, t))) return [...thread, { do: "retry", label: "Retry", primary: true }];
      if (approve.length) return [...thread, ...approve];
      return [...thread, ...spec.tickets.filter(t => t.state.mark === "stopped").slice(0, 1).map(openTicket)];
    }
    case "Final review": return [...thread, stop];
    case "Fixing checks": return [...thread, ...(running || pause.length ? [stop] : [])];
    case "Ready to merge": return [...thread, ...specCode(spec), ...openPulls(spec).map(p => ({ ...openPull(p.url), primary: true as const }))];
    case "Merged": return [...thread, ...spec.pullRequests.filter(p => p.state === "merged").map(p => openPull(p.url))];
    case "Dropped": return [...thread, { do: "bringBack", label: "Bring back" }];
    case "Needs you": {
      const asked = spec.tickets.find(t => asks(t) && t.run?.thread);
      if (rewordedSpec(spec)) return [...(asked ? [{ do: "thread" as const, label: "Answer", thread: asked.run!.thread! }] : thread), { do: "continue", label: "Continue with the new text", primary: true }];
      const changed = spec.tickets.find(t => reworded(spec, t));
      if (changed) return [...pause, ...openThread(changed.run?.thread).map(a => ({ ...a, label: "Answer" })), approveChanges(changed)];
      const asking = spec.tickets.find(t => asks(t) && t.run?.thread);
      if (asking) return [...pause, { do: "thread", label: "Answer", thread: asking.run!.thread!, primary: true }];
      const requested = requestedPull(spec);
      if (requested) return [...thread, ...pause, openPull(requested.url), { do: "fixComments", label: "Fix these", primary: true }];
      if (spec.reviewTurnedDown) return [...thread, { do: "accept", label: "Accept without changes", primary: true }];
      if (spec.pullForUser) return [...thread, ...pause, { ...openPull(spec.pullForUser), primary: true }];
      const waits = spec.tickets.find(t => t.id === spec.ticketForUser) ?? spec.tickets.find(t => t.state.mark === "needs you");
      if (waits && !(spec.approved && waits.approved) && awaitsReview(spec, waits)) return [...thread, ...pause, ...approve];
      if (waits) return [...thread, ...pause, awaitsReview(spec, waits) ? { do: "reReview", label: `Re-review T-${waits.id}`, ticket: waits.id, primary: true } : openTicket(waits)];
      return [...thread, ...start({ do: "resume", label: "Resume", primary: true })];
    }
  }
}

/** What Ting has checked about a spec that can be merged. */
export function verified(spec: Spec) {
  const pulls = openPulls(spec);
  const total = pulls.every(p => p.total !== null) ? pulls.reduce((sum, p) => sum + p.total!, 0) : 0;
  return [spec.finalReview?.passed && "Final review passed", total > 0 && (total === 1 ? "The check passes" : `All ${total} checks pass`), "No conflicts"].filter((s): s is string => !!s);
}

function pullBanner(p: Pull, fixing: boolean): Banner {
  const next = fixing ? "The agent is fixing it, then it’s reviewed again." : undefined;
  if (p.checks === "failing" && p.failing.length) {
    const names = p.failing.slice(0, 3).map((name, i) => i ? name : name[0]!.toUpperCase() + name.slice(1));
    const failed = p.failing.length > 3 ? `${names.join(", ")} and ${p.failing.length - 3} more` : inWords(names);
    return { title: `${p.total && p.total >= p.failing.length ? `${p.failing.length} of ${count(p.total, "check")}` : count(p.failing.length, "check")} failed on PR #${p.number}`,
      text: [`${failed} failed.`, next].filter(Boolean).join(" "),
      action: { do: "link", label: p.failing.length > 1 ? "See checks" : "See check", url: `${p.url}/checks` } };
  }
  return { title: p.conflict ? `PR #${p.number} has conflicts` : `Checks failed on PR #${p.number}`, text: next, action: openPull(p.url) };
}

/** What to do when no ticket can start: a ticket that another one waits for comes first. */
function makeReady(spec: Spec) {
  const todo = spec.tickets.filter(t => t.status === "todo");
  const t = todo.find(t => spec.tickets.some(other => eligible(other) && other.state.waitsFor === t.id)) ?? todo[0];
  return t && `Open ${named(t)} and choose Edit to make it ready.`;
}

/** A paused spec whose next ticket starts after a merge. While paused, the agent does not fix that pull request either. */
function heldByPull(spec: Spec, next: Ticket): Banner | null {
  const url = mergeBefore(spec, next);
  if (!url) return null;
  const p = openPulls(spec).find(p => p.url.toLowerCase() === url.toLowerCase());
  if (!p || !(p.conflict || p.checks === "failing"))
    return { title: `${named(next)} waits for PR #${prNumber(url)} to merge`, text: "Choose Resume, and it starts after the merge.", action: openPull(url) };
  const banner = pullBanner(p, false);
  return { ...banner, text: [banner.text, "Choose Resume, and the agent fixes it."].filter(Boolean).join(" ") };
}

export function specBanner(spec: Spec, now: Date): Banner | null {
  const { state, line } = spec.state;
  const fixing = beingFixed(spec);
  if (fixing) return pullBanner(fixing, true);
  const report: Action | undefined = spec.finalReview?.report ? { do: "readReview", label: "Read review" } : undefined;
  switch (state) {
    case "Running": {
      const found = spec.tickets.filter(t => t.finding && t.status !== "done");
      if (!found.length || !report) return null;
      return { title: `Final review found ${count(found.length, "problem")}`, text: found.map(t => problemIn(t.finding!).title).join(" "), action: report };
    }
    case "Final review": return { title: line, text: "Looks for tickets that clash and parts of the spec nobody built.",
      ...(spec.finalReview?.startedAt && !line.endsWith("yet") && { aside: durationOf(spec.finalReview.startedAt, now) }) };
    case "Fixing checks": {
      const p = openPulls(spec).find(p => p.conflict || p.checks === "failing");
      return p ? pullBanner(p, false) : { title: line, text: "This page updates by itself." };
    }
    case "Waiting for tokens": return { title: line, text: "Running tickets finish. No new ones start until your limit resets." };
    case "Ready to merge": {
      const n = spec.unpublishedEvidence.length;
      return { title: verified(spec).map(line => `${line}.`).join(" "), tone: "success",
        ...(n > 0 && { text: `Evidence for ${count(n, "ticket")} isn’t published yet.`, action: { do: "evidence", label: "Look through and publish" } }) };
    }
    case "Merged": return spec.suggestion && { title: `Reviews found the same bug ${spec.suggestion.times} times`, text: spec.suggestion.what,
      choices: [{ do: "declineSuggestion", label: "No thanks" }, { do: "acceptSuggestion", label: "Make it a ticket", primary: true }] };
    case "Dropped": {
      const [left] = openPulls(spec);
      return left ? { title: `PR #${left.number} is still open`, text: "Close it on GitHub if you won’t use the code.", action: openPull(left.url) } : null;
    }
    case "Stopped": return isDone(spec) ? { title: line } : null;
    case "Ready to run": case "Paused": {
      const [next] = selection(spec, "run", false);
      if (state === "Paused" && next) return heldByPull(spec, next);
      return isDone(spec) || spec.tickets.some(t => t.running) || next || approvals(spec).length ? null
        : { title: "No ticket can start yet", text: makeReady(spec) ?? "Open a ticket and choose Edit to make it ready." };
    }
    // The card of a ticket that asks something shows its question.
    case "Needs you": {
      if (requestedPull(spec)) return null; // the comments say it
      if (rewordedSpec(spec)) {
        const running = spec.tickets.filter(t => t.running).length;
        return { title: "The spec changed", text: `No new tickets start until you continue.${running ? ` ${count(running, "running ticket")} ${running === 1 ? "finishes" : "finish"} with the old text.` : ""}`, action: { do: "changes", label: "See what changed" } };
      }
      const changed = spec.tickets.map(t => reworded(spec, t)).find(Boolean);
      if (changed) return { title: changed, text: "Approve the new text, and the ticket goes on with your answer." };
      return spec.tickets.some(asks) ? null : { title: line, action: report, ...(!specActions(spec).some(a => a.primary) && { text: makeReady(spec) }) };
    }
    default: return null;
  }
}

const dated: SpecState[] = ["Ready to run", "Waiting for approval", "Running", "Needs you", "Stopped", "Paused"];

/** A card's second line, with its tone. */
export function cardLine(spec: Spec, t: Ticket, now: Date): { text: string; tone: Tone } | null {
  const { column, mark } = t.state;
  const chooses = choosesAmount(spec) && !spec.tickets.some(t => t.running) || spec.state.state === "Waiting for tokens";
  const fixing = !!beingFixed(spec) || solving(spec).length > 0;
  const text = column === "Done" && (fixing || !dated.includes(spec.state.state)) ? null : timedLine(t.state, now) ?? (chooses && t.id === nextTicket(spec)?.id ? "Next" : null);
  const tone = column === "Ready" || mark === "done" || !mark ? "secondary" : mark === "running" ? "accent" : mark === "stopped" ? "danger" : "warning";
  return text ? { text, tone } : null;
}

/** Where a dragged ticket can go. `zone`: what the column offers. `release`: what the card says over it. */
export type Drop = { to: Column; zone: string; release: string };
/** The server decides about every move. This only says which one a card can offer. */
export function dropOf(spec: Spec, t: Ticket): Drop | null {
  if (asks(t)) return null;
  if (t.running) return { to: "Ready", zone: "Stop this ticket", release: "Release to stop it" };
  if (t.status === "todo") return { to: "Ready", zone: "Mark this ticket ready", release: "Release to mark it ready" };
  if (t.state.column === "Ready") return { to: "Running", zone: "Start this ticket", release: "Release to start it" };
  return canRequestChanges(spec, spec.pullRequests, t) ? { to: "Running", zone: "Request changes", release: "Release to request changes" } : null;
}

export function ticketHeading(spec: Spec, t: Ticket, now: Date): Heading {
  const id = `T-${t.id}`;
  const { column, mark, line } = t.state;
  if (mark === "running") {
    const [label = "", ...rest] = timedLine(t.state, now)!.split(" · ");
    return { label, tone: "accent", details: [...rest, id] };
  }
  if (mark === "done") return { label: "Done", tone: "success", details: [...(t.pr ? [`in PR #${prNumber(t.pr)}`] : []), id] };
  if (mark === "stopped") return { label: "Stopped", tone: "danger", details: [`in ${column}`, id] };
  if (mark === "needs you") return { label: "Needs you", tone: "warning", details: [id, `in ${column}`] };
  return { label: column, tone: "secondary", details: [id, ...(line ? [goesOn(line)] : nextTicket(spec)?.id === t.id ? ["next in line"] : !spec.approved && column === "Ready" ? ["the spec’s text needs your approval"] : [])] };
}

export function ticketActions(spec: Spec, t: Ticket): Action[] {
  const thread = openThread(t.run?.thread);
  if (t.running) return [...thread, { do: "stop", label: "Stop" }];
  if (t.status === "done") return [...thread, ...(t.pr ? [openPull(t.pr)] : [])];
  if (spec.state.state === "Dropped") return thread;
  if (reworded(spec, t)) return [...thread.map(a => ({ ...a, label: "Answer in chat" })), approveChanges(t)];
  if (asks(t)) return thread.map(a => ({ ...a, label: "Answer in chat", primary: true }));
  const review = awaitsReview(spec, t);
  if (review || startable(spec, t) || toApprove([t]).length) {
    // The spec's own page is where the user approves its text.
    if (!spec.approved) return [...thread, { do: "edit", label: "Edit" }];
    if (!t.approved) return [...thread, { do: "approve", label: "Approve", tickets: [t.id], primary: true }];
  }
  if (review) return [...thread, ...(t.pr ? [openPull(t.pr)] : []), { do: "reReview", label: "Re-review", ticket: t.id, primary: true }];
  if (startable(spec, t)) return [...thread, resumable(t) ? { do: "retry", label: "Retry", primary: true } : { do: "run", label: "Run", primary: true }];
  if (t.state.mark === "needs you" && t.pr) return [...thread, { ...openPull(t.pr), primary: true }];
  if (t.state.mark && t.run) return [...thread, { do: "view", label: "Open review", ticket: t.id, view: "review", primary: true }];
  if (t.status === "todo" && t.project) return [{ do: "edit", label: "Edit" }, { do: "markReady", label: "Mark ready", primary: true }];
  return t.status === "todo" || !t.project ? [{ do: "edit", label: "Edit" }] : thread;
}

/** Why a ticket stands still, or what it was sent back for. */
export function ticketReason(t: Ticket, run: Run | null, spec: Spec): { title: string; text: string } | null {
  const question = asks(t);
  const changed = reworded(spec, t);
  if (question) return { title: question.text, text: [question.context, changed && `${changed}. Approve the new text, and the ticket goes on with your answer.`].filter(Boolean).join(" ") };
  const kept = "The code is saved, and Retry continues from here.";
  const last = run?.rounds.filter(r => r.finishedAt).at(-1);
  if (t.state.mark === "stopped" && t.state.line) {
    const why = requestedChanges(run?.outcome ?? null) ? last?.summary : null;
    return run?.outcome?.kind === "stopped" ? { title: "This ticket was stopped", text: kept }
      : { title: t.state.line, text: [why, resumable(t) && kept].filter(Boolean).join(" ") };
  }
  if (t.finding && t.status !== "done") {
    const { title, text } = problemIn(t.finding);
    return { title: `The final review found a problem: ${goesOn(title)}`, text };
  }
  return t.state.mark === "needs you" && t.state.line ? { title: t.state.line, text: "" } : null;
}

type Editable = Pick<Ticket, "title" | "body"> & Partial<Pick<Ticket, "project" | "after" | "status" | "effort" | "specialists">> & { planningProject?: string | null };
/** Whether someone changed what an open form edits, so that saving it would undo their work. Ting's own notes on a ticket are not in the form. */
export function clash<T extends Editable>(opened: T, now: T) {
  const parts = (x: Editable) => JSON.stringify([x.title, x.body, x.planningProject, x.project, x.after, x.status, x.effort, x.specialists]);
  return parts(opened) !== parts(now);
}

/** For each item of the checklist, whether a review confirmed it. False also means that nobody knows. */
export function ticked(items: string[], rounds: Run["rounds"]) {
  const confirmed = new Set(rounds.flatMap(r => (r.confirmed ?? []).map(n => r.checklist?.[n - 1])));
  return items.map(text => confirmed.has(text));
}

export type Event = { at: string; text: string; tone?: Exclude<Tone, "plain" | "secondary"> };

const clock = (at: string | null | undefined, now: Date) => {
  if (!at) return "";
  const date = new Date(at);
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return `${date.getDate()} ${date.toLocaleDateString("en-GB", { month: "short" })}`;
};

function doing(run: Run, line: string) {
  const round = run.rounds.at(-1)?.round;
  if (run.phase === "implementing" && !round) return latestLines(run.latest).at(-1) ?? line;
  return line.startsWith("Fixing") && round ? `${line.split(" · ")[0]} from review ${round}` : line;
}

/** What happened to a ticket, the newest first, with one line per review. */
export function ticketEvents(t: Ticket, run: Run | null, now: Date): Event[] {
  const events: Event[] = [];
  const add = (at: string | null | undefined, text: string, tone?: Event["tone"]) => { events.push({ at: clock(at, now), text, ...(tone && { tone }) }); };
  const rounds = run?.rounds ?? [];
  const reviewed = rounds.filter(r => r.finishedAt);
  const last = reviewed.at(-1);
  // Until it starts again, the record is about the work from before the final review.
  const before = !!run && run.queuedAt === t.oldRun;
  if (t.finding && t.status !== "done" && (before || !run)) add(null, "The final review sent it back", "warning");
  if (t.sentBackBy && (before || !run)) add(null, t.sentBackBy === "user" ? "You requested changes" : "You sent it back with comments from GitHub", "warning");
  if (t.running && run) events.push({ at: "Now", text: doing(run, t.state.line ?? "Working"), tone: "accent" });
  else if (run && !before) {
    if (asks(t)) add(run.finishedAt, "The agent stopped to ask you", "warning");
    else if (t.state.mark === "stopped") add(run.finishedAt, last ? `Stopped after review ${last.round}` : "Stopped", "danger");
  }
  for (const [i, r] of [...reviewed.entries()].reverse()) {
    const bugs = bugsIn(r.findings);
    const fixed = reviewed.slice(i + 1).some(later => later.pass);
    const found = r.summary ? `Review ${r.round}: ${r.summary.replace(/([^.!?])$/, "$1.")}` : `Review ${r.round} found ${bugs ? count(bugs, "bug") : "bugs"}${fixed ? "." : ""}`;
    if (r.pass) add(r.finishedAt, `Review ${r.round} passed`, r === last && !events.length ? "success" : undefined);
    else add(r.finishedAt, fixed ? `${found} Fixed.` : found);
  }
  if (rounds[0]) add(rounds[0].startedAt, "Built");
  else if (run?.implementer && !asks(t)) add(run.implementer.startedAt, "Started");
  else add(t.createdAt, "Ticket written from the spec");
  return events;
}

/** The files a ticket has changed, as far as its run knows. */
export function ticketFiles(t: Ticket, run: Run | null, live: number | null): { label: string; files: number } | null {
  const reviewed = run?.rounds.at(-1);
  if (reviewed) return { label: "Code changes", files: reviewed.files };
  return t.running && live ? { label: "Code so far", files: live } : null;
}


const evidenceState: Record<Evidence["status"], { label: string; tone: Tone }> = {
  ready: { label: "Ready to publish", tone: "warning" }, published: { label: "Published", tone: "success" },
  stale: { label: "Out of date", tone: "warning" }, capturing: { label: "Being collected", tone: "accent" },
  empty: { label: "No evidence yet", tone: "secondary" }, closed: { label: "Not published", tone: "secondary" },
  off: { label: "Evidence is off", tone: "secondary" }, error: { label: "Couldn’t be collected", tone: "warning" },
};

export function evidenceHeading(t: Ticket, e: Evidence): Heading {
  const id = `T-${t.id}`;
  return { ...evidenceState[e.status], details: e.status === "ready" ? [id, "only this ticket"] : e.status === "published" ? [`in PR #${e.pr}`, id] : [id] };
}

/** What the page says when there is no report to look at. Null when there is one that is up to date. */
export function evidenceMissing(e: Evidence): { title: string; text: string } | null {
  switch (e.status) {
    case "stale": return { title: "The code changed since this was captured",
      text: `Capture again so it shows the code you’re about to merge.${e.url ? " What you already published stays on the PR until then." : ""}` };
    case "capturing": return { title: "Capturing now", text: "The result shows up here. This page updates by itself." };
    case "empty": return e.pr ? { title: "The agent didn’t leave any", text: "Capture runs the app before and after the change in its own thread, and shows the result here." }
      : { title: "No pull request yet", text: "Evidence goes on the ticket’s pull request, so it can be captured once there is one." };
    case "error": return { title: "The capture didn’t work", text: e.message };
    case "closed": return e.preview ? null : { title: `PR #${e.pr} is closed`, text: "Nothing can be published to it." };
    case "off": return { title: "Evidence is off for this project", text: "Turn it on in the project’s settings." };
    default: return null;
  }
}

/** What leaves this machine when the user publishes. */
export function evidenceGoesTo(e: Evidence & { preview: NonNullable<Evidence["preview"]> }) {
  const having = (end: string) => e.preview.files.filter(f => f.name.endsWith(end)).length;
  const images = having(".png"), videos = having(".mp4");
  const parts = [images && count(images, "screenshot"), videos && count(videos, "video"), having(".html") && "the demo", "this text"].filter((p): p is string => !!p);
  const what = inWords(parts);
  return `${what[0]!.toUpperCase()}${what.slice(1)} ${parts.length > 1 ? "go" : "goes"} to PR #${e.pr} in ${e.repo}. Ting can’t spot private data for you.`;
}

export type EvidenceRow = { ticket: number; title: string; note: string; tone: Tone; project: string; pr?: number; repo?: string; digest: string | null; /** Whether it can be published now. */ ready: boolean };

/** The spec's tickets that have evidence. `failed`: why one could not be published, by ticket. */
export function evidenceRows(spec: Spec, { tickets }: SpecEvidence, failed: ReadonlyMap<number, string>): EvidenceRow[] {
  return tickets.map(({ ticket, project, status, pr, repo, digest }) => {
    const ready = status === "ready" && !!digest;
    const reason = ready ? failed.get(ticket) : undefined;
    const [note, tone]: [string, Tone] = reason ? [`Couldn’t publish: ${reason}`, "danger"]
      : ready ? ["Before and after", "secondary"]
      : status === "stale" ? ["Out of date, code changed after", "warning"]
      : [evidenceState[status].label, evidenceState[status].tone];
    return { ticket, title: spec.tickets.find(t => t.id === ticket)?.title ?? `T-${ticket}`, note, tone, project, pr, repo, digest, ready };
  });
}

/** The rows that Publish takes: all that can be published, except those the user left out. */
export const chosenEvidence = (rows: EvidenceRow[], leftOut: ReadonlySet<number>) => rows.filter(r => r.ready && !leftOut.has(r.ticket));

/** What the user is asked about before all of it is published. Other choices, or newer files, are another question. */
export const evidenceAsked = (chosen: EvidenceRow[]) => JSON.stringify(chosen.map(r => [r.ticket, r.digest]));

/** Where the evidence of these tickets goes when the user publishes it. */
export function chosenGoesTo(chosen: EvidenceRow[]) {
  const pulls = [...new Set(chosen.map(r => `PR #${r.pr} in ${r.repo}`))];
  return `Everything in the evidence of ${count(chosen.length, "ticket")} goes to ${inWords(pulls)}. Ting can’t spot private data for you.`;
}

export function specEvidenceHeading(rows: EvidenceRow[], chosen: number): Heading {
  const pulls = [...new Set(rows.flatMap(r => r.pr ? [`#${r.pr}`] : []))];
  const pull = pulls.length ? [`${pulls.length > 1 ? "PRs" : "PR"} ${inWords(pulls)}`] : [];
  if (rows.some(r => r.ready)) return { ...evidenceState.ready, details: [`${chosen} of ${rows.length}`, ...pull] };
  if (rows.length && rows.every(r => r.tone === "success")) return { ...evidenceState.published, details: [count(rows.length, "ticket"), ...pull] };
  return { label: "Nothing to publish", tone: "secondary", details: pull };
}

/** The line under the list. */
export function evidenceFooter(nothing: number, listed: number) {
  const others = nothing > 0 && `${nothing} ${listed ? "other " : ""}${nothing === 1 ? "ticket has" : "tickets have"} nothing to show.`;
  return [others, listed > 0 && "Anyone who can open the PR can see what you publish."].filter(Boolean).join(" ");
}

/** The state of a ticket's evidence on the ticket's own page. */
export const evidenceLabel = (e: Evidence) => e.status === "empty" ? { label: "Nothing to show", tone: "secondary" as const } : evidenceState[e.status];

// On a phone. Follows board 9.

/** A line without the number of a ticket whose title it has too. */
export const withoutNumbers = (line: string) => line.replace(/T-\d+ (?=“)/g, "");

/** The buttons at the bottom of the page, and those that are in the "⋯" menu for lack of room. */
export type PhoneActions = { bar: Action[]; more: Action[] };
function forPhone(actions: Action[]): PhoneActions {
  const main = [...actions].reverse().find(a => a.primary) ?? actions.at(-1);
  const bar = [...new Set([actions[0], main])].filter(a => !!a);
  return { bar, more: actions.filter(a => !bar.includes(a)) };
}

/** Editing is for desktop, code changes have a row of their own, and a question is answered on its ticket's page. */
export function phoneSpecActions(spec: Spec): PhoneActions {
  const asking = spec.tickets.find(t => asks(t) && t.run?.thread);
  return forPhone(specActions(spec).filter(a => a.do !== "edit" && a.do !== "code").map(a =>
    asking && a.do === "thread" && a.thread === asking.run!.thread ? { do: "view", label: a.label, ticket: asking.id, view: null, ...(a.primary && { primary: true }) } : a));
}

/** `canRequest`: the ticket can be sent back. */
export function phoneTicketActions(spec: Spec, t: Ticket, canRequest: boolean): PhoneActions {
  const thread = openThread(t.run?.thread);
  if (canRequest) return { bar: [...thread, { do: "requestChanges", label: "Request changes" }], more: ticketActions(spec, t).filter(a => a.do !== "thread") };
  if (canAnswer(spec, t)) return { bar: [...thread, { do: "answer", label: "Answer", primary: true }], more: [] };
  return forPhone(ticketActions(spec, t).filter(a => a.do !== "edit"));
}

/** Whether an answer from the ticket's page lets it go on. A text that changed has to be approved first. */
export const canAnswer = (spec: Spec, t: Ticket) => !!asks(t) && !!t.run?.thread && !reworded(spec, t) && spec.state.state !== "Dropped";

/** A spec's line in the list: the question itself, and what was checked before it could be merged. */
export function phoneSpecLine(spec: Spec, line: string) {
  const asked = spec.tickets.flatMap(t => asks(t) ?? []);
  const [pull, ...others] = openPulls(spec);
  if (spec.state.state === "Needs you" && asked.length === 1) return asked[0]!.text;
  if (spec.state.state === "Ready to merge" && pull?.total && !others.length) return `All checks pass · PR #${pull.number}`;
  return withoutNumbers(line);
}

export function phoneSpecHeading(spec: Spec, now: Date): Heading {
  const { details: [, ...details], ...heading } = specHeading(spec, now);
  return { ...heading, details: spec.state.state === "Ready to merge" ? details.filter(d => !d.startsWith("PR")) : details };
}
export function phoneTicketHeading(spec: Spec, t: Ticket, now: Date): Heading {
  const heading = ticketHeading(spec, t, now);
  return asks(t) ? { ...heading, details: [`T-${t.id}`] } : heading;
}

const phoneOrder: Column[] = ["Running", "Review", "Ready", "To do", "Done"];
/** The steps that have tickets, with what goes on now first. */
export const phoneSteps = (spec: Spec) => phoneOrder.flatMap(name => {
  const tickets = spec.tickets.filter(t => t.state.column === name);
  return tickets.length ? [{ name, tickets, folded: name === "Done" }] : [];
});
