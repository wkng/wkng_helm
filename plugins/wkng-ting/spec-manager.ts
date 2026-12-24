import { dependencyReady, type StoredSpec, type StoredTicket } from "./backlog.ts";

export type Item = StoredTicket & { running: boolean; result: string | null };
export type Plan = StoredSpec & { tickets: Item[] };
type Scope = { id: number; revision: number };
type Session = {
  revision: number; limit: number; remaining: Map<number, number>; started: Set<number>;
  ask: boolean; paused: boolean; message: string; draining: boolean; again: boolean;
};

export function runnable(plan: Plan, t: Item) {
  const prior = plan.tickets.find(other => other.id === t.after);
  return eligible(t) && (!t.after || !!prior && dependencyReady(plan, t, prior));
}

export function eligible(t: Item) {
  return t.status === "ready" && !!t.project && !t.pr && !t.running && !t.result;
}

// Approval lives only for this plugin session. A reload must never launch fresh work.
export function specManager(ops: {
  read(id: number): Promise<Plan>;
  capacity(): boolean;
  launch(ticket: Scope, allowed: () => boolean, session: object): Promise<void>;
  stop(id: number, session: object): Promise<void>;
  report(id: number, ids: number[], reason: string): Promise<void>;
  changed(): void;
}) {
  const sessions = new Map<number, Session>();
  function state(id: number) {
    const s = sessions.get(id);
    return s ? { paused: s.paused, limit: s.limit, message: s.message, remaining: s.remaining.size } : null;
  }

  async function advance(id: number, s: Session) {
    if (s.draining) { s.again = true; return; }
    s.draining = true;
    const live = () => sessions.get(id) === s && !s.paused;
    async function pause(reason: string) {
      if (!live()) return;
      s.paused = true;
      s.message = reason;
      ops.changed();
      try { await ops.report(id, [...s.started], reason); }
      catch { s.message += " Could not reach the spec thread."; ops.changed(); }
    }
    try {
      while (live()) {
        const plan = await ops.read(id);
        if (!live()) return;
        if (plan.revision !== s.revision) return await pause("Spec changed. Review the plan before restarting.");
        const active = plan.tickets.filter(t => t.running);
        const attention = plan.tickets.find(t => s.started.has(t.id) && !t.running && t.status !== "done" &&
          (t.status !== "review" || t.syncNote === "Changes requested" || t.syncNote === "Closed without merge"));
        if (attention) return await pause(`T-${attention.id} needs attention. Check its run and review.`);
        if (!s.remaining.size) {
          if (!active.length) await pause(s.ask ? "Ticket finished. Ask before starting another ticket." : "Run complete. Review the pull requests.");
          return;
        }
        if (active.length >= s.limit || !ops.capacity()) return;
        const candidates = plan.tickets.filter(t => s.remaining.has(t.id));
        if (candidates.length !== s.remaining.size || candidates.some(t => !eligible(t) || s.remaining.get(t.id) !== t.revision))
          return await pause("Ticket selection changed. Review before restarting.");
        const next = candidates.find(t => {
          if (plan.strategy === "stacked" && active.some(other => other.project === t.project)) return false;
          return runnable(plan, t);
        });
        if (!next) {
          if (!active.length) await pause("Waiting on prerequisites. Review blockers before continuing.");
          return;
        }
        const allowed = () => live() && ops.capacity();
        s.started.add(next.id);
        await ops.launch(next, allowed, s);
        s.remaining.delete(next.id);
        ops.changed();
      }
    } catch (e) {
      await pause(e instanceof Error ? e.message : "Could not start the next ticket.");
    } finally {
      s.draining = false;
      if (s.again && live()) { s.again = false; void advance(id, s); }
    }
  }

  async function control(input: { id: number; action: "next" | "start" | "pause" | "stop"; revision: number; limit: number; tickets: Scope[] }) {
    const { id, action, revision, tickets, limit } = input;
    const current = sessions.get(id);
    if (action === "pause" || action === "stop") {
      if (!current) return null;
      current.paused = true;
      current.message = "Paused. Active tickets can finish.";
      if (action === "stop") sessions.delete(id);
      ops.changed();
      if (action === "stop") await Promise.all([...current.started].map(ticket => ops.stop(ticket, current)));
      return null;
    }
    const plan = await ops.read(id);
    if (sessions.get(id) !== current || current && !current.paused || plan.revision !== revision ||
        !tickets.length || plan.tickets.some(t => t.running) ||
        tickets.some(t => !plan.tickets.some(item => item.id === t.id && item.revision === t.revision && eligible(item))))
      throw Error("Check the selected tickets and wait for active work before starting.");
    if (action === "next" && (tickets.length !== 1 || !plan.tickets.some(t => t.id === tickets[0]?.id && runnable(plan, t))))
      throw Error("Choose one unblocked ticket.");
    const s = { ask: action === "next", revision, limit, remaining: new Map(tickets.map(t => [t.id, t.revision])), started: new Set<number>(),
      paused: false, message: "", draining: false, again: false };
    sessions.set(id, s);
    ops.changed();
    void advance(id, s);
    return null;
  }
  return { control, state, refresh() { for (const [id, s] of sessions) if (!s.paused) void advance(id, s); },
    dispose() { sessions.clear(); } };
}
