import { notApproved, unmergedPull, type SavedRun, type StoredSpec } from "./backlog.ts";
import { isLow, type Tokens } from "./tokens.ts";
import { asks, canBeNext, eligible, isFix, mergeBefore, resumable, startable, type TicketFacts } from "./states.ts";

export type { SavedRun };
export type Item = TicketFacts;
export type Plan = StoredSpec & { approved: boolean; tickets: Item[]; /** Every ticket is Done and the final review comes next. */ finalReviewNext?: boolean; /** Every ticket is Done, and Ting still follows the pull requests until they can be merged. */ checksNext?: boolean; /** Why the pull request that has to merge next can't be merged yet. */ mergeHeldBy?: string | null; /** Findings of the final review were closed without being solved, and the user has not accepted that. */ reviewTurnedDown?: boolean };
export type Headline = "needs you" | "is done" | "is ready to merge";
type Scope = { id: number; revision: number };
type Session = {
  limit: number; remaining: Set<number>; started: Set<number>;
  followUp: boolean; ask: boolean; paused: boolean; halted: "user" | "blocked" | null; haltedAt: string | null; message: string; draining: boolean; again: boolean;
  /** Read back after a restart. It starts nothing until the workers that were cut off are settled. */
  waking: boolean;
  /** Tickets a restart cut off, to carry on before anything new starts. */
  cut: number[];
  /** The user let it start work with few tokens left. */
  anyway: boolean;
  /** Tickets that had ended when the run paused itself. That notification was about them too. */
  told: Set<number>;
  /** Paused because the spec was brought back. It ends as soon as the user goes on with any part of the spec. */
  broughtBack?: boolean;
};

const LOW_ON_TOKENS = "Waiting for tokens.";
const COMPLETE = "Run complete. Review the pull requests.";

/** Why this work may not go on: it is no longer what the user approved. */
export function changedSince(plan: Plan, ids: Iterable<number>) {
  if (!plan.approved) return "The spec changed after you approved it. Open it in Ting and choose Continue with the new text.";
  const changed = [...ids].filter(id => !plan.tickets.find(t => t.id === id)?.approved).map(id => `T-${id}`);
  return changed.length ? `${changed.join(" and ")} changed after you approved ${changed.length === 1 ? "it" : "them"}. Approve ${changed.length === 1 ? "it" : "them"} in Ting to continue.` : null;
}

const hasFailed = (t: Item) => t.status === "ready" && !t.running && !asks(t) && ["fail", "changes"].includes(t.run?.outcome?.kind ?? "");

