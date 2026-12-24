import test from "node:test";
import assert from "node:assert/strict";
import { visible } from "../visibility.ts";

test("Auto expands for a running turn or any reading at warning pressure", () => {
  assert.equal(visible("auto", false, 69.9), false);
  assert.equal(visible("auto", true, 0), true);
  assert.equal(visible("auto", false, 70), true);
  assert.equal(visible("auto", false, 93), true);
});

test("explicit modes override turn and pressure changes", () => {
  assert.equal(visible("hidden", true, 100), false);
  assert.equal(visible("always", false, 0), true);
});
