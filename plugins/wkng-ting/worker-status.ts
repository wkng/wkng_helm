import timers from "node:timers/promises";

type Read = { threadId: string; signal: AbortSignal };
type Threads = {
  get(input: Read): Promise<{ status: string }>;
  queuedMessages: { list(input: Read): Promise<{ state: string; waitingOn: { kind: string } | null }[]> };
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
    const queued = (await readWorker(() => threads.queuedMessages.list({ threadId, signal }), signal))
      .filter((m) => m.waitingOn?.kind !== "superseded"); // bb never sends these
    if (queued.some((m) => m.state === "failed_exhausted")) throw new Error(`bb could not deliver a message to thread ${threadId}.`);
    const { status } = await readWorker(() => threads.get({ threadId, signal }), signal);
    signal.throwIfAborted();
    if (status === "idle" && !queued.length) return;
    if (!["idle", "pending", "starting", "active", "stopping"].includes(status))
      throw new WorkerEnded(`thread ${threadId} ended in status ${status}`);
    if (left <= 0) throw new Error(`Thread ${threadId} did not finish within ${timeoutMs / 60000} minutes.`);
    await timers.setTimeout(Math.min(POLL_MS, left), undefined, { signal });
  }
}
