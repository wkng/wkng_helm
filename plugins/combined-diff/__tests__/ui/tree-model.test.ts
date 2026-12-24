import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allDirectoryKeys,
  buildGroupedTree,
  buildTree,
  filesInTreeOrder,
  firstFile,
  filterEntries,
  flattenTree,
  groupByArea,
  parentRowIndex,
  type TreeNode,
} from "../../ui/tree-model.ts";

type E = { path: string; previousPath: string | null };
const e = (path: string, previousPath: string | null = null): E => ({ path, previousPath });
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
  assert.deepEqual(allDirectoryKeys(roots), ["dir:a", "dir:b"]);
});

test("parentRowIndex finds the enclosing folder row", () => {
  const rows = flattenTree(buildTree([e("a/b/1.ts"), e("a/2.ts")]), new Set()).rows;
  assert.deepEqual(names(rows), ["a", "  b", "    1.ts", "  2.ts"]);
  assert.equal(parentRowIndex(rows, 2), 1);
  assert.equal(parentRowIndex(rows, 3), 0);
  assert.equal(parentRowIndex(rows, 0), null);
});

test("filter matches path, previous path and status, case-insensitively", () => {
  const entries = [e("apps/web/App.tsx"), e("docs/new.md", "docs/old.md"), e("packages/x.ts")];
  const status = (x: E) => (x.previousPath ? "R" : "M");
  assert.deepEqual(filterEntries(entries, "APP", status).map((x) => x.path), ["apps/web/App.tsx"]);
  assert.deepEqual(filterEntries(entries, "old.md", status).map((x) => x.path), ["docs/new.md"]);
  assert.equal(filterEntries(entries, "  ", status), entries);
});

test("groups files into Changes, Untracked and Committed, in that order", () => {
  const all = [e("a/committed.ts"), e("a/edited.ts"), e("new.ts"), e("b/also-committed.ts")];
  const uncommitted = new Map([
    ["a/edited.ts", { origin: "tracked" as const }],
    ["new.ts", { origin: "untracked" as const }],
  ]);
  const groups = groupByArea(all, uncommitted);
  assert.deepEqual(
    groups.map((g) => [g.area, g.entries.map((x) => x.path)]),
    [
      ["changes", ["a/edited.ts"]],
      ["untracked", ["new.ts"]],
      ["committed", ["a/committed.ts", "b/also-committed.ts"]],
    ],
  );
  assert.deepEqual(groupByArea(all, new Map()).map((g) => g.area), ["committed"]);
});

test("grouped tree nests each area's folders one level down with distinct keys", () => {
  const roots = buildGroupedTree([
    { area: "changes", entries: [e("a/x.ts")] },
    { area: "committed", entries: [e("a/y.ts"), e("a/z.ts")] },
  ]);
  assert.deepEqual(names(flattenTree(roots, new Set()).rows), ["Changes", "  a", "    x.ts", "Committed", "  a", "    y.ts", "    z.ts"]);
  assert.deepEqual(allDirectoryKeys(roots), ["group:changes", "dir:changes:a", "group:committed", "dir:committed:a"]);
  assert.deepEqual(names(flattenTree(roots, new Set(["group:changes"])).rows), ["Changes", "Committed", "  a", "    y.ts", "    z.ts"]);
  assert.deepEqual(filesInTreeOrder(roots).map((x) => x.path), ["a/x.ts", "a/y.ts", "a/z.ts"]);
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

test("group headers and folder jumps follow sorted files, even when collapsed", () => {
  const roots = buildGroupedTree([
    { area: "changes", entries: [e("z.ts"), e("src/10.ts"), e("src/2.ts")] },
    { area: "committed", entries: [e("other.ts")] },
  ]);
  const { rows } = flattenTree(roots, new Set(["group:changes"]));
  assert.deepEqual(roots.map((root) => firstFile(root)?.path), ["src/2.ts", "other.ts"]);
  assert.equal(firstFile(rows[0]), firstFile(roots[0]!.children[0]));
  assert.equal(firstFile(undefined), undefined);
});
