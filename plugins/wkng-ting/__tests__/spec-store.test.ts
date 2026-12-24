import assert from "node:assert/strict";
import test from "node:test";
import { createSpecStore, type SpecState } from "../spec-store.ts";

test("specs survive a restart and are isolated by project and spec", async () => {
  const values = new Map<string, unknown>();
  const kv = {
    async list(prefix: string) { return [...values.keys()].filter(k => k.startsWith(prefix)); },
    async delete(key: string) { values.delete(key); },
    async get(key: string) { return values.get(key); },
    async set(key: string, value: unknown) { values.set(key, structuredClone(value)); },
  };
  const store = createSpecStore(kv);
  const idea: SpecState = {
    project: "app", spec: "search", repository: "team/app", base: "main", branch: "bb/search",
    environmentId: "env1", specThreadId: "thr1", prNumber: null, lastTicketCommit: null,
  };
  assert.equal(await store.read(idea), null);
  await store.save(idea);
  const otherProject = { ...idea, project: "web", repository: "team/web" };
  const otherSpec = { ...idea, spec: "filters", branch: "bb/filters" };
  await store.save(otherProject);
  await store.save(otherSpec);
  const updated = { ...idea, prNumber: 42, lastTicketCommit: "abc123" };
  await store.save(updated);

  const restarted = createSpecStore(kv);
  assert.deepEqual(await restarted.list(), [updated, otherProject, otherSpec]);
  assert.deepEqual(await restarted.list("app"), [updated, otherSpec]);
  for (const spec of [updated, otherProject, otherSpec]) {
    assert.deepEqual(await restarted.read(spec), spec);
  }
});
