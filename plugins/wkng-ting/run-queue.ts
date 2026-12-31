import { canStartRun } from "./spec-rules.ts";
import type { Effort } from "./effort.ts";
import { applyEvent, queuedRecord, runKey, runLabel, type RunRecord, type RunTicket } from "./run-record.ts";
import { MAX_ISSUES_CAP, SPEC_STOPPED, type CarryOn, type SpecPr, type TingTicket } from "./ting.ts";

export type Target = { pullRequests: "spec" | "ticket"; project: string; repository: string; githubToken: string; tracker: { kind: "ting"; item: TingTicket; id: number; specThread: string | null; /** The ticket's own, or null to follow the setting. */ effort: Effort | null } | { kind: "github" } | { kind: "markdown"; directory: string; baseBranch: string } };
export type Job = Target & RunTicket & { manager?: object; notes: string | null; specPr: SpecPr | null; reviewOnly?: RunRecord; /** The run whose saved publication this one finishes. */ resume?: RunRecord; /** The unfinished run to continue in its own thread and worktree. `after`: see `CarryOn`. */ carryOn?: RunRecord & Pick<CarryOn, "after">; resolveTarget?: () => SpecPr; /** The merged branch, for a re-review that has no spec PR target. */ trunk?: string; /** The user starts it however few tokens are left. */ anyway?: boolean;
  /** Whether it has to stay in line although a slot is free, given what runs now. Only a job that starts new work has it, and pausing the spec takes that out of the line. */ waits?(running: Job[]): boolean };
export const jobKey = (project: string, t: RunTicket) => `${project}:${runKey(t)}`;

type Operations = {
  save(record: RunRecord): Promise<void>;
  execute(job: Job, signal: AbortSignal): Promise<void>;
  /** Ends the work in a builder's thread, if there is any. */
  stopWorker?(threadId: string): Promise<void>;
  notifyStopped?(threadId: string, ticket: string): Promise<void>;
  completed?(job: Job): void;
  /** Ask again what is left for the accounts that build these projects. New work in line may have to wait for that. */
  readTokens?(projects: string[]): Promise<unknown>;
  slotsChanged(): void;
  onError(error: unknown): void;
};

