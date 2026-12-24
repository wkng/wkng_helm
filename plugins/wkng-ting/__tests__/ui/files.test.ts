import assert from "node:assert/strict";
import { test } from "node:test";
import { kindOf, lookTarget, sectionTree } from "../../ui/files.ts";
import { flattenTree } from "../../ui/tree-model.ts";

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
    flattenTree(groups, new Set()).rows.map((r) => `${"  ".repeat(r.depth)}${r.name}`),
    ["Source", "  b", "    y.ts", "    z.ts", "Tests", "  a.test.ts", "Generated", "  yarn.lock"],
  );
  assert.deepEqual(groups.map((g) => [g.key, g.fileCount]), [["group:source", 2], ["group:tests", 1], ["group:generated", 1]]);
  assert.equal(groups[0]!.children[0]!.key, "dir:source:b");
});

test("sectionTree lists flagged files first, by name in the reviewer's order, and leaves them out of their kind", () => {
  const groups = sectionTree([{ path: "ui/a.ts" }, { path: "ui/b.ts" }, { path: "c.test.ts" }, { path: "yarn.lock" }], ["c.test.ts", "ui/b.ts"]);
  assert.deepEqual(
    flattenTree(groups, new Set()).rows.map((r) => `${"  ".repeat(r.depth)}${r.name}`),
    ["Flagged", "  c.test.ts", "  b.ts", "Source", "  ui", "    a.ts", "Generated", "  yarn.lock"],
  );
  assert.deepEqual(groups.map((g) => [g.key, g.fileCount]), [["group:flagged", 2], ["group:source", 1], ["group:generated", 1]]);
});

test("lookTarget finds the changed file a reviewer named, from the repo root or by a unique tail", () => {
  const paths = ["bb-plugin-wkng-ting/git.ts", "a/server.ts", "b/server.ts"];
  assert.equal(lookTarget(paths, "bb-plugin-wkng-ting/git.ts"), "bb-plugin-wkng-ting/git.ts");
  assert.equal(lookTarget(paths, "git.ts"), "bb-plugin-wkng-ting/git.ts");
  assert.equal(lookTarget(paths, "server.ts"), null);
  assert.equal(lookTarget(paths, "nope.ts"), null);
});
