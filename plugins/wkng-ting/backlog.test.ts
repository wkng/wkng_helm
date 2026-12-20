import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createBacklog, exportPlan, migrations } from "./backlog.ts";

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

test("a planning thread only addresses its own spec", () => {
  const { store, spec } = setup();
  assert.throws(() => store.forThread("other"), /planning thread/);
  store.attach(spec.id, "planner");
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

test("a Markdown export states ticket completion right after the heading, counting only done tickets", () => {
  const { store, spec } = setup();
  store.saveTicket({ spec: spec.id, title: "API", body: "Build API", project: "proj_api", status: "todo" });
  const page = store.saveTicket({ spec: spec.id, title: "Page", body: "Build page", project: "proj_web", status: "ready" });
  store.passed(page.id, "org/web", 12);
  store.saveTicket({ spec: spec.id, title: "Docs", body: "Write docs", project: "proj_web", status: "done" });
  assert.equal(exportPlan(store.list()[0]), [
    "# S-1 · Checkout",
    "1/3 tickets done",
    "Shared design",
    "## T-1 · API",
    "todo · proj_api",
    "Build API",
    "## T-2 · Page",
    "review · proj_web · https://github.com/org/web/pull/12",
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