export function createRunQueue(ops: Operations) {
  let disposed = false;
  const active = new Map<string, { job: Job; queuedAt: number; controller: AbortController; done: Promise<void> }>();
  type Entry = { job: Job; queuedAt: number; ready: boolean; saved: Promise<RunRecord>; stopping?: Promise<void> };
  const pending = new Map<string, Entry>();

  function isBusy(project: string, t: RunTicket) {
    const key = jobKey(project, t);
    return pending.has(key) || active.has(key);
  }

  async function enqueue(job: Job, releaseGate?: () => Promise<void>) {
    if (disposed) throw new Error("Run queue disposed");
    const key = jobKey(job.project, job);
    if (isBusy(job.project, job)) throw new Error(`${runLabel(job)} is already queued or running`);
    if (job.spec !== null && !job.reviewOnly && !(job.tracker.kind === "ting" && job.resolveTarget)) {
      if (job.specPr?.stack && [...pending.values(), ...active.values()].some(({ job: other }) =>
        other.spec === job.spec && other.repository.toLowerCase() === job.repository.toLowerCase()))
        throw new Error("Wait for the previous stack ticket to finish.");
      const reserved = [...pending.values(), ...active.values()].flatMap(({ job: other }) =>
        other.spec === null ? [] : [{ project: other.project, spec: other.spec }]);
      if (!canStartRun({ project: job.project, spec: job.spec }, reserved)) {
        throw new Error(`Spec ${job.spec} already has a ticket queued or running`);
      }
    }
    const queuedAt = Date.now();
    const record = queuedRecord(job.project, job, job.notes, new Date(queuedAt).toISOString());
    if (job.anyway) record.anyway = true;
    const previous = job.reviewOnly ?? job.resume ?? job.carryOn;
    if (previous) {
      const { rounds, baseCommit, implementer, branch, effort } = previous;
      Object.assign(record, { rounds, baseCommit, implementer, branch, effort });
    }
    // A GitHub retry must keep needs-human until its notes have been saved.
    const saved = ops.save(record).then(async () => {
      if (releaseGate && !disposed && !entry.stopping) {
        try {
          await releaseGate();
        } catch (error) {
          const outcome = { kind: "fail" as const, reason: String(error) };
          await ops.save(applyEvent(record, { type: "done", outcome }, new Date().toISOString()));
          throw error;
        }
      }
      return record;
    });
    const entry: Entry = { job, queuedAt, ready: false, saved };
    pending.set(key, entry);
    try {
      await entry.saved;
      entry.ready = true;
    } catch (error) {
      pending.delete(key);
      throw error;
    } finally {
      pump();
    }
  }

  const running = () => [...active.values()].map(a => a.job);
  /** A new job would start at once: a slot is free, and nobody in line can take it. */
  const hasRoom = () => active.size < MAX_ISSUES_CAP && [...pending.values()].every(({ job }) => job.waits?.(running()));
  /** Whether this ticket's new work has yet to get a slot. */
  const inLine = (project: string, t: RunTicket) => !!pending.get(jobKey(project, t))?.job.waits;

  async function readTokens() {
    const projects = new Set([...pending.values()].flatMap(({ job }) => job.waits ? [job.project] : []));
    if (projects.size) await ops.readTokens?.([...projects]);
  }
  /** Start what no longer has to wait. Call when something that `waits` looks at can have changed. */
  async function startWaiting() {
    await readTokens();
    pump();
  }

  function pump() {
    // Keep insertion order even if concurrent saves finish out of order.
    for (const [key, { job, queuedAt, ready, stopping }] of pending) {
      if (stopping) continue;
      if (!ready || active.size >= MAX_ISSUES_CAP) break;
      if (job.waits?.(running())) continue;
      if (job.specPr && [...active.values()].some(({ job: other }) =>
        !(job.resolveTarget && other.resolveTarget && job.spec === other.spec) &&
        other.repository.toLowerCase() === job.repository.toLowerCase() && other.specPr?.branch === job.specPr?.branch)) continue;
      pending.delete(key);
      const controller = new AbortController();
      const done = ops.execute(job, controller.signal).catch(ops.onError).finally(async () => {
        // The slot is free once it is known whether the ones in line may have it.
        if (!disposed) await readTokens().catch(ops.onError);
        active.delete(key);
        if (!disposed) ops.completed?.(job);
        ops.slotsChanged();
        pump();
      });
      active.set(key, { job, queuedAt, controller, done });
      ops.slotsChanged();
    }
  }

  function specRun(threadId: string) {
    return [...pending.values(), ...active.values()].find(({ job }) => job.specPr?.managed?.threadId === threadId);
  }

  async function stopSpec(threadId: string, stoppedAt = Infinity) {
    const run = specRun(threadId);
    if (run && run.queuedAt <= stoppedAt) await stopJob(run.job.project, run.job, SPEC_STOPPED);
  }

  async function stopJob(project: string, ticket: RunTicket, reason?: typeof SPEC_STOPPED) {
    const key = jobKey(project, ticket);
    const entry = pending.get(key);
    if (!entry) return active.get(key)?.controller.abort(reason);
    // Reserve the key until the stopped record is durable, including during an initial save.
    return entry.stopping ??= entry.saved.then(async (r) => {
      // The user's answer already set this builder to work, before its run got a slot.
      const builder = entry.job.carryOn?.implementer;
      if (builder) await ops.stopWorker?.(builder.threadId);
      await ops.save(applyEvent(r, { type: "done", outcome: { kind: "stopped" } }, new Date().toISOString()));
      const managed = entry.job.specPr?.managed;
      if (managed && !reason) await ops.notifyStopped?.(managed.threadId, entry.job.ticket);
    }).finally(() => pending.delete(key));
  }

  async function stopAll() {
    const stops = queued().map((job) => stopJob(job.project, job));
    for (const { controller } of active.values()) controller.abort();
    await Promise.all(stops);
  }

  async function dispose() {
    disposed = true;
    const writes = [...pending.values()].map((entry) => entry.stopping ?? entry.saved);
    pending.clear();
    const running = [...active.values()];
    for (const { controller } of running) controller.abort();
    await Promise.allSettled([...writes, ...running.map((a) => a.done)]);
  }

  const queued = () => [...pending.values()].map((entry) => entry.job);
  return { enqueue, startWaiting, hasRoom, inLine, isBusy, active, queued, specRun, stopSpec, stopJob, stopAll, dispose };
}
