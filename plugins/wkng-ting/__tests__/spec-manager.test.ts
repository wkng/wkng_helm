import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { specManager, type Plan, type Item, type SavedRun } from "../spec-manager.ts";

function fixture() {
  const item = (id: number): Item => ({ approved: true, id, spec: 7, revision: 1, title: "Work", body: "", status: "ready",
    project: "proj_web", after: null, specialists: [], effort: null, pr: null, repository: null, unmerged: null, tokens: null, running: false, result: null, run: null });
  const a = item(1), b = item(2);
  const plan: Plan = { approved: true, id: 7, title: "Spec", body: "", revision: 1, docsCommit: null, docsPr: null,
    thread: "thr_spec", branch: "spec", planningProject: "proj_web", strategy: "single", tickets: [a, b] };
  const events: string[] = [];
  const notices: string[] = [];
  let gate = Promise.resolve();
  // Everything is approved at revision 1, so any later revision is a change after approval.
  const read = async () => ({ ...plan, approved: plan.approved && plan.revision === 1,
    tickets: plan.tickets.map(t => ({ ...t, approved: t.approved && t.revision === 1 })) });
  const saved = new Map<number, SavedRun>();
  const start = () => specManager({
    read, capacity: () => true, tokens: async () => null, changed() {},
    saved: () => new Map(saved),
    save(id, run) { if (run) saved.set(id, structuredClone(run)); else saved.delete(id); },
    async carryOn(t) {
      events.push("carry on " + t.id);
      plan.tickets.find(other => other.id === t.id)!.running = true;
    },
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
  let manager = start();
  const control = (action: "start" | "next" | "pause" | "stop", tickets = [a, b], limit = 1) =>
    manager.control({ action, id: 7, revision: 1, tickets, limit });
  const finish = async () => {
    Object.assign(a, { running: false, status: plan.strategy === "stacked" ? "review" : "done", pr: "https://github.com/o/r/pull/42", syncNote: "Approved" });
    manager.refresh();
    manager.refresh();
    await tick();
  };
  /** bb or the plugin restarts: running workers are cut off, and only what was saved is left. */
  const restart = async () => {
    manager.dispose();
    const cut = plan.tickets.filter(t => t.running).map(t => t.id);
    for (const t of plan.tickets) if (t.running) Object.assign(t, { running: false, result: "stopped" });
    manager = start();
    manager.refresh();
    await tick();
    const before = events.length;
    return { before, resume: async () => { await manager.resume(cut); await tick(); } };
  };
  return { get manager() { return manager; }, restart, events, notices, a, b, control, plan, finish, delay(p: Promise<void>) { gate = p; } };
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
  stopped.b.after = 1;
  Object.assign(stopped.a, { running: false, result: "Changes requested" });
  stopped.manager.refresh();
  await tick();
  stopped.manager.refresh();
  await tick();
  assert.deepEqual(stopped.notices, ["1 needs you: T-1 needs attention. Check the run and review."]);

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
    else { f.b.after = 1; f.a.running = false; f.a.result = "Changes requested"; f.manager.refresh(); await tick(); }
    assert.ok(f.manager.state(7)?.paused);
    assert.equal(f.events.length, 2);
    assert.match(f.events[1], /changed after you approved it|needs attention/);
  }
});

test("a stuck ticket holds back only what depends on it, and is reported when the rest is done", async () => {
  const f = fixture();
  const c = { ...f.b, id: 3, after: 1 };
  f.plan.tickets.push(c);
  await f.control("start", [f.a, f.b, c]);
  await tick();
  Object.assign(f.a, { running: false, result: "Changes requested" });
  f.manager.refresh();
  await tick();
  assert.deepEqual(f.events, ["start 1", "start 2"]);
  assert.deepEqual(f.notices, []);
  Object.assign(f.b, { running: false, status: "done", pr: "https://github.com/o/r/pull/42", syncNote: "Approved" });
  f.manager.refresh();
  await tick();
  assert.deepEqual(f.notices, ["1,2 needs you: T-1 needs attention. Check the run and review."]);
});

test("two questions do not stop the run, which goes on once they are answered", async () => {
  const f = fixture();
  const c = { ...f.b, id: 3 }, d = { ...f.b, id: 4, after: 1 };
  f.plan.tickets.push(c, d);
  await f.control("start", [f.a, f.b, c, d]);
  await tick();
  const run = { phase: "done" as const, rounds: 0, outcome: { kind: "changes" as const, updated: false, question: { text: "Which?", context: "" } } };
  for (const t of [f.a, f.b, c]) {
    Object.assign(t, t === c ? { running: false, status: "done" } : { running: false, result: "Changes requested", run });
    f.manager.refresh();
    await tick();
  }
  assert.deepEqual(f.events, ["start 1", "start 2", "start 3"]);
  assert.equal(f.manager.state(7)?.paused, false);
  assert.match(f.manager.state(7)!.message, /answer on T-1 and T-2/);
  Object.assign(f.a, { result: null, run: null });
  await f.finish();
  assert.deepEqual(f.events.at(-1), "start 4");
});

test("a second stuck ticket stops the run", async () => {
  const f = fixture();
  const c = { ...f.b, id: 3 };
  f.plan.tickets.push(c);
  await f.control("start", [f.a, f.b, c]);
  await tick();
  for (const t of [f.a, f.b]) {
    Object.assign(t, { running: false, result: "The token expired" });
    f.manager.refresh();
    await tick();
  }
  assert.deepEqual(f.events.slice(0, 2), ["start 1", "start 2"]);
  assert.equal(f.events.length, 3);
  assert.deepEqual(f.notices, ["1,2 needs you: T-1 and T-2 need attention. Check the run and review."]);
});

