import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { specManager, type Plan, type Item } from "../spec-manager.ts";

function fixture(autoDispatch = true) {
  const item = (id: number): Item => ({ id, spec: 7, revision: 1, title: "Work", body: "", status: "ready",
    project: "proj_web", after: null, specialists: [], pr: null, running: false, result: null });
  const a = item(1), b = item(2);
  const plan: Plan = { id: 7, title: "Spec", body: "", revision: 1, docsCommit: null, docsPr: null,
    thread: "thr_spec", branch: "spec", planningProject: "proj_web", strategy: "single", tickets: [a, b] };
  const events: string[] = [];
  const notices: string[] = [];
  let gate = Promise.resolve();
  const dispatches: string[] = [];
  const manager = specManager({
    async coordinate(plan, _, __, run) {
      dispatches.push(run);
      if (autoDispatch) manager.dispatch(plan.id, run);
    },
    read: async () => plan, capacity: () => true, changed() {},
    async launch(t, allowed) {
      await gate;
      if (!allowed()) return;
      events.push("start " + t.id);
      plan.tickets.find(other => other.id === t.id)!.running = true;
    },
    async stop(id) { events.push("stop " + id); },
    async report(_, ids, message) { events.push(ids.join(",") + " " + message); },
    async notify(_, ids, headline, reason) { notices.push(`${ids.join(",")} ${headline}: ${reason}`); },
  });
  const control = (action: "start" | "next" | "pause" | "stop", tickets = [a, b], limit = 1) =>
    manager.control({ action, id: 7, revision: 1, tickets, limit });
  const finish = async () => {
    Object.assign(a, { running: false, status: "review", pr: "https://github.com/o/r/pull/42", syncNote: "Approved" });
    manager.refresh();
    manager.refresh();
    await tick();
  };
  return { manager, dispatches, events, notices, a, b, control, plan, finish, delay(p: Promise<void>) { gate = p; } };
}

test("ask mode accepts a single unblocked ticket and asks once after completion", async () => {
  const f = fixture();
  f.b.after = 1;
  await assert.rejects(f.control("next"), /one unblocked/);
  await assert.rejects(f.control("next", [f.b]), /one unblocked/);
  await f.control("next", [f.a]);
  await tick();
  await f.finish();
  assert.equal(f.events.length, 2);
  assert.match(f.events[1], /Ask before/);
  assert.deepEqual(f.notices, ["1 needs you: Ticket finished. Ask before starting another ticket."]);
  assert.ok(f.manager.state(7)?.paused);
});

test("the user is notified once when a run stops or ends, not while it waits for a merge", async () => {
  const stopped = fixture();
  await stopped.control("start");
  await tick();
  Object.assign(stopped.a, { running: false, result: "Changes requested" });
  stopped.manager.refresh();
  await tick();
  stopped.manager.refresh();
  await tick();
  assert.deepEqual(stopped.notices, ["1 needs you: T-1 needs attention. Check its run and review."]);

  const waiting = fixture();
  waiting.plan.strategy = "stacked";
  waiting.b.after = 1;
  await waiting.control("start");
  await tick();
  await waiting.finish();
  assert.match(waiting.events.at(-1)!, /Merge the PR for T-1/);
  assert.deepEqual(waiting.notices, []);

  const done = fixture();
  await done.control("start", [done.a]);
  await tick();
  await done.finish();
  assert.deepEqual(done.notices, ["1 is done: Run complete. Review the pull requests."]);

  const blocked = fixture(false);
  await blocked.control("start");
  blocked.manager.dispatch(7, blocked.dispatches[0]!, true);
  assert.deepEqual(blocked.notices, [" needs you: Check the spec thread for blockers."]);
});

test("automatic mode respects stack order, scope and concurrent wakeups", async () => {
  const f = fixture();
  f.plan.strategy = "stacked";
  f.b.after = 1;
  await f.control("start", [f.a, f.b], 3);
  await tick();
  f.plan.tickets.push({ ...f.b, id: 3, after: null });
  assert.deepEqual(f.events, ["start 1"]);
  await f.finish();
  f.manager.refresh();
  await tick();
  assert.deepEqual(f.events, ["start 1", "1 Merge the PR for T-1 into the spec PR to continue."]);
  assert.equal(f.manager.state(7)?.paused, false);
  Object.assign(f.a, { status: "done", syncNote: "Merged" });
  f.manager.refresh();
  await tick();
  assert.equal(f.events.at(-1), "start 2");
  assert.equal(f.events.length, 3);
});

test("pause during asynchronous preflight and disposal both prevent new work", async () => {
  for (const action of ["pause", "dispose"]) {
    const f = fixture();
    let release!: () => void;
    f.delay(new Promise<void>(resolve => { release = resolve; }));
    await f.control("start");
    await tick();
    if (action === "pause") await f.control("pause");
    else f.manager.dispose();
    release();
    f.manager.refresh();
    await tick();
    assert.deepEqual(f.events, []);
  }
});

