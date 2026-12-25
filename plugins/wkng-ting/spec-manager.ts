import { dependencyReady, unmergedPull, type StoredSpec, type StoredTicket } from "./backlog.ts";

export type Item = StoredTicket & { running: boolean; result: string | null };
export type Plan = StoredSpec & { tickets: Item[] };
type Scope = { id: number; revision: number };
type Session = {
  pending?: { run: string; timer: ReturnType<typeof setTimeout> };
  revision: number; limit: number; remaining: Map<number, number>; started: Set<number>;
  followUp: boolean; ask: boolean; paused: boolean; message: string; draining: boolean; again: boolean;
};

export function runnable(plan: Plan, t: Item) {
  const prior = plan.tickets.find(other => other.id === t.after);
  return eligible(t) && !(plan.strategy === "stacked" && unmergedPull(plan.tickets, t)) && (!t.after || !!prior && dependencyReady(plan, t, prior));
}

export function eligible(t: Item) {
  return t.status === "ready" && !!t.project && !t.pr && !t.running && !t.result;
}

const COMPLETE = "Run complete. Review the pull requests.";

// Approval lives only for this plugin session. A reload must never launch fresh work.
export function specManager(ops: {
  read(id: number): Promise<Plan>;
  coordinate(plan: Plan, tickets: number[], limit: number, run: string): Promise<void>;
  capacity(): boolean;
  launch(ticket: Scope, allowed: () => boolean, session: object): Promise<void>;
  stop(id: number, session: object): Promise<void>;
  report(id: number, ids: number[], reason: string): Promise<void>;
  /** Reaches the user's devices. Never throws: a lost notification must not stop a run. */
  notify(id: number, ids: number[], headline: "needs you" | "is done", reason: string): Promise<void>;
  changed(): void;
}) {
  const sessions = new Map<number, Session>();
  // Reserve the spec before the first asynchronous read so Stop can cancel startup.
  const starting = new Map<number, symbol>();
  function state(id: number) {
    const s = sessions.get(id);
    return s ? { paused: s.paused, limit: s.limit, message: s.message, remaining: s.remaining.size } : null;
  }

  function cancelDispatch(s: Session) {
    if (s.pending) clearTimeout(s.pending.timer);
    delete s.pending;
  }

  function dispatch(id: number, run: string, blocked = false) {
    const s = sessions.get(id);
    if (!s?.pending || s.pending.run !== run || s.paused) throw Error("Spec dispatch expired or already used.");
    cancelDispatch(s);
    s.paused = blocked;
    s.message = blocked ? "Check the spec thread for blockers." : "";
    ops.changed();
    if (blocked) void ops.notify(id, [], "needs you", s.message);
    else void advance(id, s);
  }

  async function advance(id: number, s: Session) {
    if (s.pending) return;
    if (s.draining) { s.again = true; return; }
    s.draining = true;
    const live = () => sessions.get(id) === s && !s.paused;
    async function report(reason: string) {
      try { await ops.report(id, [...s.started], reason); }
      catch { s.message += " Could not reach the spec thread."; ops.changed(); }
    }
    async function pause(reason: string, followUp = false, notice = reason) {
      if (!live()) return;
      s.paused = true;
      s.message = reason;
      s.followUp = followUp;
      ops.changed();
      await report(reason);
      await ops.notify(id, [...s.started], reason === COMPLETE ? "is done" : "needs you", notice);
    }
    // Every sync comes back here while waiting, so tell the spec thread once.
    async function wait(message: string) {
      if (s.message === message) return;
      s.message = message;
      ops.changed();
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
      while (live()) {
        const plan = await ops.read(id);
        if (!live()) return;
        const active = plan.tickets.filter(t => t.running);
        running = active.some(t => s.started.has(t.id));
        if (plan.revision !== s.revision) return await pause("Spec changed. Review the plan before restarting.", running);
        const attention = plan.tickets.find(t => s.started.has(t.id) && !t.running && t.status !== "done" &&
          (t.status !== "review" || t.syncNote === "Changes requested" || t.syncNote === "Closed without merge"));
        if (attention) return await pause(`T-${attention.id} needs attention. Check its run and review.`, running);
        if (!s.remaining.size) {
          if (!active.length) await pause(s.ask ? "Ticket finished. Ask before starting another ticket." : COMPLETE);
          return;
        }
        if (active.length >= s.limit || !ops.capacity()) return;
        const candidates = plan.tickets.filter(t => s.remaining.has(t.id));
        if (candidates.length !== s.remaining.size || candidates.some(t => !eligible(t) || s.remaining.get(t.id) !== t.revision))
          return await pause("Ticket selection changed. Review before restarting.", running);
        const next = candidates.find(t => {
          if (plan.strategy === "stacked" && active.some(other => other.project === t.project)) return false;
          return runnable(plan, t);
        });
        if (!next) {
          if (active.length) return;
          const merge = plan.strategy === "stacked" && candidates.map(t => unmergedPull(plan.tickets, t)).find(o => o && (!o.syncNote || o.syncNote === "Approved"));
          if (merge) return await wait(`Merge the PR for T-${merge.id} into the spec PR to continue.`);
          const waiting = candidates.find(t => plan.tickets.some(p => p.id === t.after && p.status === "review" &&
            p.pr && p.syncNote !== "Changes requested" && p.syncNote !== "Closed without merge"));
          if (waiting) await wait(`Waiting for T-${waiting.after} approval or merge.`);
          else await pause("Waiting on prerequisites. Review blockers before continuing.");
          return;
        }
        s.message = "";
        const allowed = () => live() && ops.capacity();
        s.started.add(next.id);
        await ops.launch(next, allowed, s);
        s.remaining.delete(next.id);
        ops.changed();
      }
    } catch (e) {
      await pause(e instanceof Error ? e.message : "Could not start the next ticket.", running, "Could not start the next ticket.");
    } finally {
      s.draining = false;
      if (s.again && (live() || s.followUp)) { s.again = false; void advance(id, s); }
    }
  }

  async function control(input: { id: number; action: "next" | "start" | "pause" | "stop"; revision: number; limit: number; tickets: Scope[] }) {
    const { id, action, revision, tickets, limit } = input;
    const current = sessions.get(id);
    if (action === "pause" || action === "stop") {
      starting.delete(id);
      if (!current) return null;
      cancelDispatch(current);
      current.paused = true;
      current.message = "Paused. Active tickets can finish.";
      if (action === "stop") sessions.delete(id);
      ops.changed();
      if (action === "stop") await Promise.all([...current.started].map(ticket => ops.stop(ticket, current)));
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
    if (sessions.get(id) !== current || current && !current.paused || plan.revision !== revision ||
        !tickets.length || plan.tickets.some(t => t.running) ||
        tickets.some(t => !plan.tickets.some(item => item.id === t.id && item.revision === t.revision && eligible(item))))
      throw Error("Check the selected tickets and wait for active work before starting.");
    if (action === "next" && (tickets.length !== 1 || !plan.tickets.some(t => t.id === tickets[0]?.id && runnable(plan, t))))
      throw Error("Choose one unblocked ticket.");
    const s: Session = { followUp: false, ask: action === "next", revision, limit, remaining: new Map(tickets.map(t => [t.id, t.revision])), started: new Set<number>(),
      paused: false, message: "", draining: false, again: false };
    sessions.set(id, s);
    const run = crypto.randomUUID();
    s.message = "Checking the plan in the spec thread";
    s.pending = { run, timer: setTimeout(() => {
      if (sessions.get(id) !== s || s.pending?.run !== run) return;
      cancelDispatch(s);
      s.paused = true;
      s.message = "Spec skill timed out. Check the spec thread before restarting.";
      ops.changed();
      void ops.notify(id, [], "needs you", s.message);
    }, 10 * 60_000) };
    ops.changed();
    try {
      await ops.coordinate(plan, [...s.remaining.keys()], limit, run);
    } catch (error) {
      if (s.pending?.run === run) {
        cancelDispatch(s);
        s.paused = true;
        s.message = "Could not start the spec skill.";
        ops.changed();
        throw error;
      }
    }
    return null;
  }
  function checkSlot(id: number, active: number[]) {
    const s = sessions.get(id);
    if (s?.pending) throw Error("Wait for the spec skill or pause before starting manual work.");
    if (starting.has(id) || (s && active.length >= s.limit && (!s.paused || active.some(n => s.started.has(n)))))
      throw Error("Spec concurrency limit reached. Wait for a ticket to finish.");
  }
  return { control, dispatch, state, checkSlot,
    refresh() { for (const [id, s] of sessions) if (!s.paused || s.followUp) void advance(id, s); },
    dispose() { for (const s of sessions.values()) cancelDispatch(s); starting.clear(); sessions.clear(); } };
}
