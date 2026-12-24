import assert from "node:assert/strict";
import { test } from "node:test";
import { addsResolved, resolvedSiblings } from "../code.ts";

test("addsResolved: only an added Status: resolved line counts", () => {
  assert.equal(addsResolved("@@ -1 +1 @@\n-Status: ready-for-agent\n+Status: resolved"), true);
  assert.equal(addsResolved("+**Status:** `resolved`"), true);
  assert.equal(addsResolved("-Status: resolved\n+Status: ready-for-agent"), false);
  assert.equal(addsResolved(" Status: resolved"), false);
  assert.equal(addsResolved(null), false);
});

const file = (filename: string, patch?: string) => ({ filename, status: "modified", additions: 1, deletions: 1, sha: "x", patch });

test("resolvedSiblings lists the spec's other tickets this commit resolved", () => {
  const dir = ".scratch/feat/issues";
  const files = [
    file(`${dir}/01-a.md`, "+Status: resolved"),
    file(`${dir}/02-b.md`, "+Status: resolved"),
    file(`${dir}/3-c.md`, "+Status: resolved"),
    file(`${dir}/04-d.md`, "+Status: ready-for-agent"),
    file(".scratch/other/issues/05-e.md", "+Status: resolved"),
    file("src/app.ts", "+Status: resolved"),
  ];
  assert.deepEqual(resolvedSiblings(files, dir, `${dir}/02-b.md`), ["01", "03"]);
});
