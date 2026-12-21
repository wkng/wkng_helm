import { setTimeout as sleep } from "node:timers/promises";

type Threads = { get(input: { threadId: string; signal: AbortSignal }): Promise<{ status: string }> };

// Retry only read operations. Replaying a timed-out spawn or send could duplicate work.
export async function readWorker<T>(read: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await read();
    } catch (error) {
      signal.throwIfAborted();
      if (attempt >= 2 || !(error instanceof Error) || !/BB request timed out/i.test(error.message)) throw error;
      await sleep(1000, undefined, { signal });
    }
  }
}

// A long threads.wait can outlive bb's request timeout. Use short reads under one
// deadline so even a transport retry cannot extend the worker's allotted time.
export async function waitIdle(threads: Threads, threadId: string, timeoutMs: number, signal: AbortSignal) {
  const deadline = AbortSignal.timeout(timeoutMs);
  const until = AbortSignal.any([signal, deadline]);
  try {
    for (;;) {
      const { status } = await readWorker(() => threads.get({ threadId, signal: until }), until);
      until.throwIfAborted();
      if (status === "idle") return;
      if (!["pending", "starting", "active", "stopping"].includes(status))
        throw new Error(`thread ${threadId} ended in status ${status}`);
      await sleep(5000, undefined, { signal: until });
    }
  } catch (error) {
    signal.throwIfAborted();
    if (deadline.aborted) throw new Error(`Thread ${threadId} did not finish within ${timeoutMs / 60000} minutes.`);
    throw error;
  }
}
