import assert from "node:assert/strict";
import { test } from "node:test";
import { filesInTreeOrder, flattenTree } from "../../shared/diff/tree-model.ts";
import { changesLine, changesTree, notesOf, searchTree, splitRows, ticketGroups, type ReviewFile } from "../../ui/changes.ts";
import { patchLines } from "../../ui/selection.ts";

const file = (path: string, additions = 1, deletions = 0): ReviewFile => ({ path, previousPath: null, changeKind: "modified", additions, deletions, binary: false, revision: "a" });
const rows = (roots: ReturnType<typeof changesTree>) => flattenTree(roots, new Set()).rows.map(r => `${"  ".repeat(r.depth)}${r.name}`);
const titles = [1, 2, 3, 4, 5].map(id => ({ id, title: `Ticket ${id}` }));
const group = (ticket: number | null, ...paths: string[]) => ({ ticket, repository: "team/web", files: paths.map(p => file(p)) });

test("a file that two tickets changed is listed under both and counted once", () => {
  const groups = ticketGroups([group(1, "ui/a.ts"), group(2, "ui/a.ts", "b.ts"), group(null, "docs.md")], titles);
  const files = groups.flatMap(g => g.entries);
  assert.equal(new Set(files.map(f => f.id)).size, 4);
  assert.deepEqual(rows(changesTree(groups)), ["Ticket 1", "  ui", "    a.ts", "Ticket 2", "  ui", "    a.ts", "  b.ts", "Other changes", "  docs.md"]);
  assert.equal(changesLine([...files, file("big.ts", 1200, 310)], { running: false, tail: "2 tickets" }), "4 files · +1,204 −310 · 2 tickets");
});

test("a spec with many tickets folds the rest into one row, and a filter still finds their files", () => {
  const groups = ticketGroups([1, 2, 3, 4, 5].map(id => group(id, `f${id}.ts`)), titles);
  const tree = changesTree(groups);
  assert.deepEqual(rows(tree).slice(-5), ["2 more tickets", "  Ticket 4", "    f4.ts", "  Ticket 5", "    f5.ts"]);
  assert.equal(filesInTreeOrder(tree).length, 5);
  assert.deepEqual(rows(changesTree(groups.slice(0, 4))).slice(-2), ["Ticket 4", "  f4.ts"]);
  assert.deepEqual(rows(searchTree(groups, "F5")), ["Ticket 5", "  f5.ts"]);
});

test("one ticket's changes start with their folders", () => {
  assert.deepEqual(rows(changesTree([{ key: "ticket", name: "", entries: [file("ui/a.ts"), file("b.ts")] }])), ["ui", "  a.ts", "b.ts"]);
});

test("a reviewer's note lands on the file it names, and nowhere when that is unclear", () => {
  const files = [file("web/a.ts"), file("api/a.ts"), file("web/b.ts")];
  const notes = notesOf(files, [{ path: "b.ts", line: 3, note: "Check this" }, { path: "a.ts", line: 1, note: "Which?" }, { path: "api/a.ts", line: 2, note: "Here" }]);
  assert.deepEqual([...notes], [["web/b.ts", [{ line: 3, text: "Check this" }]], ["api/a.ts", [{ line: 2, text: "Here" }]]]);
});

test("split puts a replaced line next to its replacement", () => {
  const lines = patchLines("@@ -1,4 +1,4 @@\n a\n-b\n-c\n+B\n d\n+e\n");
  assert.deepEqual(splitRows(lines), [{ left: 0, right: 0 }, { left: 1, right: 3 }, { left: 2, right: null }, { left: 4, right: 4 }, { left: null, right: 5 }]);
});
