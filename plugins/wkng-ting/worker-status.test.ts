import { test } from "node:test";
import assert from "node:assert/strict";
import { waitIdle } from "./worker-status.ts";

test("a 75-second bb transport timeout while the reviewer is active does not end the review", async () => {
  let reads = 0;
  const timeout = () => { throw Error("BB request timed out after 75 seconds."); };
  const threads = {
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
  const active = { get: async () => ({ status: "active" }) };
  await assert.rejects(waitIdle(active, "rev", 10, signal), /did not finish/);
  await assert.rejects(waitIdle(active, "rev", 30000, AbortSignal.abort()), /abort/i);
  await assert.rejects(waitIdle({ get: async () => ({ status: "error" }) }, "rev", 30000, signal), /status error/);
});
