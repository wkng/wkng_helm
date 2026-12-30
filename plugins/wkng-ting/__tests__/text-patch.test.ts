import { test } from "node:test";
import assert from "node:assert/strict";
import { textPatch } from "../text-patch.ts";

test("a patch shows each change with three lines around it, and nothing for the same text", () => {
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
  const next = [...lines];
  next[1] = "changed";
  next.push("added");
  assert.equal(textPatch(lines.join("\n"), next.join("\n")), [
    "@@ -1,5 +1,5 @@", " line 1", "-line 2", "+changed", " line 3", " line 4", " line 5",
    "@@ -18,3 +18,4 @@", " line 18", " line 19", " line 20", "+added", "",
  ].join("\n"));
  assert.equal(textPatch("same", "same"), "");
});
