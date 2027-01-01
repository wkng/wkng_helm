import { applyEvent, runLabel, type RunRecord } from "./run-record.ts";

type Operations = {
  records(): Promise<RunRecord[]>;
  isBusy(r: RunRecord): boolean;
  /** Stop the thread and any sub-agents it still has. A deleted thread counts as stopped. */
  stopWorker(threadId: string): Promise<void>;
  /** Take Ting's in-progress label off the run's GitHub issue. */
  releaseIssue(r: RunRecord): Promise<void>;
  save(r: RunRecord): Promise<void>;
  log(line: string): void;
};

/** The thread a run was waiting for. A review may borrow an implementer someone has since gone back to, so that one is left alone. */
export function workingThread(r: RunRecord): string | null {
  if (["implementing", "fixing", "reconciling"].includes(r.phase)) return r.implementer?.threadId ?? null;
  if (r.phase === "reviewing") return r.rounds.at(-1)?.threadId ?? null;
  return null;
}

/**
 * Runs live in memory, so a saved run that is unfinished here was cut off when bb quit. Settle it as
 * stopped, like a normal reload does, so its ticket can run again. Returns whether every one was
 * settled; the others stay unfinished for the next attempt.
 */
export async function recoverRuns(ops: Operations): Promise<boolean> {
  let settled = true;
  for (const r of await ops.records()) {
    if (r.phase === "done" || ops.isBusy(r)) continue;
    try {
      const worker = workingThread(r);
      if (worker) await ops.stopWorker(worker);
      if (r.spec === null && r.phase !== "queued" && !ops.isBusy(r)) await ops.releaseIssue(r);
      if (ops.isBusy(r)) continue; // started again meanwhile
      await ops.save(applyEvent(r, { type: "done", outcome: { kind: "stopped" } }, new Date().toISOString()));
      ops.log(`${runLabel(r)} was interrupted when bb quit. It can run again.`);
    } catch (error) {
      settled = false;
      ops.log(`${runLabel(r)} was interrupted when bb quit and could not be cleaned up yet: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return settled;
}
