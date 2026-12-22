// Tests copied with ui/tree-model.ts from bb-plugin-combined-diff.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ancestorKeys, buildTree, filesInTreeOrder, flattenTree, parentRowIndex, type TreeNode } from "../../ui/tree-model.ts";

type E = { path: string };
const e = (path: string): E => ({ path });
const names = (rows: TreeNode<E>[]) => rows.map((r) => `${"  ".repeat(r.depth)}${r.name}`);

test("compacts single-child folder chains onto one row", () => {
  const roots = buildTree([e("apps/server/src/a.ts"), e("apps/server/src/b.ts")]);
  assert.deepEqual(names(flattenTree(roots, new Set()).rows), ["apps/server/src", "  a.ts", "  b.ts"]);
  assert.equal(roots[0]!.key, "dir:apps/server/src");
});

test("stops compacting at a folder that also holds files", () => {
  const roots = buildTree([e("a/x.ts"), e("a/b/c/y.ts")]);
  assert.deepEqual(names(flattenTree(roots, new Set()).rows), ["a", "  b/c", "    y.ts", "  x.ts"]);
});

test("sorts folders before files, numerically", () => {
  const roots = buildTree([e("z.ts"), e("f10/a.ts"), e("f2/a.ts"), e("f2/b.ts"), e("f10/b.ts"), e("a.ts")]);
  assert.deepEqual(
    flattenTree(roots, new Set()).rows.filter((r) => r.depth === 0).map((r) => r.name),
    ["f2", "f10", "a.ts", "z.ts"],
  );
  assert.deepEqual(
    filesInTreeOrder(roots).map((x) => x.path),
    ["f2/a.ts", "f2/b.ts", "f10/a.ts", "f10/b.ts", "a.ts", "z.ts"],
  );
});

test("collapsed folders hide their children and keep file counts", () => {
  const roots = buildTree([e("a/1.ts"), e("a/2.ts"), e("b/3.ts"), e("b/4.ts")]);
  const { rows, positions } = flattenTree(roots, new Set(["dir:a"]));
  assert.deepEqual(names(rows), ["a", "b", "  3.ts", "  4.ts"]);
  assert.deepEqual(positions.map((p) => p.position), [1, 2, 1, 2]);
  assert.equal(rows[0]!.type === "directory" && rows[0]!.fileCount, 2);
});

test("parentRowIndex finds the enclosing folder row", () => {
  const rows = flattenTree(buildTree([e("a/b/1.ts"), e("a/2.ts")]), new Set()).rows;
  assert.deepEqual(names(rows), ["a", "  b", "    1.ts", "  2.ts"]);
  assert.equal(parentRowIndex(rows, 2), 1);
  assert.equal(parentRowIndex(rows, 3), 0);
  assert.equal(parentRowIndex(rows, 0), null);
});

test("numbers each row among its siblings, skipping collapsed children", () => {
  const roots = buildTree([e("a/x.ts"), e("a/y.ts"), e("b.ts")]);
  const { rows, positions } = flattenTree(roots, new Set());
  assert.deepEqual(names(rows), ["a", "  x.ts", "  y.ts", "b.ts"]);
  assert.deepEqual(positions, [
    { position: 1, size: 2 },
    { position: 1, size: 2 },
    { position: 2, size: 2 },
    { position: 2, size: 2 },
  ]);
});

test("ancestorKeys names every folder above a file, not its siblings", () => {
  const roots = buildTree([e("a/b/c/1.ts"), e("a/x.ts"), e("ab/2.ts")]);
  assert.deepEqual(ancestorKeys(roots, "a/b/c/1.ts"), ["dir:a", "dir:a/b/c"]);
  assert.deepEqual(ancestorKeys(roots, "ab/2.ts"), ["dir:ab"]);
});
