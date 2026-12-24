import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { specManager, type Plan, type Item } from "./spec-manager.ts";

function fixture() {
  const item = (id: number): Item => ({ id, spec: 7, revision: 1, title: "Work", body: "", status: "ready",
    project: "proj_web", after: null, pr: null, running: false, result: null });
  const a = item(1), b = item(2);
  const plan: Plan = { id: 7, title: "Spec", body: "", revision: 1, docsCommit: null, docsPr: null,
    thread: "thr_spec", branch: "spec", planningProject: "proj_web", strategy: "single", tickets: [a, b] };
  const events: string[] = [];
  let gate = Promise.resolve();
  const manager = specManager({
    read: async () => plan, capacity: () => true, changed() {},
    async launch(t, allowed) {
      await gate;
      if (!allowed()) return;
      events.push("start " + t.id);
      plan.tickets.find(other => other.id === t.id)!.running = true;
    },
    async stop(id) { events.push("stop " + id); },
    async report(_, ids, message) { events.push(ids.join(",") + " " + message); },
  });
  const control = (action: "start" | "next" | "pause" | "stop", tickets = [a, b], limit = 1) =>
    manager.control({ action, id: 7, revision: 1, tickets, limit });
  const finish = async () => {
    Object.assign(a, { running: false, status: "review", pr: "https://github.com/o/r/pull/42", syncNote: "Approved" });
    manager.refresh();
    manager.refresh();
    await tick();
  };
  return { manager, events, a, b, control, plan, finish, delay(p: Promise<void>) { gate = p; } };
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
  assert.ok(f.manager.state(7)?.paused);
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
  assert.deepEqual(f.events, ["start 1", "start 2"]);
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
