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

// A long threads.wait can outlive bb's request timeout. Use short reads under one
// deadline so even a transport retry cannot extend the worker's allotted time.
// bb holds a message it cannot deliver yet while the thread still reads idle. Read the queue
// before the status, so a message delivered in between shows up as an active thread.
export async function waitIdle(threads: Threads, threadId: string, timeoutMs: number, signal: AbortSignal) {
  const deadline = AbortSignal.timeout(timeoutMs);
  const until = AbortSignal.any([signal, deadline]);
  try {
    for (;;) {
      const queued = (await readWorker(() => threads.queuedMessages.list({ threadId, signal: until }), until))
        .filter((m) => m.waitingOn?.kind !== "superseded"); // bb never sends these
      if (queued.some((m) => m.state === "failed_exhausted")) throw new Error(`bb could not deliver a message to thread ${threadId}.`);
      const { status } = await readWorker(() => threads.get({ threadId, signal: until }), until);
      until.throwIfAborted();
      if (status === "idle" && !queued.length) return;
      if (!["idle", "pending", "starting", "active", "stopping"].includes(status))
        throw new Error(`thread ${threadId} ended in status ${status}`);
      await timers.setTimeout(5000, undefined, { signal: until });
    }
  } catch (error) {
    signal.throwIfAborted();
    if (deadline.aborted) throw new Error(`Thread ${threadId} did not finish within ${timeoutMs / 60000} minutes.`);
    throw error;
  }
}
