import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { git, repo, sh, cloneWithBranch } from "./git-repo.ts";

test("push sends exactly the given commit from a server-owned repo", async () => {
  const dir = repo();
  const reviewed = sh(dir, "rev-parse", "HEAD");
  writeFileSync(join(dir, "late.txt"), "x\n");
  sh(dir, "add", ".");
  sh(dir, "commit", "-q", "-m", "after review");
  const remote = mkdtempSync(join(tmpdir(), "ting-remote-"));
  sh(remote, "init", "-q", "--bare");
  await git(remote).push(dir, reviewed, "ting/issue-1");
  assert.equal(sh(remote, "rev-parse", "refs/heads/ting/issue-1"), reviewed);
});

test("push rejects a non-hash commit", async () => {
  await assert.rejects(git().push(repo(), "HEAD", "b"), /not a full hash/);
});

test("the guarded push refuses a remote rewind even when git could fast-forward it", async () => {
  const { dir, remote } = cloneWithBranch(2);
  const commit = sh(dir, "rev-parse", "HEAD");
  const expected = sh(dir, "rev-parse", "HEAD~1");
  sh(remote, "branch", "spec", "main");
  await assert.rejects(git(remote).push(dir, commit, "spec", expected), /moved/);
  assert.equal(sh(remote, "rev-parse", "spec"), sh(remote, "rev-parse", "main"));
  await git(remote).push(dir, expected, "spec");
  await git(remote).push(dir, commit, "spec", expected);
  assert.equal(sh(remote, "rev-parse", "spec"), commit);
});

test("publication fetches a sibling tip and checks both histories before a guarded push", async () => {
  const dir = repo();
  const base = sh(dir, "rev-parse", "HEAD");
  const remote = join(dir, "origin.git");
  sh(dir, "init", "--bare", remote);
  sh(dir, "checkout", "-qb", "sibling");
  writeFileSync(join(dir, "sibling.txt"), "one");
  sh(dir, "add", "sibling.txt");
  sh(dir, "commit", "-qm", "sibling");
  const parent = sh(dir, "rev-parse", "HEAD");
  sh(dir, "push", remote, "HEAD:refs/heads/spec");
  sh(dir, "checkout", "-qb", "ticket", base);
  writeFileSync(join(dir, "ticket.txt"), "two");
  sh(dir, "add", "ticket.txt");
  sh(dir, "commit", "-qm", "ticket");
  const ticket = sh(dir, "rev-parse", "HEAD");
  const client = git(remote);
  await assert.rejects(client.fetchParent(dir, "spec", base, base), /moved/);
  await client.fetchParent(dir, "spec", parent, base);
  await assert.rejects(client.requireAncestor(dir, parent, ticket));
  sh(dir, "merge", "--no-edit", parent);
  const merged = sh(dir, "rev-parse", "HEAD");
  await client.requireAncestor(dir, parent, merged);
  await client.requireAncestor(dir, ticket, merged);
  assert.deepEqual(await client.changedFiles(dir, parent, merged), ["ticket.txt"]);
  await client.push(dir, merged, "spec", parent);
  assert.equal(sh(remote, "rev-parse", "spec"), merged);
});