test("an unchanged run continues after a restart, without starting a ticket twice", async () => {
  const f = fixture();
  f.b.after = 1;
  await f.control("start");
  await tick();
  const { before, resume } = await f.restart();
  assert.equal(before, 1, "nothing starts before the interrupted workers are settled");
  assert.equal(f.manager.state(7)?.paused, false);
  await resume();
  await resume();
  f.a.result = null;
  await f.finish();
  assert.deepEqual(f.events, ["start 1", "carry on 1", "start 2"]);
});

test("a run that was between two tickets starts only the ones that are left", async () => {
  const f = fixture();
  f.plan.strategy = "stacked";
  f.b.after = 1;
  await f.control("start");
  await tick();
  await f.finish();
  const { resume } = await f.restart();
  Object.assign(f.a, { status: "done", syncNote: "Merged" });
  await resume();
  assert.deepEqual(f.events.filter(e => /^(start|carry)/.test(e)), ["start 1", "start 2"]);
});

test("a changed spec or ticket keeps a run from continuing after a restart, and says why", async () => {
  for (const [what, why] of [["spec", /spec changed after you approved it/i], ["ticket", /T-2 changed after you approved it/]] as const) {
    const f = fixture();
    await f.control("start");
    await tick();
    const { resume } = await f.restart();
    if (what === "spec") f.plan.revision++; else f.b.revision++;
    await resume();
    assert.deepEqual(f.events.slice(1).filter(e => /^(start|carry)/.test(e)), []);
    assert.equal(f.manager.state(7)?.halted, "blocked");
    assert.match(f.manager.state(7)!.message, why);
    assert.equal(f.notices.length, 1);
  }
});

test("a paused or stopped run stays that way after a restart, and a paused one finishes its running ticket", async () => {
  for (const action of ["pause", "stop"] as const) {
    const f = fixture();
    await f.control("start");
    await tick();
    await f.control(action);
    const { resume } = await f.restart();
    await resume();
    f.manager.refresh();
    await tick();
    assert.deepEqual(f.events.filter(e => /^(start|carry)/.test(e)), action === "pause" ? ["start 1", "carry on 1"] : ["start 1"]);
    assert.equal(f.manager.state(7)?.halted, action === "pause" ? "user" : undefined);
  }
});

test("pausing or stopping before the interrupted work is settled works as it does during the run", async () => {
  for (const action of ["pause", "stop"] as const) {
    const f = fixture();
    await f.control("start");
    await tick();
    const { resume } = await f.restart();
    await f.control(action);
    await resume();
    assert.deepEqual(f.events.filter(e => /^(start|carry)/.test(e)), action === "pause" ? ["start 1", "carry on 1"] : ["start 1"]);
  }
});

test("only approved work can start", async () => {
  const f = fixture();
  f.b.approved = false;
  await assert.rejects(f.control("start"), /T-2 is not approved.*Ting page/);
  f.plan.approved = false;
  await assert.rejects(f.control("next", [f.a]), /S-7 is not approved.*Ting page/);
  assert.deepEqual(f.events, []);
});

test("a ticket changed during a run waits for approval without holding up the others", async () => {
  const f = fixture();
  const c = { ...f.b, id: 3 };
  f.plan.tickets.push(c);
  await f.control("start", [f.a, f.b, c]);
  await tick();
  f.b.revision++;
  await f.finish();
  assert.deepEqual(f.events, ["start 1", "start 3"]);
  Object.assign(c, { running: false, status: "done" });
  f.manager.refresh();
  await tick();
  assert.match(f.manager.state(7)!.message, /T-2 changed after you approved it/);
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

test("shared PR work waits for a passed review, not for the merge, then resumes once", async () => {
  const f = fixture();
  f.b.after = 1;
  await f.control("start");
  await tick();
  Object.assign(f.a, { running: false, status: "review", pr: "https://github.com/o/r/pull/42", syncNote: "In review" });
  f.manager.refresh();
  await tick();
  assert.match(f.manager.state(7)!.message, /Waiting/);
  f.manager.refresh();
  await tick();
  Object.assign(f.a, { status: "done", syncNote: "Approved" });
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
    f.a.unmerged = "https://github.com/o/r/pull/42";
    await f.finish();
    const waited = ["start 1", "1 Merge PR #42 to continue."];
    assert.deepEqual(f.events, waited);
    if (paused) await f.control("pause");
    Object.assign(f.a, { status: "done", syncNote: "Merged", unmerged: null });
    f.manager.refresh();
    await tick();
    assert.deepEqual(f.events, paused ? waited : [...waited, "start 2"]);
  }
});

test("two parallel blockers report once immediately and once after remaining workers finish", async () => {
  const f = fixture();
  const c = { ...f.b, id: 3 };
  f.plan.tickets.push(c);
  await f.control("start", [f.a, f.b, c], 3);
  await tick();
  for (const t of [f.a, f.b]) Object.assign(t, { running: false, result: "Changes requested" });
  f.manager.refresh();
  f.manager.refresh();
  await tick();
  assert.equal(f.events.length, 4);
  assert.match(f.events[3], /need attention/);
  c.running = false;
  c.status = "review";
  f.manager.refresh();
  f.manager.refresh();
  await tick();
  f.manager.refresh();
  await tick();
  assert.equal(f.events.length, 5);
  assert.match(f.events[4], /Remaining workers finished/);
  assert.ok(f.manager.state(7)?.paused);
});
