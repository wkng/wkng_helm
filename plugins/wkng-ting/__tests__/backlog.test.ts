import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createBacklog, exportPlan, migrations } from "../backlog.ts";

function setup() {
  const db = new DatabaseSync(":memory:");
  for (const sql of migrations) db.exec(sql);
  const store = createBacklog(db);
  const spec = store.saveSpec({ title: "Checkout", body: "Shared design" });
  return { db, store, spec };
}

test("a shared spec survives reopening with independent targets and unassigned tickets", () => {
  const { db, store, spec } = setup();
  const ticket = store.saveTicket({ spec: spec.id, title: "API", body: "", project: null, status: "todo" });
  store.saveTicket({ ...ticket, project: "proj_api" });
  store.saveTicket({ spec: spec.id, title: "Form", body: "", project: "proj_web", status: "todo" });
  store.saveTicket({ spec: spec.id, title: "Explore", body: "", project: null, status: "todo" });
  const [saved] = createBacklog(db).list();
  assert.equal(saved.body, "Shared design");
  assert.deepEqual(saved.tickets.map(t => [t.id, t.project]), [[1, "proj_api"], [2, "proj_web"], [3, null]]);
  assert.throws(() => store.saveTicket({ ...ticket, title: "Stale" }), /changed/);
});

test("only ready, assigned work runs and passed tickets keep the PR against the correct project", () => {
  const { db, store, spec } = setup();
  const ticket = store.saveTicket({ spec: spec.id, title: "Test", body: "Build", project: null, status: "todo" });
  assert.throws(() => store.prepareRun(ticket.id), /ready/);
  const ready = store.saveTicket({ ...ticket, status: "ready" });
  assert.throws(() => store.prepareRun(ready.id), /project/);
  const assigned = store.saveTicket({ ...ready, project: "proj_web" });
  const plan = store.prepareRun(assigned.id);
  assert.equal(plan.ticket.specText, "Shared design");
  assert.equal(plan.ticket.ticket, "T-1");
  assert.equal(plan.branch, spec.branch);
  assert.throws(() => createBacklog(db, () => true).saveTicket(assigned), /Stop/);
  store.passed(assigned.id, "org/web", 7);
  const saved = store.ticket(assigned.id);
  assert.equal(saved.status, "review");
  assert.equal(saved.pr, "https://github.com/org/web/pull/7");
  assert.throws(() => store.saveTicket({ ...saved, project: "proj_api" }), /cannot change/);
  assert.throws(() => store.prepareRun(saved.id), /ready/);
});

test("dependencies gate work across repositories and cannot form cycles", () => {
  const { store, spec } = setup();
  const api = store.saveTicket({ spec: spec.id, title: "API", body: "", project: "proj_api", status: "ready" });
  const web = store.saveTicket({ spec: spec.id, title: "Form", body: "", project: "proj_web", status: "ready", after: api.id });
  assert.throws(() => store.prepareRun(web.id), /T-1/);
  assert.throws(() => store.saveTicket({ ...api, after: web.id }), /cycle/);
  store.saveTicket({ ...api, status: "done" });
  assert.equal(store.prepareRun(web.id).project, "proj_web");
});

test("a published prerequisite in the same project unblocks the next ticket for either PR strategy", () => {
  for (const strategy of ["single", "stacked"] as const) {
    const { store } = setup();
    const spec = store.saveSpec({ title: "Flow", body: "", strategy });
    const first = store.saveTicket({ spec: spec.id, title: "API", body: "", project: "proj_web", status: "ready" });
    const next = store.saveTicket({ spec: spec.id, title: "Form", body: "", project: "proj_web", status: "ready", after: first.id });
    const other = store.saveTicket({ spec: spec.id, title: "Docs", body: "", project: "proj_docs", status: "ready", after: first.id });
    assert.throws(() => store.prepareRun(next.id), /Waiting for T-1/);
    store.passed(first.id, "org/web", 7);
    assert.equal(store.prepareRun(next.id).project, "proj_web");
    assert.throws(() => store.prepareRun(other.id), /Waiting for T-1/, "another project's branch lacks the work");
  }
});

