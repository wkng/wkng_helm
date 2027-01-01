import timers from "node:timers/promises";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

type Read = Pick<Parameters<BbPluginApi["sdk"]["threads"]["get"]>[0], "threadId"> & { signal: AbortSignal };
type Threads<T = { status: string }> = {
  get(input: Read): Promise<T>;
  queuedMessages: { list(input: Read): Promise<{ state: string; waitingOn: { kind: string } | null }[]> };
};

type ReviewThreads = Threads<{ status: string; activeBackgroundAgentCount: number }> & {
  output(input: Read): Promise<{ output: string | null }>;
  events: Pick<BbPluginApi["sdk"]["threads"]["events"], "list">;
};

// Retry only read operations. Replaying a timed-out spawn or send could duplicate work.
export async function readWorker<T>(read: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await read();
    } catch (error) {
      signal.throwIfAborted();
      if (attempt >= 2 || !(error instanceof Error) || !/BB request timed out/i.test(error.message)) throw error;
      await timers.setTimeout(1000, undefined, { signal });
    }
  }
}

/** The worker's turn died, so nothing is running any more. */
export class WorkerEnded extends Error {}

const START_POLL_MS = 1000;

/** What only a provider that answers causes. A provider that can't sign in or has no network also starts a turn, and stays active for minutes while it retries. */
export const ANSWER_EVENTS = ["item/started", "item/agentMessage/delta"] as const;

/** Until the first turn of a new thread gets an answer from its provider. The time counts from when the turn can run: bb itself limits the setup of a worktree, which can take many minutes. */
export async function waitStarted(thread: { get(): Promise<{ status: string }>; answered(): Promise<boolean> }, timeoutMs: number) {
  for (let left = timeoutMs; ;) {
    if (await thread.answered()) return;
    const { status } = await thread.get();
    if (status === "error" || status === "stopping") throw new WorkerEnded("It failed before its provider answered.");
    const settingUp = status === "pending" || status === "starting";
    if (!settingUp && left <= 0) throw new Error(`Its provider did not answer within ${timeoutMs / 1000} seconds.`);
    await timers.setTimeout(START_POLL_MS);
    if (!settingUp) left -= START_POLL_MS;
  }
}

const POLL_MS = 5000;

// A long threads.wait can outlive bb's request timeout, so use short reads. The allotted time counts
// the pauses between reads, not the clock: a Mac that sleeps for hours must not use up its worker's time.
// bb holds a message it cannot deliver yet while the thread still reads idle. Read the queue
// before the status, so a message delivered in between shows up as an active thread.
export async function waitIdle(threads: Threads, threadId: string, timeoutMs: number, signal: AbortSignal) {
  for (let left = timeoutMs; ; left -= POLL_MS) {
    if (await idleThread(threads, { threadId, signal })) return;
    if (left <= 0) throw outOfTime({ threadId, signal }, timeoutMs);
    await timers.setTimeout(Math.min(POLL_MS, left), undefined, { signal });
  }
}

const outOfTime = ({ threadId }: Read, timeoutMs: number) => new Error(`Thread ${threadId} did not finish within ${timeoutMs / 60000} minutes.`);

/** The thread when it is idle with nothing queued, or null while it works. Throws when it can't go on. */
async function idleThread<T extends { status: string }>(threads: Threads<T>, worker: Read): Promise<T | null> {
  const { threadId, signal } = worker;
  const queued = (await readWorker(() => threads.queuedMessages.list(worker), signal))
    .filter((m) => m.waitingOn?.kind !== "superseded"); // bb never sends these
  if (queued.some((m) => m.state === "failed_exhausted")) throw new Error(`bb could not deliver a message to thread ${threadId}.`);
  const thread = await readWorker(() => threads.get(worker), signal);
  signal.throwIfAborted();
  if (thread.status === "idle") return queued.length ? null : thread;
  if (!["pending", "starting", "active", "stopping"].includes(thread.status))
    throw new WorkerEnded(`thread ${threadId} ended in status ${thread.status}`);
  return null;
}

// shortcut: bb does not report the sub-agents that OpenCode runs in the background, so a reviewer that waits for them
// looks the same as one that forgot its verdict. Drop this limit once bb counts them in activeBackgroundAgentCount.
const QUIET_MS = 20 * 60_000;

/** Whether the last line ends a review: a verdict, or a skill the reviewer could not load. Valid or not, no other one follows. */
const concluded = (output: string) =>
  /^(?:VERDICT|SKILL UNAVAILABLE|SPECIALIST UNAVAILABLE):/i.test(output.trimEnd().split("\n").at(-1)!.replace(/[*`]/g, "").trim());

/**
 * What a reviewer wrote in the turn that ended its review, or null when it stopped without ending it. A reviewer can end
 * a turn while its sub-agents still run. Their results then start its next turn, so an idle thread alone says nothing.
 * After null, sub-agents can still be running.
 */
export async function waitReport(threads: ReviewThreads, worker: Read, timeoutMs: number): Promise<string | null> {
  const { signal } = worker;
  let quiet = 0;
  let last: string | null = null;
  for (let left = timeoutMs; ; left -= POLL_MS) {
    const idle = await idleThread(threads, worker);
    if (idle) {
      const { output } = await readWorker(() => threads.output(worker), signal);
      if (output && concluded(output)) return output;
      const [turn] = await readWorker(() => threads.events.list({ ...worker, order: "desc", limit: "1", types: ["turn/completed"] }), signal);
      signal.throwIfAborted();
      if (turn?.type === "turn/completed" && turn.data.status === "interrupted") return null;
      // A turn can start and end between two reads.
      if (idle.activeBackgroundAgentCount || output !== last) quiet = 0;
      last = output;
      if (!idle.activeBackgroundAgentCount && (quiet >= QUIET_MS || left <= 0)) return null;
    } else quiet = 0;
    if (left <= 0) throw outOfTime(worker, timeoutMs);
    await timers.setTimeout(Math.min(POLL_MS, left), undefined, { signal });
    quiet += POLL_MS;
  }
}
