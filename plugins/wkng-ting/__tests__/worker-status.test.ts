import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { waitIdle, waitReport, waitStarted, WorkerEnded } from "../worker-status.ts";

const queuedMessages = { list: async () => [] };

/** Runs `wait` on a fake clock and returns how many milliseconds it slept. */
async function slept(t: TestContext, wait: () => Promise<unknown>): Promise<number> {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let done = false;
  let ms = 0;
  const finished = wait().finally(() => { done = true; });
  for (;;) {
    await new Promise((resolve) => setImmediate(resolve));
    if (done) break;
    t.mock.timers.tick(1000);
    ms += 1000;
  }
  await finished;
  return ms;
}

test("a queued message keeps an idle thread waiting until it has been delivered", async (t) => {
  const queues = [[{ state: "waiting", waitingOn: { kind: "plugin" } }], []];
  let reads = 0;
  const ms = await slept(t, () => waitIdle({
    queuedMessages: { list: async () => queues[reads++]! },
    get: async () => ({ status: "idle" }),
  }, "impl", 30000, new AbortController().signal));
  assert.equal(ms, 5000);
  assert.equal(reads, 2);
});

test("an undeliverable message fails the wait; a superseded one is ignored", async () => {
  const signal = new AbortController().signal;
  const idle = (state: string, kind: string) =>
    ({ get: async () => ({ status: "idle" }), queuedMessages: { list: async () => [{ state, waitingOn: { kind } }] } });
  await assert.rejects(waitIdle(idle("failed_exhausted", "host-offline"), "impl", 30000, signal), /could not deliver/);
  await waitIdle(idle("waiting", "superseded"), "impl", 30000, signal);
});

test("a 75-second bb transport timeout while the reviewer is active does not end the review", async (t) => {
  let reads = 0;
  const timeout = () => { throw Error("BB request timed out after 75 seconds."); };
  const threads = {
    queuedMessages,
    get: async () => {
      if (++reads === 1) timeout();
      return { status: reads === 2 ? "active" : "idle" };
    },
  };
  assert.equal(await slept(t, () => waitIdle(threads, "review", 30000, new AbortController().signal)), 6000);
  assert.equal(reads, 3);
});

test("time the clock loses to a sleeping Mac does not count against the worker", async t => {
  t.mock.timers.enable({ apis: ["Date"] });
  let reads = 0;
  const threads = { queuedMessages, get: async () => {
    if (++reads > 1) return { status: "idle" };
    t.mock.timers.setTime(3_600_000); // far past the allotted 20 ms
    return { status: "active" };
  } };
  await waitIdle(threads, "rev", 20, new AbortController().signal);
  assert.equal(reads, 2);
});

test("terminal errors, cancellation and the worker deadline never count as idle", async () => {
  const signal = new AbortController().signal;
  const active = { queuedMessages, get: async () => ({ status: "active" }) };
  await assert.rejects(waitIdle(active, "rev", 10, signal), /did not finish/);
  await assert.rejects(waitIdle(active, "rev", 30000, AbortSignal.abort()), /abort/i);
  await assert.rejects(waitIdle({ queuedMessages, get: async () => ({ status: "error" }) }, "rev", 30000, signal),
    (error) => error instanceof WorkerEnded && /status error/.test(error.message));
});

test("a new thread has its time to answer after its worktree is set up, however long that takes", async (t) => {
  let polls = 0;
  const status = async () => ({ status: ++polls <= 20 ? "pending" : polls <= 400 ? "starting" : "active" });
  assert.equal(await slept(t, () => waitStarted({ get: status, answered: async () => polls >= 480 }, 90000)), 480000);
});

test("a new thread that never answers fails when its time is up, and one whose setup fails does so at once", async (t) => {
  let polls = 0;
  const start = (then: string) => waitStarted({ get: async () => ({ status: ++polls <= 200 ? "starting" : then }), answered: async () => false }, 90000);
  await slept(t, () => assert.rejects(start("active"), /did not answer within 90 seconds/));
  assert.equal(polls, 291);
  t.mock.timers.reset();
  polls = 0;
  await slept(t, () => assert.rejects(start("error"), WorkerEnded));
  assert.equal(polls, 201);
});

const MINUTE = 60_000;
type Step = { from: number; status?: string; output?: string; agents?: number; turn?: string };

/** What `waitReport` gives for a reviewer that changes at these times, and after how many milliseconds. */
async function report(t: TestContext, steps: Step[], timeoutMs = 45 * MINUTE) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const now = () => steps.filter(s => s.from <= Date.now()).at(-1)!;
  const threads = {
    queuedMessages,
    get: async () => ({ status: now().status ?? "idle", activeBackgroundAgentCount: now().agents ?? 0 }),
    output: async () => ({ output: now().output ?? null }),
    events: { list: async () => [{ type: "turn/completed", data: { status: now().turn ?? "completed" } }] },
  } as unknown as Parameters<typeof waitReport>[0];
  let result: unknown;
  const wait = waitReport(threads, { threadId: "rev", signal: new AbortController().signal }, timeoutMs).then(r => { result = r; }, e => { result = e; });
  while (result === undefined) {
    await new Promise(resolve => setImmediate(resolve));
    if (result === undefined) t.mock.timers.tick(1000);
  }
  await wait;
  const ms = Date.now();
  t.mock.timers.reset();
  return { result, ms };
}

test("a reviewer that ends turns while its sub-agents run is waited for until the turn with its verdict", async (t) => {
  // The times of an OpenCode reviewer whose sub-agents bb did not count.
  const turns: Step[] = [{ from: 0, status: "active" }, { from: 348_000, output: "Waiting on the Standards and Spec reviews." }, { from: 467_000, status: "active" },
    { from: 473_000, output: "Waiting on the Standards review." }, { from: 536_000, status: "active" }, { from: 573_000, output: "None.\n\nVERDICT: PASS" }];
  const { result, ms } = await report(t, turns);
  assert.equal(result, "None.\n\nVERDICT: PASS");
  assert.ok(ms >= 573_000 && ms <= 580_000);
});

test("a reviewer without a verdict is given up 20 minutes after its last turn, and never while bb counts its agents", async (t) => {
  assert.deepEqual(await report(t, [{ from: 0, output: "Waiting." }]), { result: null, ms: 20 * MINUTE });
  // A turn too short to be seen running also starts the time again.
  assert.deepEqual(await report(t, [{ from: 0, output: "Waiting for two." }, { from: 15 * MINUTE, output: "Waiting for one." }]), { result: null, ms: 35 * MINUTE });
  assert.deepEqual(await report(t, [{ from: 0, output: "Waiting.", agents: 1 }, { from: 30 * MINUTE, output: "VERDICT: FAIL" }]), { result: "VERDICT: FAIL", ms: 30 * MINUTE });
  const late = await report(t, [{ from: 0, output: "Waiting.", agents: 1 }]);
  assert.match(String(late.result), /did not finish within 45 minutes/);
});

test("an interrupted reviewer is given up at once, and a dead one counts as ended", async (t) => {
  assert.deepEqual(await report(t, [{ from: 0, output: "Waiting.", turn: "interrupted" }]), { result: null, ms: 0 });
  const dead = await report(t, [{ from: 0, output: "Waiting." }, { from: MINUTE, status: "error" }]);
  assert.ok(dead.result instanceof WorkerEnded);
});