test("a planning thread only addresses its own spec", () => {
  const { store, spec } = setup();
  assert.throws(() => store.forThread("other"), /planning thread/);
  store.attach(spec.id, "planner", "proj_a");
  assert.equal(store.forThread("planner").id, spec.id);
  assert.throws(() => store.forThread("other"), /planning thread/);
});

test("a Markdown export includes stable IDs, project, description and PR for recovery", () => {
  const { store, spec } = setup();
  const t = store.saveTicket({ spec: spec.id, title: "Page", body: "Acceptance details", project: "proj_web", status: "ready" });
  store.passed(t.id, "org/web", 12);
  const text = exportPlan(store.list()[0]);
  for (const value of ["S-1", "T-1", "Shared design", "Acceptance details", "proj_web", "https://github.com/org/web/pull/12"])
    assert.ok(text.includes(value));
});

test("runs follow the spec thread even for tickets assigned to another project", () => {
  const { store, spec } = setup();
  const ticket = store.saveTicket({ spec: spec.id, title: "Work", body: "", status: "ready", project: "proj_web" });
  assert.equal(store.prepareRun(ticket.id).specThread, null);
  store.attach(spec.id, "thr_planning", "proj_api");
  const run = store.prepareRun(ticket.id);
  assert.equal(run.specThread, "thr_planning");
  assert.equal(run.project, "proj_web");
});

test("a pending docs push gates ticket runs and the spec records the resulting PR independently", () => {
  const { store, spec } = setup();
  const ticket = store.saveTicket({ spec: spec.id, title: "Test", body: "", status: "ready", project: "proj_web" });
  const sha = "a".repeat(40);
  const pending = store.recordDocs(spec.id, spec.revision, sha, null);
  assert.throws(() => store.prepareRun(ticket.id), /Finish publishing/);
  assert.throws(() => store.recordDocs(spec.id, spec.revision, sha, null), /changed/);
  const url = "https://github.com/org/web/pull/42";
  store.recordDocs(spec.id, pending.revision, sha, url);
  assert.equal(store.prepareRun(ticket.id).docsPr, url);
  assert.equal(store.ticket(ticket.id).pr, null);
  assert.equal(store.ticket(ticket.id).status, "ready");
});

test("upgrading a project-scoped backlog preserves active plans and ticket assignments", () => {
  const db = new DatabaseSync(":memory:");
  for (const sql of migrations.slice(0, 7)) db.exec(sql);
  db.exec("INSERT INTO specs(title,body,planningProject,thread) VALUES ('Plan','Approved','proj_web','thr_plan')");
  db.exec("INSERT INTO tickets(spec,project,title,body,status) VALUES (1,'proj_api','API','Tests','ready')");
  for (const sql of migrations.slice(7)) db.exec(sql);
  const store = createBacklog(db);
  assert.equal(store.spec(1).planningProject, "proj_web");
  assert.equal(store.prepareRun(1).project, "proj_api");
  assert.equal(store.prepareRun(1).docsPr, null);
});

test("ticket deletion checks ownership, dependencies and revision, and never recycles IDs", () => {
  const { store, spec } = setup();
  const add = (after?: number) => store.saveTicket({ spec: spec.id, title: "Work", body: "", status: "todo", project: null, after });
  const a = add(), b = add(a.id);
  const target = { kind: "ticket" as const, spec: spec.id, id: b.id, revision: b.revision };
  assert.throws(() => store.remove({ ...target, id: a.id }), /T-2/);
  assert.throws(() => store.remove({ ...target, spec: 123 }), /changed/);
  assert.throws(() => store.remove({ ...target, revision: 3 }), /changed/);
  store.remove(target);
  assert.equal(store.list()[0].tickets.length, 1);
  assert.ok(add().id > b.id);
});

