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
  assert.equal(saved.status, "done");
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
  const passed = store.passed(api.id, "team/api", 9);
  assert.equal(passed.status, "done");
  assert.throws(() => store.prepareRun(web.id), /Merge PR #9 to continue/);
  store.sync(passed, "Merged", "one");
  assert.equal(store.prepareRun(web.id).project, "proj_web");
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

test("upgrading makes only the tickets that wait for a merge Done, and keeps everything else", () => {
  const db = new DatabaseSync(":memory:");
  const old = migrations.slice(0, migrations.findIndex(sql => sql.startsWith("UPDATE tickets SET status='done'")));
  for (const sql of old) db.exec(sql);
  db.exec("INSERT INTO specs(title,body,strategy) VALUES ('Shared PR','Approved','single'), ('PR per ticket','Approved','stacked')");
  const add = db.prepare("INSERT INTO tickets(spec,title,body,status,pr,syncNote,syncedHead,project,specialists) VALUES (?,?,'Tests',?,?,?,'head','proj_web','[\"polish\"]')");
  const pr = "https://github.com/team/web/pull/7";
  const waiting = [[1, "Passed, never synced", "review", pr, null], [1, "Approved", "review", pr, "Approved"], [2, "Owns the spec PR", "review", pr, "Spec PR open"]] as const;
  const others = [[1, "To do", "todo", null, null], [1, "Ready", "ready", null, null], [1, "Not published", "ready", null, "Approved"],
    [1, "Changes", "review", pr, "Changes requested"], [1, "Moved on", "review", pr, "In review"], [1, "By hand", "review", null, null], [1, "Merged", "done", pr, "Merged"],
    [2, "Not merged into the spec PR", "review", pr, "Approved"], [2, "Never synced", "review", pr, null]] as const;
  for (const row of [...waiting, ...others]) add.run(...row);
  // Named columns: whether a prepared SELECT * picks up columns added later depends on the Node version.
  const existing = (table: string) => db.prepare(`SELECT ${db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name).join()} FROM ${table} ORDER BY id`);
  const tickets = existing("tickets"), specs = existing("specs");
  const before = { tickets: tickets.all(), specs: specs.all() };
  for (const sql of migrations.slice(old.length)) db.exec(sql);
  assert.deepEqual(specs.all(), before.specs);
  assert.deepEqual(tickets.all().map(row => ({ ...row })), before.tickets.map((row, i) => ({ ...row, ...(i < waiting.length && { status: "done" }) })));
  assert.equal(createBacklog(db).list().flatMap(s => s.tickets).length, waiting.length + others.length);
});

test("upgrading counts specs with started work as approved at their current revision, and no others", () => {
  const db = new DatabaseSync(":memory:");
  const old = migrations.slice(0, migrations.findIndex(sql => sql.startsWith("CREATE TABLE spec_approvals")));
  for (const sql of old) db.exec(sql);
  db.exec("INSERT INTO specs(title,body,revision) VALUES ('Started','',4), ('Planned','',2)");
  db.exec("INSERT INTO tickets(spec,title,body,status,pr,revision) VALUES (1,'Passed','','done','https://github.com/o/r/pull/7',3), (1,'Next','','ready',NULL,2), (2,'First','','ready',NULL,1)");
  for (const sql of migrations.slice(old.length)) db.exec(sql);
  const store = createBacklog(db);
  assert.doesNotThrow(() => store.requireApproved(2));
  assert.throws(() => store.requireApproved(3), /S-2 is not approved/);
  assert.equal(store.ticket(2).title, "Next");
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
  assert.throws(() => fresh.prepareRun(dependent.id), /Waiting/);
  fresh.sync(fresh.ticket(first.id), "Approved", "one");
  assert.equal(fresh.ticket(first.id).syncNote, "Spec PR open");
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
  assert.throws(() => fresh.stackPlan(another.id, "team/web", "main"), /Merge the PR for T-3/);
  fresh.sync(fresh.ticket(dependent.id), "Approved", "new");
  assert.throws(() => fresh.stackPlan(another.id, "team/web", "main"), /Merge the PR for T-3/);
  fresh.sync(fresh.ticket(dependent.id), "Merged", "new");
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

test("sync adopts a linked root once and only its current approval releases the next ticket", () => {
  const { store } = setup();
  const plan = store.saveSpec({ title: "Work", strategy: "stacked", body: "" });
  const link = { spec: plan.id, project: "proj_web", repository: "team/web", number: 104, branch: "worker", base: "main", anchor: "one", from: "base" };
  store.linkPull(link, plan.revision);
  const t = store.saveTicket({ spec: plan.id, project: link.project, title: "Work", body: "", status: "ready" });
  const next = store.saveTicket({ spec: plan.id, project: link.project, title: "Next", body: "", status: "ready", after: t.id });
  assert.throws(() => store.sync(t, "Approved", "bad", { ...link, number: 105 }), /existing spec/);
  assert.ok(store.sync(t, "In review", "one", link));
  assert.throws(() => store.sync(t, "Approved", "one"), /changed/);
  assert.throws(() => store.sync(next, "Approved", "one", link), /existing spec/);
  const update = (note: string, head = "one") => store.sync(store.ticket(t.id), note, head);
  assert.equal(update("In review"), false);
  assert.throws(() => store.prepareRun(next.id), /Waiting/);
  update("Approved");
  store.prepareRun(next.id);
  assert.deepEqual(store.stackPlan(next.id, link.repository, link.base)?.layers.map(l => l.number), [104]);
  update("In review", "two");
  assert.throws(() => store.prepareRun(next.id), /Waiting/);
  update("Closed without merge", "two");
  assert.throws(() => store.prepareRun(next.id), /Waiting/);
  update("Merged", "two");
  assert.equal(store.ticket(t.id).status, "done");
  store.prepareRun(next.id);
});

test("a verified follow-up branch is recorded once above the existing stack root", () => {
  const { store } = setup();
  const plan = store.saveSpec({ title: "Work", strategy: "stacked", body: "" });
  const root = { spec: plan.id, project: "proj_web", repository: "team/web", number: 104, branch: "worker", base: "main", anchor: "one", from: "base" };
  store.linkPull(root, plan.revision);
  const a = store.saveTicket({ spec: plan.id, project: root.project, title: "A", body: "", status: "ready" });
  const b = store.saveTicket({ spec: plan.id, project: root.project, title: "B", body: "", status: "ready", after: a.id });
  const next = { ...root, branch: "second", number: 105, base: root.branch, anchor: "two" };
  assert.throws(() => store.syncLayer(a, "In review", next, "main", 103), /Stack changed/);
  store.syncLayer(a, "In review", next, "main", 104);
  assert.throws(() => store.prepareRun(b.id), /Waiting/);
  store.sync(store.ticket(a.id), "Merged", "two");
  assert.deepEqual(store.stackPlan(b.id, root.repository, "main")?.layers.map(l => l.number), [104, 105]);
});

test("merging a ticket into the open spec PR releases the next ticket without approving the spec PR", () => {
  const { store } = setup();
  const plan = store.saveSpec({ title: "Work", strategy: "stacked", body: "" });
  const root = { spec: plan.id, project: "proj_web", repository: "Team/web", number: 104, branch: "worker", base: "main", anchor: "one", from: "base" };
  store.linkPull(root, plan.revision);
  const add = (title: string, after: number | null) =>
    store.saveTicket({ spec: plan.id, project: root.project, title, body: "", status: "ready", after });
  const a = add("A", null), b = add("B", a.id), c = add("C", b.id), d = add("D", a.id);
  const sync = (id: number, note: string, head: string) => store.sync(store.ticket(id), note, head);
  store.sync(a, "In review", "one", root);
  sync(a.id, "Approved", "one");
  store.syncLayer(b, "In review", { ...root, branch: "second", number: 105, base: root.branch, anchor: "two" }, "main", 104);
  sync(a.id, "In review", "one");
  assert.equal(store.ticket(a.id).syncNote, "In review");
  assert.throws(() => store.prepareRun(d.id), /Waiting/);
  sync(b.id, "Merged", "two");
  assert.throws(() => store.stackPlan(c.id, root.repository, "main"), /T-1 owns the spec PR/);
  sync(a.id, "In review", "three");
  assert.equal(store.ticket(a.id).status, "done");
  assert.equal(store.ticket(a.id).syncNote, "Spec PR open");
  store.prepareRun(c.id);
  store.prepareRun(d.id);
  assert.deepEqual(store.stackPlan(c.id, root.repository, "main")?.layers.map(l => l.number), [104, 105]);
  sync(a.id, "Changes requested", "three");
  assert.throws(() => store.stackPlan(c.id, root.repository, "main"), /T-1 owns the spec PR/);
  sync(a.id, "Merged", "three");
  assert.equal(store.ticket(a.id).status, "done");
});

test("a ticket on the shared PR is Done once it passes review, and requested changes take that back", () => {
  const { store, spec } = setup();
  const a = store.saveTicket({ spec: spec.id, title: "First", body: "", status: "ready", project: "proj_web" });
  const b = store.saveTicket({ spec: spec.id, title: "Second", body: "", status: "ready", project: "proj_web", after: a.id });
  assert.equal(store.passed(a.id, "team/web", 42).status, "done");
  store.prepareRun(b.id);
  store.sync(store.ticket(a.id), "Changes requested", "one");
  assert.equal(store.ticket(a.id).status, "review");
  assert.throws(() => store.saveTicket({ ...store.ticket(a.id), status: "done" }), /Sync/);
  assert.throws(() => store.prepareRun(b.id), /Waiting/);
  store.sync(store.ticket(a.id), "Approved", "two");
  assert.equal(store.ticket(a.id).status, "done");
  store.prepareRun(b.id);
  store.sync(store.ticket(a.id), "Merged", "two");
  store.prepareRun(b.id);
});

test("editing a ticket without naming specialists keeps the saved choice", () => {
  const { store, spec } = setup();
  const ticket = store.saveTicket({ spec: spec.id, title: "Form", body: "", project: null, status: "todo", specialists: ["polish"] });
  const { specialists: _, ...rest } = ticket;
  const edited = store.saveTicket({ ...rest, title: "New form" });
  assert.deepEqual(edited.specialists, ["polish"]);
  assert.match(exportPlan(store.list()[0]), /Specialists polish/);
  assert.deepEqual(store.saveTicket({ ...edited, specialists: [] }).specialists, []);
});

test("a ticket keeps its effort until someone changes or clears it, and refuses an unknown one", () => {
  const { store, spec } = setup();
  const ticket = store.saveTicket({ spec: spec.id, title: "Form", body: "", project: null, status: "todo", effort: "xhigh" });
  const { effort: _, ...rest } = ticket;
  const edited = store.saveTicket({ ...rest, title: "New form" });
  assert.equal(edited.effort, "xhigh");
  assert.match(exportPlan(store.list()[0]), /Effort xhigh/);
  assert.throws(() => store.saveTicket({ ...edited, effort: "huge" as never }), /low, medium, high, xhigh or max/);
  assert.equal(store.saveTicket({ ...edited, effort: null }).effort, null);
  assert.equal(store.saveTicket({ spec: spec.id, title: "Other", body: "", project: null, status: "todo" }).effort, null);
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

test("a Markdown export states ticket completion right after the heading, counting only done tickets", () => {
  const { store, spec } = setup();
  store.saveTicket({ spec: spec.id, title: "API", body: "Build API", project: "proj_api", status: "todo" });
  const page = store.saveTicket({ spec: spec.id, title: "Page", body: "Build page", project: "proj_web", status: "ready" });
  store.passed(page.id, "org/web", 12);
  store.saveTicket({ spec: spec.id, title: "Docs", body: "Write docs", project: "proj_web", status: "done" });
  assert.equal(exportPlan(store.list()[0]), [
    "# S-1 · Checkout",
    "2/3 tickets done",
    "Shared design",
    "## T-1 · API",
    "todo · proj_api",
    "Build API",
    "## T-2 · Page",
    "done · proj_web · https://github.com/org/web/pull/12",
    "Build page",
    "## T-3 · Docs",
    "done · proj_web",
    "Write docs",
  ].join("\n\n"));
});

test("a Markdown export of a spec with no tickets states 0/0 tickets done right after the heading", () => {
  const { store } = setup();
  assert.equal(exportPlan(store.list()[0]), "# S-1 · Checkout\n\n0/0 tickets done\n\nShared design");
});

test("upgrading keeps saved runs and pull requests from before Ting kept their dates", () => {
  const db = new DatabaseSync(":memory:");
  const old = migrations.slice(0, migrations.findIndex(sql => sql.includes("ADD COLUMN mergedAt")));
  for (const sql of old) db.exec(sql);
  db.exec("INSERT INTO specs(title,body) VALUES ('Merged','')");
  db.exec("INSERT INTO tickets(spec,title,body,status,pr,syncNote) VALUES (1,'First','','done','https://github.com/team/web/pull/7','Merged')");
  db.exec("INSERT INTO pull_states(repository,number,state,head,target) VALUES ('team/web',7,'merged','head','main')");
  const run = { limit: 1, ask: false, paused: true, halted: "user" as const, message: "Paused", remaining: [], started: [1] };
  createBacklog(db).saveRun(1, run as unknown as Parameters<ReturnType<typeof createBacklog>["saveRun"]>[1]);
  for (const sql of migrations.slice(old.length)) db.exec(sql);
  const store = createBacklog(db);
  assert.deepEqual(store.pullsOf(store.list()[0]!).map(p => [p.state, p.mergedAt]), [["merged", null]]);
  assert.deepEqual([...store.savedRuns().values()].map(r => [r.halted, r.haltedAt]), [["user", null]]);
});

test("upgrading keeps the approved text of a spec, and leaves it unknown when the text had already changed", () => {
  const db = new DatabaseSync(":memory:");
  const old = migrations.slice(0, migrations.findIndex(sql => sql.includes("spec_approvals ADD COLUMN title")));
  for (const sql of old) db.exec(sql);
  db.exec("INSERT INTO specs(id,title,body,revision) VALUES (1,'Same','Scope',2), (2,'Changed','New scope',3)");
  db.exec("INSERT INTO spec_approvals(spec,revision) VALUES (1,2), (2,2)");
  for (const sql of migrations.slice(old.length)) db.exec(sql);
  const store = createBacklog(db);
  assert.equal(store.oldText(store.spec(1)), null);
  assert.deepEqual(store.oldText(store.spec(2)), { title: null, body: null });
  assert.deepEqual(store.oldText(store.saveSpec({ ...store.spec(1), body: "Other" })), { title: "Same", body: "Scope" });
});

test("upgrading keeps published tickets, which have no commits of their own until they run again", () => {
  const db = new DatabaseSync(":memory:");
  const old = migrations.slice(0, migrations.findIndex(sql => sql.includes("CREATE TABLE ticket_ranges")));
  for (const sql of old) db.exec(sql);
  db.exec("INSERT INTO specs(id,title,body,revision) VALUES (1,'Checkout','Scope',2)");
  db.exec("INSERT INTO tickets(id,spec,title,body,project,status,pr,revision) VALUES (4,1,'Pay','Do it','proj_web','done','https://github.com/team/web/pull/7',3)");
  for (const sql of migrations.slice(old.length)) db.exec(sql);
  const store = createBacklog(db);
  const { status, pr, revision, title } = store.ticket(4);
  assert.deepEqual([status, pr, revision, title], ["done", "https://github.com/team/web/pull/7", 3, "Pay"]);
  assert.deepEqual(store.commitsOf([4]), []);
  store.passed(4, "team/web", 7, { base: "a", tip: "b" });
  assert.deepEqual(store.commitsOf([4]).map(c => [c.base, c.tip]), [["a", "b"]]);
  store.remove({ kind: "spec", id: 1, revision: store.spec(1).revision, tickets: [{ id: 4, revision: store.ticket(4).revision }] });
  assert.deepEqual(store.commitsOf([4]), []);
});

test("upgrading leaves specs that had already merged without a suggestion, and the others open to one", () => {
  const db = new DatabaseSync(":memory:");
  const old = migrations.slice(0, migrations.findIndex(sql => sql.includes("CREATE TABLE spec_suggestions")));
  for (const sql of old) db.exec(sql);
  db.exec("INSERT INTO specs(id,title,body) VALUES (1,'Merged',''), (2,'Seen as merged',''), (3,'Open',''), (4,'Half',''), (5,'Empty',''), (6,'Stacked','')");
  const pr = (n: number) => `'https://github.com/Team/web/pull/${n}'`;
  db.exec(`INSERT INTO tickets(spec,title,body,status,pr,syncNote) VALUES (1,'a','','done',${pr(1)},'Merged'), (2,'a','','done',${pr(2)},NULL), (3,'a','','done',${pr(3)},'Approved'),
    (4,'a','','done',${pr(4)},'Merged'), (4,'b','','ready',NULL,NULL), (6,'a','','done',${pr(7)},'Merged')`);
  db.exec("INSERT INTO pull_states(repository,number,state) VALUES ('team/web',2,'merged'), ('team/web',3,'open'), ('team/web',6,'open')");
  db.exec("INSERT INTO spec_pulls(spec,project,repository,number,branch,base,anchor) VALUES (6,'proj_web','team/web',6,'b','main','a')");
  for (const sql of migrations.slice(old.length)) db.exec(sql);
  const store = createBacklog(db);
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(id => store.suggestionOf(id)?.status ?? null), ["closed", "closed", null, null, null, null]);
  store.remove({ kind: "spec", id: 1, revision: 1, tickets: [{ id: 1, revision: 1 }] });
  assert.equal(store.suggestionOf(1), null);
});

test("upgrading keeps finished tickets, and what Ting measured goes away with its ticket or spec", () => {
  const db = new DatabaseSync(":memory:");
  const old = migrations.slice(0, migrations.findIndex(sql => sql.includes("CREATE TABLE ticket_threads")));
  for (const sql of old) db.exec(sql);
  db.exec("INSERT INTO specs(title,body) VALUES ('Checkout','')");
  db.exec("INSERT INTO tickets(spec,title,body,status) VALUES (1,'First','','done'), (1,'Second','','done')");
  for (const sql of migrations.slice(old.length)) db.exec(sql);
  const store = createBacklog(db);
  assert.deepEqual(store.list()[0]!.tickets.map(t => [t.title, t.status]), [["First", "done"], ["Second", "done"]]);
  const bug = { source: "user", severity: "normal", proof: "Open the page" } as const;
  for (const ticket of [1, 2, null]) store.saveEscapedBug(1, { ...bug, ticket });
  for (const id of [1, 2]) {
    db.exec(`INSERT INTO ticket_threads(thread,ticket,startedAt,found) VALUES ('thr_${id}',${id},'',0)`);
    db.exec(`INSERT INTO thread_usage(message,thread,at,model,input,cacheWrite,cacheRead,output) VALUES ('m${id}','thr_${id}','','model',1,1,1,1)`);
  }
  store.remove({ kind: "ticket", id: 1, spec: 1, revision: 1 });
  assert.deepEqual(store.escapedBugs(1).map(b => b.ticket), [2, null]);
  store.remove({ kind: "spec", id: 1, revision: store.spec(1).revision, tickets: [{ id: 2, revision: store.ticket(2).revision }] });
  assert.deepEqual(store.escapedBugs(1), []);
  assert.equal(db.prepare("SELECT count(*) AS n FROM thread_usage").get()!.n, 0);
});

test("upgrading leaves the corrections of tickets that were finished before Ting counted them unknown", () => {
  const db = new DatabaseSync(":memory:");
  const old = migrations.slice(0, migrations.findIndex(sql => sql.includes("ADD COLUMN corrections")));
  for (const sql of old) db.exec(sql);
  db.exec("INSERT INTO specs(title,body) VALUES ('Checkout','')");
  db.exec("INSERT INTO tickets(spec,title,body,status,oldRun) VALUES (1,'Done','','done',NULL), (1,'Sent back','','ready','run 1'), (1,'New','','ready',NULL)");
  for (const sql of migrations.slice(old.length)) db.exec(sql);
  const store = createBacklog(db);
  const added = store.saveTicket({ spec: 1, title: "Later", body: "", project: null, status: "todo" });
  assert.deepEqual([1, 2, 3, added.id].map(store.correctionsOf), [null, null, 0, 0]);
});

test("a spec from before models could be chosen keeps everything and follows the settings", () => {
  const db = new DatabaseSync(":memory:");
  const old = migrations.slice(0, migrations.findIndex(sql => sql.includes("specs ADD COLUMN builder")));
  for (const sql of old) db.exec(sql);
  db.exec("INSERT INTO specs(id,title,body,revision) VALUES(4,'Checkout','Text',3)");
  db.exec("INSERT INTO tickets(id,spec,title,body,status,effort) VALUES(9,4,'Form','','ready','high')");
  db.exec("INSERT INTO spec_approvals(spec,revision,title,body) VALUES(4,3,'Checkout','Text')");
  for (const sql of migrations.slice(old.length)) db.exec(sql);
  const store = createBacklog(db);
  const [spec] = store.list();
  assert.deepEqual([spec!.title, spec!.body, spec!.revision, spec!.builder, spec!.reviewer, spec!.tickets[0]!.effort], ["Checkout", "Text", 3, null, null, "high"]);
  assert.ok(store.isApproved.spec(spec!));
});

test("a database from before providers could be chosen keeps its models and what it measured", () => {
  const db = new DatabaseSync(":memory:");
  const old = migrations.slice(0, migrations.findIndex(sql => sql.includes("ticket_threads ADD COLUMN provider")));
  for (const sql of old) db.exec(sql);
  const chosen = { providerId: "claude-code", model: "claude-opus-5-6", reasoningLevel: "high" };
  db.prepare("INSERT INTO specs(id,title,body,builder) VALUES(4,'Checkout','Text',?)").run(JSON.stringify(chosen));
  db.exec("INSERT INTO tickets(id,spec,title,body,status) VALUES(9,4,'Form','','done')");
  db.exec("INSERT INTO ticket_threads(thread,ticket,startedAt,found,turn,read) VALUES('thr_1',9,'2026-12-30T12:00:00.000Z',0,3,3)");
  for (const sql of migrations.slice(old.length)) db.exec(sql);
  const [spec] = createBacklog(db).list();
  assert.deepEqual([spec!.title, spec!.builder, spec!.reviewer, spec!.tickets.length], ["Checkout", chosen, null, 1]);
  assert.deepEqual({ ...db.prepare("SELECT thread, ticket, read, provider FROM ticket_threads").get() }, { thread: "thr_1", ticket: 9, read: 3, provider: null });
});

test("a spec from before its boss could be chosen keeps its thread and its models", () => {
  const db = new DatabaseSync(":memory:");
  const old = migrations.slice(0, migrations.findIndex(sql => sql.includes("specs ADD COLUMN boss")));
  for (const sql of old) db.exec(sql);
  const chosen = { providerId: "claude-code", model: "claude-opus-5-6", reasoningLevel: "high" };
  db.prepare("INSERT INTO specs(id,title,body,revision,thread,reviewer) VALUES(4,'Checkout','Text',3,'thr_old',?)").run(JSON.stringify(chosen));
  db.exec("INSERT INTO tickets(id,spec,title,body,status) VALUES(9,4,'Form','','ready')");
  db.exec("INSERT INTO spec_approvals(spec,revision,title,body) VALUES(4,3,'Checkout','Text')");
  for (const sql of migrations.slice(old.length)) db.exec(sql);
  const store = createBacklog(db);
  const [spec] = store.list();
  assert.deepEqual([spec!.thread, spec!.boss, spec!.builder, spec!.reviewer, spec!.tickets.length, store.forThread("thr_old").id], ["thr_old", null, null, chosen, 1, 4]);
  assert.ok(store.isApproved.spec(spec!));
});

test("a spec whose boss was replaced can be deleted", () => {
  const { store, spec } = setup();
  store.attach(spec.id, "thr_old", "proj_a");
  store.handOver(spec.id, "thr_old", "thr_new", { providerId: "codex", model: "gpt", reasoningLevel: "high" });
  assert.throws(() => store.handOver(spec.id, "thr_old", "thr_third", { providerId: "codex", model: "gpt", reasoningLevel: "high" }), /changed/);
  assert.equal(store.forThread("thr_new").id, spec.id);
  store.remove({ kind: "spec", id: spec.id, revision: spec.revision, tickets: [] });
  assert.equal(store.list().length, 0);
});
