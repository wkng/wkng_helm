import assert from "node:assert/strict";
import { test } from "node:test";
import { kindOf, sectionTree } from "./files.ts";
import { flattenTree } from "./tree-model.ts";

test("kindOf sorts tests and generated files out of source", () => {
  assert.equal(kindOf("ui/CodeView.tsx"), "source");
  assert.equal(kindOf("board.test.ts"), "tests");
  assert.equal(kindOf("apps/web/tests/login.ts"), "tests");
  assert.equal(kindOf("package-lock.json"), "generated");
  assert.equal(kindOf("plugin/dist/app.js"), "generated");
  assert.equal(kindOf("ui/__snapshots__/x.snap"), "generated");
  assert.equal(kindOf("docs/build-notes.md"), "source");
});

test("sectionTree puts each kind's folder tree under its own group row", () => {
  const groups = sectionTree([{ path: "b/z.ts" }, { path: "b/y.ts" }, { path: "a.test.ts" }, { path: "yarn.lock" }]);
  assert.deepEqual(
    flattenTree(groups, new Set()).map((r) => `${"  ".repeat(r.depth)}${r.name}`),
    ["Source", "  b", "    y.ts", "    z.ts", "Tests", "  a.test.ts", "Generated", "  yarn.lock"],
  );
  assert.deepEqual(groups.map((g) => [g.key, g.fileCount]), [["group:source", 2], ["group:tests", 1], ["group:generated", 1]]);
  assert.equal(groups[0]!.children[0]!.key, "dir:source:b");
});