test("spec deletion only removes the confirmed snapshot, and active work prevents deletion", () => {
  const { store, db, spec } = setup();
  store.attach(spec.id, "thr_plan", "proj_a");
  const a = store.saveTicket({ spec: spec.id, title: "One", body: "", status: "ready", project: "proj_a" });
  const target = { kind: "spec" as const, id: spec.id, revision: spec.revision, tickets: [a] };
  const b = store.saveTicket({ ...a, id: undefined, title: "Two", after: a.id });
  assert.throws(() => store.remove(target), /changed/);
  target.tickets.push(b);
  const active = createBacklog(db, t => t.id === b.id);
  assert.throws(() => active.remove(target), /running/);
  assert.throws(() => active.remove({ kind: "ticket", ...b }), /running/);
  const revised = store.saveTicket({ ...b, title: "Edited" });
  assert.throws(() => store.remove(target), /changed/);
  assert.equal(store.list()[0].tickets.length, 2);
  target.tickets[1] = revised;
  store.remove(target);
  assert.equal(store.linkedPlan("thr_plan"), null);
  assert.deepEqual(store.list(), []);
  const next = store.createPlan("thr_plan", { title: "Next", body: "" });
  assert.ok(next.id > spec.id);
  store.remove({ kind: "spec", id: next.id, revision: next.revision, tickets: [] });
  assert.ok(store.saveSpec({ title: "New", body: "" }).id > next.id);
});

test("a failed cascade rolls the ticket deletion back", () => {
  const { db, store, spec } = setup();
  store.saveTicket({ spec: spec.id, title: "Test", body: "", status: "todo", project: null });
  db.exec("CREATE TRIGGER rejectSpec BEFORE DELETE ON specs BEGIN SELECT RAISE(ABORT, 'rejected'); END");
  const [original] = store.list();
  assert.throws(() => store.remove({ kind: "spec", ...original }), /rejected/);
  assert.deepEqual(store.list(), [original]);
});

test("linked PRs follow the repository, survive reopening and guard stale or active plans", () => {
  const { db, store, spec } = setup();
  const link = { spec: spec.id, project: "proj_web", repository: "Team/Web", number: 84,
    branch: "bb/plan-s3", base: "main", anchor: "a".repeat(40) };
  store.saveTicket({ spec: spec.id, title: "Test", body: "", project: link.project, status: "ready" });
  assert.throws(() => createBacklog(db, () => true).linkPull(link, spec.revision), /running/);
  store.linkPull(link, spec.revision);
  assert.throws(() => store.linkPull(link, spec.revision), /changed/);
  assert.deepEqual(createBacklog(db).runBranch(spec.id, link.project, "team/web", "main"),
    { branch: link.branch, planningPr: 84, docsCommit: link.anchor });
  assert.equal(store.runBranch(spec.id, "proj_api", "team/api", "dev").branch, spec.branch);
  assert.throws(() => store.runBranch(spec.id, link.project, "team/api", "main"), /another repository/);
  assert.throws(() => store.runBranch(spec.id, link.project, "team/web", "dev"), /base/);
});

