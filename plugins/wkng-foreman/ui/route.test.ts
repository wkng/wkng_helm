import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRoute, routePath } from "./route.ts";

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
  assert.deepEqual(parseRoute("proj_abc/~settings/28"), { ...none, project: "proj_abc" });
});

test("routePath round-trips", () => {
  for (const p of ["", "proj_abc", "proj_abc/14", "proj_abc/domain-agents/01", "proj_abc/~settings"]) assert.equal(routePath(parseRoute(p)), p);
});
