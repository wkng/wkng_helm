import assert from "node:assert/strict";
import { test } from "node:test";
import { pushRefusal, pushable, syncReasons, type BranchSync } from "./branch-sync.ts";

const inSync: BranchSync = { branch: "dialer", repository: "Notyfile-AB/Notyfile-mono", directory: ".scratch", onGitHub: true, tip: "a".repeat(40), ahead: 0, behind: false, uncommitted: 0 };

test("a branch missing on GitHub turns Implement off, naming the branch and the repo, and Push can publish it", () => {
  const s = { ...inSync, onGitHub: false };
  assert.deepEqual(syncReasons(s), ["dialer is not on GitHub (Notyfile-AB/Notyfile-mono). Push it to run tickets."]);
  assert.equal(pushable(s), true);
  assert.equal(pushRefusal(s), null);
});

test("a checkout ahead of GitHub turns Implement off with the count", () => {
  assert.deepEqual(syncReasons({ ...inSync, ahead: 125 }), ["This checkout's dialer is 125 commits ahead of GitHub. Push it to run tickets."]);
  assert.match(syncReasons({ ...inSync, ahead: 1 })[0]!, /is 1 commit ahead/);
});

test("uncommitted ticket or spec files turn Implement off, and Push alone can't fix that", () => {
  const s = { ...inSync, uncommitted: 2 };
  assert.deepEqual(syncReasons(s), ["2 ticket or spec files under .scratch have uncommitted changes. Commit and push them to run tickets."]);
  assert.equal(pushable(s), false);
});

test("a checkout GitHub already has everything of runs, even when GitHub is ahead", () => {
  assert.deepEqual(syncReasons(inSync), []);
  assert.deepEqual(syncReasons({ ...inSync, behind: true }), []);
});

test("Push refuses a protected branch", () => {
  for (const branch of ["main", "master"]) assert.match(pushRefusal({ ...inSync, branch, ahead: 3 })!, new RegExp(`never pushes ${branch}`));
});

test("Push refuses when GitHub's branch has commits the checkout lacks: no force push", () => {
  assert.match(pushRefusal({ ...inSync, ahead: 2, behind: true })!, /has commits this checkout lacks/);
});
