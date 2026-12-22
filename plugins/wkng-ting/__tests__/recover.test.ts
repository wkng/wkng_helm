import { test } from "node:test";
import assert from "node:assert/strict";
import { recoverRuns } from "../recover.ts";
import { applyEvent, queuedRecord, type RunEvent, type RunRecord } from "../run-record.ts";

const now = "2026-12-22T00:00:00Z";
const run = (ticket: string, spec: string | null, ...events: RunEvent[]) =>
  events.reduce((r, e) => applyEvent(r, e, now), queuedRecord("proj_a", { ticket, spec }, null, now));
const started: RunEvent[] = [{ type: "started" }, { type: "implementer", threadId: "impl" }];
const reviewing: RunEvent[] = [...started, { type: "review-started", round: 1, threadId: "rev", files: 1 }];

function recover(records: RunRecord[], opts: { busy?: string[]; fail?: "stop" | "release" } = {}) {
  const calls: string[] = [];
  const done = recoverRuns({
    records: async () => records,
    isBusy: (r) => !!opts.busy?.includes(r.ticket),
    stopWorker: async (id) => { calls.push("stop " + id); if (opts.fail === "stop") throw Error("offline"); },
    releaseIssue: async (r) => { calls.push("release #" + r.ticket); if (opts.fail === "release") throw Error("offline"); },
    save: async (r) => void calls.push(`save ${r.ticket} ${r.phase} ${r.outcome?.kind}`),
    log: () => {},
  });
  return done.then((settled) => ({ settled, calls }));
}

test("an interrupted run has its working thread stopped and its issue released before it reads stopped", async () => {
  assert.deepEqual(await recover([run("1", null, ...started)]), { settled: true, calls: ["stop impl", "release #1", "save 1 done stopped"] });
  assert.deepEqual((await recover([run("2", null, ...reviewing)])).calls, ["stop rev", "release #2", "save 2 done stopped"]);
  assert.deepEqual((await recover([run("3", null, ...reviewing, { type: "fixing" })])).calls[0], "stop impl");
  assert.deepEqual((await recover([run("T-4", "S-1", ...reviewing, { type: "pushing" })])).calls, ["save T-4 done stopped"], "no worker, no GitHub issue");
  assert.deepEqual((await recover([run("5", null)])).calls, ["save 5 done stopped"], "a queued run had not labelled its issue");
});

test("finished and live runs are left alone", async () => {
  const finished = run("1", null, ...started, { type: "done", outcome: { kind: "fail", reason: "x" } });
  assert.deepEqual(await recover([finished, run("2", null, ...started)], { busy: ["2"] }), { settled: true, calls: [] });
});

test("a run that cannot be cleaned up stays unfinished for the next attempt, and does not hold up the others", async () => {
  for (const fail of ["stop", "release"] as const) {
    const { settled, calls } = await recover([run("1", null, ...started), run("T-2", "S-1", { type: "started" })], { fail });
    assert.equal(settled, false);
    assert.ok(!calls.some((c) => c.startsWith("save 1 ")));
    assert.ok(calls.includes("save T-2 done stopped"));
  }
});
