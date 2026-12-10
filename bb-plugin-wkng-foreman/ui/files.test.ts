import assert from "node:assert/strict";
import { test } from "node:test";
import { kindOf, sections } from "./files.ts";

test("kindOf sorts tests and generated files out of source", () => {
  assert.equal(kindOf("ui/CodeView.tsx"), "source");
  assert.equal(kindOf("board.test.ts"), "tests");
  assert.equal(kindOf("apps/web/tests/login.ts"), "tests");
  assert.equal(kindOf("package-lock.json"), "generated");
  assert.equal(kindOf("plugin/dist/app.js"), "generated");
  assert.equal(kindOf("ui/__snapshots__/x.snap"), "generated");
  assert.equal(kindOf("docs/build-notes.md"), "source");
});

test("sections group by kind then folder, in order", () => {
  const got = sections([{ path: "b/z.ts" }, { path: "a.test.ts" }, { path: "b/a.ts" }, { path: "root.ts" }, { path: "yarn.lock" }]);
  assert.deepEqual(
    got.map((s) => [s.kind, s.count, s.folders.map((f) => [f.dir, f.files.map((x) => x.path)])]),
    [
      ["source", 3, [["", ["root.ts"]], ["b/", ["b/a.ts", "b/z.ts"]]]],
      ["tests", 1, [["", ["a.test.ts"]]]],
      ["generated", 1, [["", ["yarn.lock"]]]],
    ],
  );
});
