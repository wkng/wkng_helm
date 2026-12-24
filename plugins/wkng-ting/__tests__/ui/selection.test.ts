import assert from "node:assert/strict";
import { test } from "node:test";
import { diffQuote, patchLines, rowOfLine } from "../../ui/selection.ts";

const patch = ["@@ -1,3 +1,3 @@", " a", "-b", "+B", " c", "@@ -10,2 +10,3 @@", " x", "+y", " z", ""].join("\n");

test("patchLines numbers every hunk line on both sides", () => {
  const lines = patchLines(patch);
  assert.deepEqual(
    lines.map((l) => [l.hunk, l.prefix + l.text, l.oldLine, l.newLine]),
    [
      [0, " a", 1, 1],
      [0, "-b", 2, null],
      [0, "+B", null, 2],
      [0, " c", 3, 3],
      [1, " x", 10, 10],
      [1, "+y", null, 11],
      [1, " z", 11, 12],
    ],
  );
});

test("diffQuote turns selected rows into a patch, one hunk header per hunk", () => {
  const lines = patchLines(patch);
  assert.equal(diffQuote("f.ts", lines, 1, 2), ["diff --git a/f.ts b/f.ts", "--- a/f.ts", "+++ b/f.ts", "@@ -2,1 +2,1 @@", "-b", "+B"].join("\n"));
  assert.equal(
    diffQuote("f.ts", lines, 5, 3),
    ["diff --git a/f.ts b/f.ts", "--- a/f.ts", "+++ b/f.ts", "@@ -3,1 +3,1 @@", " c", "@@ -10,1 +10,2 @@", " x", "+y"].join("\n"),
  );
});

test("rowOfLine finds the diff row showing a line of the changed file, or null outside the hunks", () => {
  const lines = patchLines("@@ -40,3 +40,4 @@\n a\n-b\n+c\n+d\n e\n@@ -90,1 +91,1 @@\n-x\n+y");
  assert.equal(rowOfLine(lines, 40), 0);
  assert.equal(rowOfLine(lines, 42), 3);
  assert.equal(rowOfLine(lines, 91), 6);
  assert.equal(rowOfLine(lines, 60), null);
});
