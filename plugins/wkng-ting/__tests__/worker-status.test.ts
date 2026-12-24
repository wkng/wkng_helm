import { test } from "node:test";
import assert from "node:assert/strict";
import { waitIdle } from "../worker-status.ts";

const queuedMessages = { list: async () => [] };

test("a queued message keeps an idle thread waiting until it has been delivered", async () => {
  const queues = [[{ state: "waiting", waitingOn: { kind: "plugin" } }], []];
  let reads = 0;
  await waitIdle({
    queuedMessages: { list: async () => queues[reads++]! },
    get: async () => ({ status: "idle" }),
  }, "impl", 30000, new AbortController().signal);
  assert.equal(reads, 2);
});

test("an undeliverable message fails the wait; a superseded one is ignored", async () => {
  const signal = new AbortController().signal;
  const idle = (state: string, kind: string) =>
    ({ get: async () => ({ status: "idle" }), queuedMessages: { list: async () => [{ state, waitingOn: { kind } }] } });
  await assert.rejects(waitIdle(idle("failed_exhausted", "host-offline"), "impl", 30000, signal), /could not deliver/);
  await waitIdle(idle("waiting", "superseded"), "impl", 30000, signal);
});

test("a 75-second bb transport timeout while the reviewer is active does not end the review", async () => {
  let reads = 0;
  const timeout = () => { throw Error("BB request timed out after 75 seconds."); };
  const threads = {
    queuedMessages,
    get: async () => {
      if (++reads === 1) timeout();
      return { status: reads === 2 ? "active" : "idle" };
    },
  };
  await waitIdle(threads, "review", 30000, new AbortController().signal);
  assert.equal(reads, 3);
});

test("terminal errors, cancellation and the worker deadline never count as idle", async () => {
  const signal = new AbortController().signal;
  const active = { queuedMessages, get: async () => ({ status: "active" }) };
  await assert.rejects(waitIdle(active, "rev", 10, signal), /did not finish/);
  await assert.rejects(waitIdle(active, "rev", 30000, AbortSignal.abort()), /abort/i);
  await assert.rejects(waitIdle({ queuedMessages, get: async () => ({ status: "error" }) }, "rev", 30000, signal), /status error/);
});