// A run used to end with the plugin session, so that a reload never started work nobody had seen. Approval now
// holds the revision of the spec and of each ticket, so a run may continue by itself while those still match.
export function specManager(ops: {
  read(id: number): Promise<Plan>;
  capacity(): boolean;
  /** What is left for the account that would build this ticket. Null: unknown, which holds nothing back. */
  tokens(ticket: Item): Promise<Tokens | null>;
  launch(ticket: Scope, allowed: () => boolean, session: object): Promise<void>;
  /** Continue a ticket that a restart cut off, or leave it stopped when it is unclear how far it got. */
  carryOn(ticket: Scope, allowed: () => boolean, session: object): Promise<void>;
  saved(): Map<number, SavedRun>;
  save(id: number, run: SavedRun | null): void;
  stop(id: number, session: object): Promise<void>;
  report(id: number, ids: number[], reason: string): Promise<void>;
  /** Reaches the user's devices. Never throws: a lost notification must not stop a run. */
  notify(id: number, ids: number[], headline: Headline, reason: string): Promise<void>;
  changed(): void;
}) {
  const sessions = new Map<number, Session>([...ops.saved()].map(([id, run]) => [id, { ...run, remaining: new Set(run.remaining), started: new Set(run.started),
    followUp: false, draining: false, again: false, waking: !run.paused, cut: [], told: new Set() }]));
  function changed(id: number, s: Session) {
    if (sessions.get(id) === s) ops.save(id, { limit: s.limit, ask: s.ask, paused: s.paused, halted: s.halted, haltedAt: s.haltedAt, message: s.message, anyway: s.anyway, broughtBack: !!s.broughtBack, remaining: [...s.remaining], started: [...s.started] });
    ops.changed();
  }
  // Reserve the spec before the first asynchronous read so Stop can cancel startup.
  const starting = new Map<number, symbol>();
  function state(id: number) {
    const s = sessions.get(id);
    return s ? { paused: s.paused, halted: s.halted, haltedAt: s.haltedAt, limit: s.limit, message: s.message, anyway: s.anyway, remaining: s.remaining.size, queue: [...s.remaining] } : null;
  }

  async function advance(id: number, s: Session) {
    if (s.waking) return;
    if (s.draining) { s.again = true; return; }
    s.draining = true;
    const live = () => sessions.get(id) === s && !s.paused;
    let ended: number[] = [];
    async function report(reason: string) {
      try { await ops.report(id, [...s.started], reason); }
      catch { s.message += " Could not reach the spec thread."; changed(id, s); }
    }
    async function pause(reason: string, followUp = false, notice = reason, halted: Session["halted"] = null) {
      if (!live()) return;
      s.paused = true;
      s.halted = halted;
      s.message = reason;
      s.followUp = followUp;
      s.told = new Set(ended);
      changed(id, s);
      await report(reason);
      await ops.notify(id, [...s.started], reason === COMPLETE ? "is done" : "needs you", notice);
    }
    /** Like pause, for a reason that no ticket shows by itself. */
    const block = (reason: string, followUp = false, notice = reason) => pause(reason, followUp, notice, "blocked");
    // Every sync comes back here while waiting, so tell the spec thread once.
    async function wait(message: string) {
      if (s.message === message) return;
      s.message = message;
      changed(id, s);
      await report(message);
    }
    let running = false;
    try {
      if (s.followUp) {
        const plan = await ops.read(id);
        if (sessions.get(id) === s && s.followUp && !plan.tickets.some(t => s.started.has(t.id) && t.running)) {
          s.followUp = false;
          await report("Remaining workers finished. The spec is still paused.");
        }
        return;
      }
      if (s.cut.length) {
        const plan = await ops.read(id);
        if (!live()) return;
        const { cut } = s;
        s.cut = [];
        const reason = changedSince(plan, [...s.remaining, ...cut]);
        if (reason) return await block(reason);
        for (const t of plan.tickets) if (cut.includes(t.id) && live()) await ops.carryOn(t, live, s);
      }
      while (live()) {
        const plan = await ops.read(id);
        if (!live()) return;
        const active = plan.tickets.filter(t => t.running);
        ended = plan.tickets.filter(t => s.started.has(t.id) && !t.running).map(t => t.id);
        running = active.some(t => s.started.has(t.id));
        const stale = changedSince(plan, []);
        if (stale) return await block(stale, running);
        // Someone started or finished these outside the run.
        for (const t of plan.tickets) if (t.running || t.status === "done") s.remaining.delete(t.id);
        // A question is not a failure. Its answer continues the ticket, and until then only that ticket waits.
        const asking = plan.tickets.filter(t => s.started.has(t.id) && asks(t)).map(t => `T-${t.id}`).join(" and ");
        const stuck = plan.tickets.filter(t => s.started.has(t.id) && !t.running && !asks(t) && t.status !== "done" &&
          (t.status !== "review" || t.syncNote === "Changes requested" || t.syncNote === "Closed without merge"));
        const attention = `${stuck.map(t => `T-${t.id}`).join(" and ")} need${stuck.length === 1 ? "s" : ""} attention. Check the run and review.`;
        // One stuck ticket holds back only what depends on it. Two suggest a shared cause, so stop spending.
        if (stuck.length > 1) return await pause(attention, running);
        if (!s.remaining.size && !active.length && (plan.finalReviewNext || plan.checksNext)) {
          // The run is not over yet, so nobody is told that it is.
          s.paused = true;
          s.message = plan.finalReviewNext ? "All tickets are Done. The final review comes next." : "All tickets are Done. Ting now follows the pull requests.";
          changed(id, s);
          return;
        }
        // The service has told the user about the question, so this only says why the run stands still.
        const waitForAnswer = () => {
          const message = `Waiting for your answer on ${asking}.`;
          if (s.message === message) return;
          s.message = message;
          changed(id, s);
        };
        if (!s.remaining.size) {
          if (asking) return active.length ? undefined : waitForAnswer();
          const asked = plan.tickets.filter(t => t.finding && t.status !== "done").map(t => `T-${t.id}`).join(" and ");
          const failed = plan.tickets.filter(hasFailed).map(t => `T-${t.id}`);
          if (!active.length) await pause(stuck.length ? attention : asked ? `The final review still asks for ${asked}. The spec is not done until that is handled.`
            : plan.reviewTurnedDown ? "What the final review asked for was closed without a fix. Accept that in Ting, or build it." : s.ask ? "Ticket finished. Ask before starting another ticket."
            : failed.length ? `The run is over, but ${failed.join(" and ")} ${failed.length === 1 ? "is" : "are"} still stopped.` : COMPLETE);
          return;
        }
        // One that waits for tokens takes no place, so a fix can go before it.
        if (active.filter(t => !t.heldByTokens).length >= s.limit || !ops.capacity()) return;
        const candidates = plan.tickets.filter(t => s.remaining.has(t.id));
        const free = candidates.filter(t => {
          if (!t.approved) return false;
          if (plan.strategy === "stacked" && active.some(other => other.project === t.project)) return false;
          return startable(plan, t);
        });
        const next = await affordable(s, free);
        if (!live()) return;
        if (!next && free.length) {
          // It goes on by itself, so neither the user nor the spec thread is told.
          if (s.message !== LOW_ON_TOKENS) { s.message = LOW_ON_TOKENS; changed(id, s); }
          return;
        }
        if (!next) {
          if (active.length) return;
          if (stuck.length) return await pause(attention);
          if (asking) return waitForAnswer();
          // A changed ticket holds back only itself, so it is reported once nothing else can start.
          const reason = changedSince(plan, s.remaining) ??
            (candidates.some(t => !eligible(t) && !resumable(t)) ? "Ticket selection changed. Review before restarting." : null);
          if (reason) return await block(reason);
          const merge = plan.strategy === "stacked" && candidates.map(t => unmergedPull(plan.tickets, t)).find(o => o && (!o.syncNote || o.syncNote === "Approved"));
          if (merge) return await wait(`Merge the PR for T-${merge.id} into the spec PR to continue.`);
          const elsewhere = candidates.map(t => mergeBefore(plan, t)).find(Boolean);
          if (elsewhere && plan.mergeHeldBy) {
            // Nothing for the user to do yet, so the spec thread is not told.
            s.message = plan.mergeHeldBy;
            return changed(id, s);
          }
          if (elsewhere) return await wait(`Merge PR #${elsewhere.split("/").pop()} to continue.`);
          const waiting = candidates.find(t => plan.tickets.some(p => p.id === t.after && p.status === "review" &&
            p.pr && p.syncNote !== "Changes requested" && p.syncNote !== "Closed without merge"));
          if (waiting) await wait(`Waiting for T-${waiting.after} approval or merge.`);
          else await block("Waiting on prerequisites. Review blockers before continuing.");
          return;
        }
        s.message = "";
        const allowed = () => live() && ops.capacity();
        s.started.add(next.id);
        await ops.launch(next, allowed, s);
        s.remaining.delete(next.id);
        changed(id, s);
      }
    } catch (e) {
      await block(e instanceof Error ? e.message : "Could not start the next ticket.", running, "Could not start the next ticket.");
    } finally {
      s.draining = false;
      if (s.again && (live() || s.followUp)) { s.again = false; void advance(id, s); }
    }
  }

  /** The first of these tickets that the tokens left allow to start. */
  async function affordable(s: Session, tickets: Item[]) {
    for (const t of tickets) {
      const tokens = await tokensFor(s, t);
      if (s.anyway || !isLow(tokens) || isFix(t)) return t;
    }
  }

  async function tokensFor(s: Session, t: Item) {
    const tokens = await ops.tokens(t);
    if (tokens && !isLow(tokens)) s.anyway = false; // the limit was reset since the user chose that
    return tokens;
  }

  /** Look again whether the runs that wait for tokens can go on, and whether the limit was reset for those that went on anyway. */
  async function wakeForTokens() {
    for (const [id, s] of [...sessions]) {
      if (s.paused || s.waking) continue;
      if (s.message === LOW_ON_TOKENS) void advance(id, s);
      else if (s.anyway) {
        for (const t of (await ops.read(id)).tickets) if (s.anyway && s.remaining.has(t.id)) await tokensFor(s, t);
        if (!s.anyway) changed(id, s);
      }
    }
  }

  async function control(input: { id: number; action: "next" | "start" | "continue" | "pause" | "stop"; revision: number; limit: number; tickets: Scope[] }) {
    const { id, action, revision, tickets, limit } = input;
    const current = sessions.get(id);
    if (action === "pause" || action === "stop") {
      starting.delete(id);
      if (!current) return null;
      const wasLive = !current.paused;
      current.paused = true;
      if (current.halted !== "user") current.haltedAt = new Date().toISOString();
      current.halted = "user";
      current.broughtBack = false;
      current.message = "Paused. Active tickets can finish.";
      changed(id, current);
      if (action === "stop") forget(id);
      if (action === "stop") await Promise.all([...current.started].map(ticket => ops.stop(ticket, current)));
      if (wasLive) await tellFailed(id, current);
      return null;
    }
    if (action === "continue") {
      if (!current || current.paused) throw Error("This spec is not running. Start it again.");
      current.anyway = true;
      changed(id, current);
      void advance(id, current);
      return null;
    }
    if (starting.has(id)) throw Error("Spec is already starting.");
    const token = Symbol();
    starting.set(id, token);
    let plan: Plan;
    try {
      plan = await ops.read(id);
      if (starting.get(id) !== token) return null;
    } finally {
      if (starting.get(id) === token) starting.delete(id);
    }
    const open = [...(plan.approved ? [] : [`S-${id}`]),
      ...plan.tickets.filter(t => !t.approved && tickets.some(other => other.id === t.id)).map(t => `T-${t.id}`)];
    if (open[0]) throw Error(notApproved(open[0], id));
    if (sessions.get(id) !== current || current && !current.paused || plan.revision !== revision ||
        !tickets.length ||
        tickets.some(t => !plan.tickets.some(item => item.id === t.id && item.revision === t.revision && (eligible(item) || resumable(item)))))
      throw Error("The spec or a chosen ticket changed, or it is already running. Check them and start again.");
    if (action === "next" && (tickets.length !== 1 || !plan.tickets.some(t => t.id === tickets[0]?.id && canBeNext(plan, t))))
      throw Error("Choose one unblocked ticket.");
    const s: Session = { followUp: false, ask: action === "next", limit, remaining: new Set(tickets.map(t => t.id)), waking: false, cut: [], anyway: false, told: new Set(),
      // Tickets that are still running, or that wait for an answer, now belong to this run.
      started: new Set(plan.tickets.filter(t => t.running || asks(t)).map(t => t.id)),
      paused: false, halted: null, haltedAt: null, message: "", draining: false, again: false };
    sessions.set(id, s);
    changed(id, s);
    void advance(id, s);
    return null;
  }
  /** The user ended this run before it told them about these tickets. */
  async function tellFailed(id: number, s: Session) {
    const plan = await ops.read(id);
    const failed = plan.droppedAt ? [] : plan.tickets.filter(t => s.started.has(t.id) && hasFailed(t)).map(t => t.id);
    if (!failed.length) return;
    for (const t of failed) s.told.add(t);
    const reason = `${failed.map(t => `T-${t}`).join(" and ")} need${failed.length === 1 ? "s" : ""} attention. Check the run and review.`;
    // Pausing and stopping do not wait for these to arrive.
    void ops.report(id, failed, reason).catch(() => undefined);
    void ops.notify(id, failed, "needs you", reason);
  }
  /** A run that is going takes these on. They are finished work that was sent back, so what it knew about them is out of date. */
  function takeOn(id: number, tickets: number[]) {
    const s = sessions.get(id)!;
    for (const t of tickets) { s.started.delete(t); s.remaining.add(t); }
    changed(id, s);
    void advance(id, s);
  }
  /** The user marked a ticket ready that they had approved. A run of the whole spec takes it along. */
  function join(id: number, ticket: number) {
    const s = sessions.get(id);
    if (s && !s.paused && !s.ask) takeOn(id, [ticket]);
  }
  /** The user started this ticket by hand. A run that is going counts it as one of its own. */
  function startedByHand(id: number, ticket: number) {
    goOn(id);
    const s = sessions.get(id);
    if (!s) return;
    s.told.delete(ticket);
    if (s.paused) return;
    s.remaining.delete(ticket);
    s.started.add(ticket);
    changed(id, s);
  }
  /** Whether the run tells the user that this ticket failed, now or once it can't go on. */
  function tellsOf(id: number, ticket: number) {
    const s = sessions.get(id);
    return !!s && s.started.has(ticket) && (!s.paused || s.told.has(ticket));
  }
  /** Whether the spec's run has as many tickets at work as it may, given the ones that are. */
  function isFull(id: number, active: number[]) {
    const s = sessions.get(id);
    return !!s && active.length >= s.limit && (!s.paused || active.some(n => s.started.has(n)));
  }
  /** Pause a spec whose tickets the user started one by one, so that nothing else starts in it. */
  function pauseAll(id: number) {
    const s: Session = { limit: 1, ask: true, remaining: new Set(), started: new Set(), followUp: false, paused: true, halted: "user", haltedAt: new Date().toISOString(),
      message: "Paused. Active tickets can finish.", draining: false, again: false, waking: false, cut: [], anyway: false, told: new Set() };
    sessions.set(id, s);
    changed(id, s);
  }
  /** The user brought the spec back, and has yet to choose what comes next. */
  function pauseBroughtBack(id: number) {
    pauseAll(id);
    const s = sessions.get(id)!;
    s.broughtBack = true;
    changed(id, s);
  }
  /** The user goes on with a part of this spec. A pause they chose themselves stays until they resume. */
  function goOn(id: number) {
    if (sessions.get(id)?.broughtBack) forget(id);
    else unblock(id);
  }
  /** Drop a run without stopping its workers. */
  function forget(id: number) {
    starting.delete(id);
    sessions.delete(id);
    ops.save(id, null);
    ops.changed();
  }
  /**
   * Continue the runs from before a restart, once the workers of `cut` are settled. One spec at a time, because
   * they share the slots. Returns the tickets that belong to no run.
   */
  async function resume(cut: number[]) {
    const outside = new Set(cut);
    for (const [id, s] of [...sessions]) {
      const own = cut.filter(t => s.remaining.has(t) || s.started.has(t));
      for (const t of own) outside.delete(t);
      if (!s.paused && !s.waking) continue;
      for (const t of own) { s.remaining.delete(t); s.started.add(t); }
      s.waking = false;
      if (s.paused) await finish(id, s, own);
      else { s.cut = own; await advance(id, s); }
    }
    return [...outside];
  }
  /** A paused run starts nothing new, but its running tickets finish, also after a restart. */
  async function finish(id: number, s: Session, cut: number[]) {
    const current = () => sessions.get(id) === s;
    for (const ticket of cut) {
      try {
        const plan = await ops.read(id);
        const reason = changedSince(plan, [ticket]);
        if (reason) throw Error(reason);
        if (current()) await ops.carryOn(plan.tickets.find(t => t.id === ticket)!, current, s);
      } catch (error) {
        if (current()) await hold(id, ticket, error instanceof Error ? error.message : String(error));
      }
    }
  }
  /** Per spec, what `hold` told the user about tickets of a run that is still going. */
  const told = new Map<number, Set<string>>();
  /** Say why a ticket that was started on its own did not continue. A run that is still going keeps its own message, so there the user is only notified, once. */
  async function hold(id: number, ticket: number, reason: string) {
    const current = sessions.get(id);
    if (current && !current.paused) {
      const known = told.get(id) ?? new Set();
      if (known.has(`${ticket} ${reason}`)) return;
      told.set(id, known.add(`${ticket} ${reason}`));
      return ops.notify(id, [], "needs you", reason);
    }
    if (current?.message.startsWith(reason)) return;
    const s: Session = current ?? { limit: 1, ask: true, remaining: new Set(), started: new Set(), followUp: false, paused: true, halted: null, haltedAt: null,
      message: "", draining: false, again: false, waking: false, cut: [], anyway: false, told: new Set() };
    s.started.add(ticket);
    s.halted = "blocked";
    s.message = reason;
    sessions.set(id, s);
    changed(id, s);
    await ops.report(id, [ticket], reason).catch(() => undefined);
    await ops.notify(id, [], "needs you", reason);
  }
  /** The user started a ticket of this spec again, so what blocked its run before is out of date. */
  function unblock(id: number) {
    told.delete(id);
    const s = sessions.get(id);
    if (s?.halted !== "blocked") return;
    s.halted = null;
    s.message = "";
    changed(id, s);
  }
  /** Say how the work after the last ticket went, on a run that has ended. */
  function conclude(id: number, message: string) {
    const s = sessions.get(id);
    if (!s?.paused || s.halted) return;
    s.message = message;
    changed(id, s);
  }
  return { control, takeOn, startedByHand, tellsOf, pauseAll, pauseBroughtBack, goOn, state, join, isFull, forget, resume, hold, unblock, conclude,
    forgetAll() { for (const id of [...sessions.keys(), ...starting.keys()]) forget(id); },
    refresh() { for (const [id, s] of sessions) if (!s.paused || s.followUp) void advance(id, s); },
    wakeForTokens,
    dispose() { starting.clear(); sessions.clear(); } };
}