test("stop targets only work authorized by this session", async () => {
  const f = fixture();
  await f.control("start");
  await tick();
  await f.control("stop");
  await f.finish();
  assert.deepEqual(f.events, ["start 1", "stop 1"]);
});

test("changed selection and unresolved findings pause without relaunching", async () => {
  for (const edited of [true, false]) {
    const f = fixture();
    await f.control("start");
    await tick();
    if (edited) { f.b.revision++; await f.finish(); }
    else { f.a.running = false; f.a.result = "Changes requested"; f.manager.refresh(); await tick(); }
    assert.ok(f.manager.state(7)?.paused);
    assert.equal(f.events.length, 2);
    assert.match(f.events[1], /selection changed|needs attention/);
  }
});

test("pause, stop and reload cancel Start even during the first plan read", async () => {
  for (const action of ["pause", "stop", "dispose"] as const) {
    const f = fixture();
    const starting = f.control("start");
    assert.throws(() => f.manager.checkSlot(7, []), /limit/);
    if (action === "dispose") f.manager.dispose();
    else await f.control(action);
    await starting;
    f.manager.refresh();
    await tick();
    assert.deepEqual(f.events, []);
    assert.equal(f.manager.state(7), null);
  }
});

test("manual queue admission shares the limit until managed workers drain", async () => {
  const f = fixture();
  await f.control("start");
  await tick();
  assert.throws(() => f.manager.checkSlot(7, [1]), /limit/);
  f.manager.checkSlot(8, [1]);
  await f.control("pause");
  assert.throws(() => f.manager.checkSlot(7, [1]), /limit/);
  await f.finish();
  f.manager.checkSlot(7, []);
});

test("shared PR work waits for a verified head, then resumes once", async () => {
  const f = fixture();
  f.b.after = 1;
  await f.control("start");
  await tick();
  await f.finish();
  assert.match(f.manager.state(7)!.message, /Waiting/);
  f.manager.refresh();
  await tick();
  f.a.syncedHead = "verified";
  f.manager.refresh();
  f.manager.refresh();
  await tick();
  assert.deepEqual(f.events, ["start 1", "1 Waiting for T-1 approval or merge.", "start 2"]);
});

test("cross-project dependencies resume on merge unless explicitly paused", async () => {
  for (const paused of [true, false]) {
    const f = fixture();
    f.b.after = 1;
    f.b.project = "proj_api";
    await f.control("start");
    await tick();
    await f.finish();
    const waited = ["start 1", "1 Waiting for T-1 approval or merge."];
    assert.deepEqual(f.events, waited);
    if (paused) await f.control("pause");
    Object.assign(f.a, { status: "done", syncNote: "Merged" });
    f.manager.refresh();
    await tick();
    assert.deepEqual(f.events, paused ? waited : [...waited, "start 2"]);
  }
});

test("parallel blocker reports once immediately and once after remaining workers finish", async () => {
  const f = fixture();
  await f.control("start", [f.a, f.b], 2);
  await tick();
  f.a.running = false;
  f.a.result = "Changes requested";
  f.manager.refresh();
  f.manager.refresh();
  await tick();
  assert.equal(f.events.length, 3);
  assert.match(f.events[2], /needs attention/);
  f.b.running = false;
  f.b.status = "review";
  f.manager.refresh();
  f.manager.refresh();
  await tick();
  f.manager.refresh();
  await tick();
  assert.equal(f.events.length, 4);
  assert.match(f.events[3], /Remaining workers finished/);
  assert.ok(f.manager.state(7)?.paused);
});

test("the spec skill releases only the approved selection once, without an early launch", async () => {
  const f = fixture(false);
  await f.control("next", [f.a]);
  f.manager.refresh();
  await tick();
  assert.deepEqual(f.events, []);
  assert.throws(() => f.manager.checkSlot(7, []), /spec skill/);
  const run = f.dispatches[0];
  assert.throws(() => f.manager.dispatch(8, run), /expired/);
  assert.throws(() => f.manager.dispatch(7, "unknown"), /expired/);
  f.manager.dispatch(7, run);
  assert.throws(() => f.manager.dispatch(7, run), /already used/);
  await tick();
  assert.deepEqual(f.events, ["start 1"]);
});

test("cancelled, blocked and changed spec handoffs never start workers", async () => {
  for (const action of ["pause", "stop", "dispose", "blocked", "changed"] as const) {
    const f = fixture(false);
    await f.control("start");
    const run = f.dispatches[0];
    if (action === "dispose") f.manager.dispose();
    else if (action === "blocked") f.manager.dispatch(7, run, true);
    else if (action === "changed") { f.a.revision++; f.manager.dispatch(7, run); }
    else await f.control(action);
    assert.throws(() => f.manager.dispatch(7, run), /expired/);
    f.manager.refresh();
    await tick();
    assert.ok(!f.events.some(s => s.startsWith("start")));
  }
});
