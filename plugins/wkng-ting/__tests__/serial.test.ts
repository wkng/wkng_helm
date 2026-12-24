import assert from "node:assert/strict";
import { test } from "node:test";
import { serial } from "../serial.ts";

test("tasks run one at a time, in order", async () => {
  const q = serial(() => {});
  const seen: string[] = [];
  q.run(async () => { await new Promise((r) => setTimeout(r, 5)); seen.push("a"); });
  q.run(async () => { seen.push("b"); });
  await q.drained();
  assert.deepEqual(seen, ["a", "b"]);
});

test("drained waits for tasks added while it waits", async () => {
  const q = serial(() => {});
  const seen: string[] = [];
  q.run(async () => { await new Promise((r) => setTimeout(r, 5)); seen.push("a"); });
  const drained = q.drained();
  q.run(async () => { await new Promise((r) => setTimeout(r, 5)); seen.push("late"); });
  await drained;
  assert.deepEqual(seen, ["a", "late"]);
});

test("a failing task is reported and the next still runs", async () => {
  const errors: unknown[] = [];
  const q = serial((e) => errors.push(e));
  const seen: string[] = [];
  q.run(async () => { throw new Error("boom"); });
  q.run(async () => { seen.push("next"); });
  await q.drained();
  assert.deepEqual([errors.map((e) => (e as Error).message), seen], [["boom"], ["next"]]);
});
