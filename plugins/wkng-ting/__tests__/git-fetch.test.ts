import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { createGit, fetchBranch, fetchPull, pullRef } from "../git.ts";
import { repo, sh, cloneWithBranch } from "./git-repo.ts";

test("fetchBranch moves origin/<branch> to the remote's tip and returns it", async () => {
  const remote = repo();
  const dir = mkdtempSync(join(tmpdir(), "ting-clone-"));
  sh(dir, "clone", "-q", remote, ".");
  writeFileSync(join(remote, "new.txt"), "x\n");
  sh(remote, "add", ".");
  sh(remote, "commit", "-q", "-m", "newer");
  const tip = await fetchBranch(dir, remote, "unused", "main");
  assert.equal(sh(dir, "rev-parse", "refs/remotes/origin/main"), sh(remote, "rev-parse", "HEAD"));
  assert.equal(tip, sh(remote, "rev-parse", "HEAD"));
});

test("fetchPull reads a PR whose branch is gone, and leaves the checkout's branch and files alone", async () => {
  const { remote, dir } = cloneWithBranch(1);
  const before = [sh(dir, "rev-parse", "HEAD"), sh(dir, "status", "--porcelain", "--branch")];
  const commit = sh(remote, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "a PR");
  sh(remote, "update-ref", "refs/pull/7/head", commit);
  assert.equal(await fetchPull(dir, remote, "unused", 7), commit);
  assert.equal(sh(dir, "rev-parse", pullRef(7)), commit);
  assert.deepEqual([sh(dir, "rev-parse", "HEAD"), sh(dir, "status", "--porcelain", "--branch")], before);
});

test("stopped runs cannot start a fetch or push", async () => {
  const dir = repo();
  const remote = repo();
  const signal = AbortSignal.abort();
  await assert.rejects(fetchBranch(dir, remote, "unused", "main", signal), { name: "AbortError" });
  const client = createGit(remote, async () => "unused", signal);
  await assert.rejects(client.push(dir, sh(dir, "rev-parse", "HEAD"), "feature"), { name: "AbortError" });
});

test("a branch missing on the remote fails the run's fetch naming the branch, the repo and what to do", async () => {
  const { remote, dir } = cloneWithBranch(1);
  await assert.rejects(fetchBranch(dir, remote, "unused", "dialer"), { message: `dialer is not on GitHub (${remote}). Push it, then retry.` });
});

test("a fetch that fails for another reason is not reported as a missing branch, and shows no command line", async () => {
  const { dir } = cloneWithBranch(0);
  const nowhere = join(tmpdir(), "ting-no-such-remote");
  await assert.rejects(fetchBranch(dir, nowhere, "secret-token", "main"), (e: Error) => {
    assert.doesNotMatch(e.message, /not on GitHub/);
    assert.doesNotMatch(e.message, /--attr-source|secret-token|AUTHORIZATION/);
    assert.match(e.message, /^git fetch failed: /);
    return true;
  });
});
