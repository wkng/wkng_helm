import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { runRecord, savedRun, type RunRecord, type RunTicket } from "./run-record.ts";
import { jobKey } from "./run-queue.ts";
import { runsTag } from "./rpc.ts";

export function createRunStore(bb: BbPluginApi) {
  const records = new Map<string, RunRecord>();
  const recordKey = (project: string, t: RunTicket) => `run:${jobKey(project, t)}`;

  /** Every run recorded for the project's tickets, the active ones as they are now. */
  const projectRuns = (project: string) => runsUnder(`run:${project}:`);
  const allRuns = () => runsUnder("run:");
  async function runsUnder(prefix: string): Promise<RunRecord[]> {
    const keys = await bb.storage.kv.list(prefix);
    return Promise.all(
      keys.map(async (key) => {
        const saved = runRecord.parse(await bb.storage.kv.get<unknown>(key));
        return records.get(jobKey(saved.project, saved)) ?? saved;
      }),
    );
  }

  async function readRecord(project: string, t: RunTicket): Promise<RunRecord | null> {
    const cached = records.get(jobKey(project, t));
    if (cached) return cached;
    const raw = await bb.storage.kv.get<unknown>(recordKey(project, t));
    return raw === undefined || raw === null ? null : runRecord.parse(raw);
  }

  async function writeRecord(r: RunRecord) {
    // Only admitted jobs may replace an earlier run. Once active, fold later
    // events into the latest state even if an intermediate write failed.
    const key = jobKey(r.project, r);
    if (r.phase !== "queued") records.set(key, r);
    await bb.storage.kv.set(`run:${key}`, savedRun(r));
    if (r.phase === "queued") records.set(key, r);
  }

  async function saveRecord(r: RunRecord) {
    await writeRecord(r);
    bb.rpc.experimental_invalidate(runsTag({ project: r.project }));
  }

  // The Run tab's live updates invalidate a project's runs at most once a second.
  const invalidateTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const lastInvalidated = new Map<string, number>();
  function invalidateRunsSoon(project: string) {
    if (invalidateTimers.has(project)) return;
    const wait = Math.max(0, (lastInvalidated.get(project) ?? 0) + 1000 - Date.now());
    invalidateTimers.set(
      project,
      setTimeout(() => {
        invalidateTimers.delete(project);
        lastInvalidated.set(project, Date.now());
        bb.rpc.experimental_invalidate(runsTag({ project }));
      }, wait),
    );
  }

  bb.onDispose(() => {
    for (const timer of invalidateTimers.values()) clearTimeout(timer);
  });

  const implementer = (key: string) => records.get(key)?.implementer?.threadId;
  return { projectRuns, allRuns, readRecord, writeRecord, saveRecord, invalidateRunsSoon, implementer };
}
