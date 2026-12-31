import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRoute, routePath, sharedRoute, sharedView } from "../../ui/route.ts";

const none = { project: null, spec: null, ticket: null };

test("parseRoute reads project, spec and ticket and rejects anything else", () => {
  assert.deepEqual(parseRoute(""), none);
  assert.deepEqual(parseRoute("proj_abc"), { ...none, project: "proj_abc" });
  assert.deepEqual(parseRoute("proj_abc/14/28"), { project: "proj_abc", spec: "14", ticket: "28" });
  assert.deepEqual(parseRoute("proj_abc/domain-agents/01"), { project: "proj_abc", spec: "domain-agents", ticket: "01" });
  assert.deepEqual(parseRoute("proj_abc/14/%E0"), { project: "proj_abc", spec: "14", ticket: null });
  assert.deepEqual(parseRoute("proj_abc/../x"), { ...none, project: "proj_abc" });
  assert.deepEqual(parseRoute("14/28"), none);
  assert.deepEqual(parseRoute("proj_abc/~settings"), { ...none, project: "proj_abc", settings: true });
  assert.deepEqual(parseRoute("proj_abc/~settings/skills"), { ...none, project: "proj_abc", settings: true, skills: true });
  assert.deepEqual(parseRoute("proj_abc/~settings/28"), { ...none, project: "proj_abc" });
});

test("routePath round-trips", () => {
  for (const p of ["", "proj_abc", "proj_abc/14", "proj_abc/domain-agents/01", "proj_abc/~settings", "proj_abc/~settings/skills"]) assert.equal(routePath(parseRoute(p)), p);
});

test("the shared board replaces markdown for new work while existing links and GitHub boards stay reachable", () => {
  assert.equal(sharedView("proj_a", "local"), true);
  assert.equal(sharedView("proj_a/~legacy", "local"), false);
  assert.equal(sharedView("proj_a/export/01", "local"), false);
  assert.equal(sharedView("proj_a", "github"), false);
  assert.equal(sharedView("proj_a/~backlog/2", "github"), true);
  assert.equal(sharedView("proj_a/~settings", "ting"), false);
});

test("the code changes and the evidence of a spec and of a ticket have links of their own", () => {
  assert.deepEqual(sharedRoute("proj_a/~backlog/2/evidence"), { spec: "2", ticket: null, view: "evidence" });
  assert.deepEqual(sharedRoute("proj_a/~backlog/2/T-4/evidence"), { spec: "2", ticket: "T-4", view: "evidence" });
  assert.deepEqual(sharedRoute("proj_a/~backlog/2/code"), { spec: "2", ticket: null, view: "code" });
  assert.deepEqual(sharedRoute("proj_a/~backlog/2/T-4/code"), { spec: "2", ticket: "T-4", view: "code" });
  assert.deepEqual(sharedRoute("proj_a/~backlog/2/T-4/request"), { spec: "2", ticket: "T-4", view: "request" });
  assert.deepEqual(sharedRoute("proj_a/~backlog/2/T-4/other"), { spec: "2", ticket: "T-4", view: null });
});