test("stack plans persist their strategy and follow publication order per repository", () => {
  const { db, store, spec } = setup();
  assert.equal(spec.strategy, "single");
  const plan = store.createPlan("thr_stack", { title: "Work", body: "Build", strategy: "stacked" });
  const fresh = createBacklog(db);
  assert.equal(fresh.saveSpec({ id: plan.id, title: "New title", body: "Design", revision: plan.revision }).strategy, "stacked");
  const add = (project: string, after: number | null = null) =>
    fresh.saveTicket({ spec: plan.id, title: "Task", body: "", status: "ready", after, project });
  const later = add("proj_web");
  const first = add("proj_web");
  const dependent = add("proj_web", first.id);
  const api = add("proj_api", first.id);
  assert.throws(() => fresh.prepareRun(dependent.id), /Waiting/);
  fresh.passed(first.id, "Team/Web", 12);
  assert.equal(fresh.prepareRun(dependent.id).project, "proj_web");
  assert.throws(() => fresh.prepareRun(api.id), /Waiting/);
  const published = fresh.passed(later.id, "team/web", 14);
  fresh.remove({ kind: "ticket", spec: plan.id, id: later.id, revision: published.revision });
  assert.deepEqual(fresh.stackPlan(dependent.id, "team/web", "main")?.layers.map(l => l.number), [12, 14]);
  assert.deepEqual(fresh.stackPlan(api.id, "team/api", "dev")?.layers, []);
  fresh.remember(dependent.id, "team/web", "parent", "old", "new", "reviewed");
  assert.equal(store.stackPlan(dependent.id, "team/web", "main")?.saved?.tip, "new");
  const another = add("proj_web");
  assert.throws(() => fresh.stackPlan(another.id, "team/web", "main"), /Finish publishing/);
  fresh.passed(dependent.id, "team/web", 15);
  assert.equal(fresh.stackPlan(another.id, "team/web", "main")?.layers.length, 3);
});

test("approved planning docs seed only their own repository stack", () => {
  const { store } = setup();
  const plan = store.saveSpec({ title: "Stack", strategy: "stacked", body: "" });
  const ticket = store.saveTicket({ spec: plan.id, project: "proj_web", title: "Task", body: "", status: "ready" });
  const sha = "a".repeat(40);
  store.recordDocs(plan.id, plan.revision, sha, "https://github.com/team/web/pull/9");
  assert.deepEqual(store.stackPlan(ticket.id, "team/web", "main")?.layers, [{ number: 9, branch: plan.branch, anchor: sha }]);
  assert.deepEqual(store.stackPlan(ticket.id, "team/api", "main")?.layers, []);
});

test("Code finds the shared PR for a ticket without its own link, only in the assigned repository", () => {
  const { store, spec } = setup();
  const ticket = store.saveTicket({ spec: spec.id, title: "Test", body: "", project: "proj_web", status: "ready" });
  store.linkPull({ spec: spec.id, project: "proj_web", repository: "Team/Web", number: 84,
    branch: "bb/plan-s3", base: "main", anchor: "a".repeat(40) }, spec.revision);
  assert.equal(store.codePull(ticket, "team/web"), 84);
  assert.equal(store.codePull(ticket, "other/web"), undefined);
});

test("a single PR's pending publication survives reopening and status changes, until it passes, is reworded or is done", () => {
  const { db, store, spec } = setup();
  const add = () => store.saveTicket({ spec: spec.id, title: "API", body: "Build", project: "proj_web", status: "ready" });
  const publish = (id: number) => store.remember(id, "org/web", "main", null, "a".repeat(40), "Section");
  const kept = add();
  publish(kept.id);
  const reopened = createBacklog(db);
  const paused = reopened.saveTicket({ ...kept, status: "todo" });
  assert.equal(reopened.pending(kept.id)?.tip, "a".repeat(40));
  reopened.saveTicket({ ...paused, status: "ready" });
  reopened.passed(kept.id, "org/web", 7);
  assert.equal(reopened.pending(kept.id), null);
  for (const change of [{ title: "New" }, { body: "New" }, { project: "proj_api" }, { status: "done" as const }]) {
    const ticket = add();
    publish(ticket.id);
    store.saveTicket({ ...ticket, ...change });
    assert.equal(store.pending(ticket.id), null, JSON.stringify(change));
  }
});

test("a refused ticket edit keeps its pending publication", () => {
  const { store, spec } = setup();
  const opened = store.saveTicket({ spec: spec.id, title: "API", body: "Build", project: "proj_web", status: "ready" });
  store.remember(opened.id, "org/web", "main", null, "a".repeat(40), "Section");
  store.saveTicket({ ...opened, status: "todo" });
  assert.throws(() => store.saveTicket({ ...opened, body: "New" }), /Ticket changed/);
  assert.equal(store.pending(opened.id)?.tip, "a".repeat(40));
});
