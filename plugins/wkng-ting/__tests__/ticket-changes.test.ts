import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { missingCommits, pullChanges, ticketChanges, worktreeBase } from "../ticket-changes.ts";
import type { FileChange } from "../file-change.ts";
import { fetchPull } from "../git.ts";
import { repo, sh } from "./git-repo.ts";

/** A checkout on main, and commits made in worktrees next to it, as Ting's builders do. */
function project(t: TestContext) {
  const dir = repo();
  sh(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  const trees: string[] = [];
  t.after(() => [dir, ...trees].forEach(path => rmSync(path, { recursive: true, force: true })));
  return {
    dir, main: sh(dir, "rev-parse", "HEAD"),
    /** A builder's worktree that starts from `from`. */
    worktree(branch: string, from: string) {
      const path = mkdtempSync(join(tmpdir(), "ting-work-"));
      trees.push(path);
      sh(dir, "worktree", "add", "-q", "-b", branch, path, from);
      return {
        path, head: () => sh(path, "rev-parse", "HEAD"),
        commit(files: Record<string, string>) {
          for (const [name, text] of Object.entries(files)) writeFileSync(join(path, name), text);
          sh(path, "add", ".");
          sh(path, "commit", "-q", "-m", Object.keys(files).join(" ") || "work");
          return this.head();
        },
        merge(commit: string) { sh(path, "merge", "-q", "--no-ff", "--no-edit", commit); return this.head(); },
        remove: () => sh(dir, "worktree", "remove", "--force", path),
      };
    },
    state: () => [sh(dir, "rev-parse", "HEAD"), sh(dir, "symbolic-ref", "HEAD"), sh(dir, "status", "--porcelain", "--branch"), sh(dir, "ls-files", "--stage"), sh(dir, "diff")],
  };
}
const paths = (files: FileChange[]) => files.map(f => f.path);
const options = { others: [], trunk: "main", ignoreWhitespace: false };

test("two tickets in one pull request each show only their own files, after their worktrees are gone", async t => {
  const p = project(t);
  const one = p.worktree("one", p.main);
  const first = one.commit({ "one.ts": "1\n", "a.txt": "a\nb\n" });
  const two = p.worktree("two", first);
  const second = two.commit({ "two.ts": "2\n" });
  one.remove();
  two.remove();
  // The user's own work in the checkout.
  writeFileSync(join(p.dir, "a.txt"), "mine\n");
  writeFileSync(join(p.dir, "staged.ts"), "mine\n");
  sh(p.dir, "add", "staged.ts");
  const before = p.state();

  const [a, b] = [{ base: p.main, tip: first }, { base: first, tip: second }];
  const shown = await ticketChanges(p.dir, { ...options, ranges: [a], others: [b] });
  assert.deepEqual(shown.map(f => [f.path, f.changeKind, f.additions, f.deletions]), [["a.txt", "modified", 1, 0], ["one.ts", "added", 1, 0]]);
  assert.match(shown[0]!.patches![0]!, /^diff --git a\/a\.txt b\/a\.txt\n[\s\S]*\n\+b\n$/);
  assert.deepEqual(paths(await ticketChanges(p.dir, { ...options, ranges: [b], others: [a] })), ["two.ts"]);
  assert.deepEqual(p.state(), before);
});

test("a ticket with other work merged into it shows only its own", async t => {
  const p = project(t);
  const one = p.worktree("one", p.main).commit({ "one.ts": "1\n" });
  const trunk = p.worktree("trunk", p.main).commit({ "main.ts": "m\n", "a.txt": "main\n" });
  sh(p.dir, "update-ref", "refs/remotes/origin/main", trunk);
  const two = p.worktree("two", p.main);
  two.commit({ "two.ts": "2\n" });
  two.merge(one);
  two.commit({ "three.ts": "3\n" });
  const tip = two.merge(trunk);
  const shown = await ticketChanges(p.dir, { ...options, ranges: [{ base: p.main, tip }], others: [{ base: p.main, tip: one }] });
  assert.deepEqual(paths(shown), ["three.ts", "two.ts"]);
});

test("a merge of the ticket's own side work still shows", async t => {
  const p = project(t);
  const side = p.worktree("side", p.main).commit({ "side.ts": "1\n" });
  const work = p.worktree("work", p.main);
  work.commit({ "work.ts": "1\n" });
  const tip = work.merge(side);
  assert.deepEqual(paths(await ticketChanges(p.dir, { ...options, ranges: [{ base: p.main, tip }] })), ["side.ts", "work.ts"]);
});

test("a running ticket is compared with the latest merged work, not the commit it started from", async t => {
  const p = project(t);
  const one = p.worktree("one", p.main).commit({ "one.ts": "1\n" });
  const two = p.worktree("two", p.main);
  two.commit({ "two.ts": "2\n" });
  const at = (others: { base: string; tip: string }[]) => worktreeBase(p.dir, { base: p.main, branch: "two", others, trunk: "main" });
  assert.equal(await at([]), p.main);
  two.merge(one);
  assert.equal(await at([{ base: p.main, tip: one }]), one);
  assert.equal(await at([]), p.main);
});

test("a ticket that was sent back shows both of its runs", async t => {
  const p = project(t);
  const spec = p.worktree("spec", p.main);
  const one = spec.commit({ "one.ts": "1\n" });
  const two = spec.commit({ "two.ts": "2\n" });
  const again = spec.commit({ "one.ts": "1\n1b\n", "fix.ts": "f\n" });
  const shown = await ticketChanges(p.dir, { ...options, ranges: [{ base: p.main, tip: one }, { base: two, tip: again }], others: [{ base: one, tip: two }] });
  assert.deepEqual(shown.map(f => [f.path, f.changeKind, f.additions, f.patches!.length]), [["fix.ts", "added", 1, 1], ["one.ts", "added", 2, 2]]);
});

test("renames, binary files, odd names and whitespace read as in Combined Diff", async t => {
  const p = project(t);
  const work = p.worktree("work", p.main);
  const base = work.commit({ "old name.ts": "one\ntwo\nthree\nfour\n", "space.ts": "a\n" });
  sh(work.path, "mv", "old name.ts", "nytt på.ts");
  const tip = work.commit({ "space.ts": "  a\n", "logo.bin": "\0\u0001" });
  const read = (ignoreWhitespace: boolean) => ticketChanges(p.dir, { ...options, ignoreWhitespace, ranges: [{ base, tip }] });
  assert.deepEqual((await read(false)).map(f => [f.path, f.previousPath, f.changeKind, f.binary]),
    [["logo.bin", null, "added", true], ["nytt på.ts", "old name.ts", "renamed", false], ["space.ts", null, "modified", false]]);
  assert.deepEqual(paths(await read(true)), ["logo.bin", "nytt på.ts"]);
});

test("a very large file is listed without its lines", async t => {
  const p = project(t);
  const tip = p.worktree("work", p.main).commit({ "big.txt": "x\n".repeat(6000), "small.txt": "x\n" });
  const shown = await ticketChanges(p.dir, { ...options, ranges: [{ base: p.main, tip }] });
  assert.deepEqual(shown.map(f => [f.path, f.additions, f.patches === null]), [["big.txt", 6000, true], ["small.txt", 1, false]]);
});

test("commits missing from the checkout are fetched from the pull request, and the checkout stays as it was", async t => {
  const remote = project(t);
  const dir = mkdtempSync(join(tmpdir(), "ting-clone-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  sh(dir, "clone", "-q", remote.dir, ".");
  const tip = remote.worktree("work", remote.main).commit({ "new.ts": "1\n" });
  sh(remote.dir, "update-ref", "refs/pull/7/head", tip);
  const state = () => [sh(dir, "rev-parse", "HEAD"), sh(dir, "status", "--porcelain", "--branch"), sh(dir, "ls-files", "--stage")];
  const before = state();
  assert.deepEqual(await missingCommits(dir, [remote.main, tip]), [tip]);
  await fetchPull(dir, remote.dir, "unused", 7);
  assert.deepEqual(await missingCommits(dir, [remote.main, tip]), []);
  assert.deepEqual(paths(await ticketChanges(dir, { ...options, ranges: [{ base: remote.main, tip }] })), ["new.ts"]);
  assert.deepEqual(state(), before);
});

test("a pull request shows every change once: per ticket, and the rest as other changes", async t => {
  const p = project(t);
  const spec = p.worktree("spec", p.main);
  const docs = spec.commit({ "GLOSSARY.md": "g\n" });
  const one = spec.commit({ "one.ts": "1\n" });
  // Ticket 2 started before ticket 1 was published, and took it in before its own pull.
  const work = p.worktree("work", docs);
  work.commit({ "two.ts": "2\n" });
  const two = work.merge(one);
  sh(spec.path, "merge", "-q", "--ff-only", two);
  // A person's commit, and main merged in.
  spec.commit({ "manual.ts": "m\n" });
  const trunk = p.worktree("trunk", p.main).commit({ "main.ts": "m\n" });
  sh(p.dir, "update-ref", "refs/remotes/origin/main", trunk);
  const head = spec.merge(trunk);
  const groups = await pullChanges(p.dir, { earlier: new Set(), head, baseCommit: trunk, trunk: "main", ignoreWhitespace: false, tickets: [
    { id: 2, ranges: [{ base: one, tip: two }], done: true }, { id: 1, ranges: [{ base: docs, tip: one }], done: true },
  ] });
  assert.deepEqual(groups.map(g => [g.ticket, paths(g.files)]), [[1, ["one.ts"]], [2, ["two.ts"]], [null, ["GLOSSARY.md", "manual.ts"]]]);
});

test("a pull request whose history was rewritten shows everything as other changes", async t => {
  const p = project(t);
  const old = p.worktree("old", p.main).commit({ "one.ts": "1\n" });
  const head = p.worktree("new", p.main).commit({ "one.ts": "1\n", "two.ts": "2\n" });
  const groups = await pullChanges(p.dir, { earlier: new Set(), head, baseCommit: p.main, trunk: "main", ignoreWhitespace: false, tickets: [{ id: 1, ranges: [{ base: p.main, tip: old }], done: true }] });
  assert.deepEqual(groups.map(g => [g.ticket, paths(g.files)]), [[null, ["one.ts", "two.ts"]]]);
});

test("a file's own text can't pass for another file's changes", async t => {
  const p = project(t);
  const fake = "diff --git a/a.txt b/a.txt";
  const tip = p.worktree("one", p.main).commit({ "a.txt": "a\nreal\n", "z.txt": ["\r", "\u2028", "\u2029"].map(end => `x${end}${fake}\n`).join("") });
  const shown = await ticketChanges(p.dir, { ...options, ranges: [{ base: p.main, tip }] });
  assert.deepEqual(shown.map(f => [f.path, f.patches!.length]), [["a.txt", 1], ["z.txt", 1]]);
  assert.match(shown[0]!.patches![0]!, /\n\+real\n$/);
  assert.equal(shown[1]!.patches![0]!.split(fake).length, 4);
});

test("a file replaced by a link shows both what went and what came", async t => {
  const p = project(t);
  const work = p.worktree("one", p.main);
  rmSync(join(work.path, "a.txt"));
  symlinkSync("elsewhere", join(work.path, "a.txt"));
  const [file] = await ticketChanges(p.dir, { ...options, ranges: [{ base: p.main, tip: work.commit({}) }] });
  assert.equal(file!.changeKind, "type_changed");
  assert.match(file!.patches![0]!, /\n-a\n/);
  assert.match(file!.patches![1]!, /\n\+elsewhere\n/);
});

test("a submodule's new commit shows, also when the repository asks git to ignore it", async t => {
  const p = project(t);
  const work = p.worktree("one", p.main);
  const link = (commit: string) => {
    sh(work.path, "update-index", "--add", "--cacheinfo", `160000,${commit},lib`);
    sh(work.path, "commit", "-q", "-m", "lib");
    return work.head();
  };
  work.commit({ ".gitmodules": '[submodule "lib"]\n\tpath = lib\n\turl = ./lib\n\tignore = all\n' });
  const base = link("1".repeat(40));
  const [file, ...rest] = await ticketChanges(p.dir, { ...options, ranges: [{ base, tip: link("2".repeat(40)) }] });
  assert.deepEqual([file!.path, rest.length], ["lib", 0]);
  assert.match(file!.patches![0]!, /\n-Subproject commit 1+\n\+Subproject commit 2+\n$/);
});
