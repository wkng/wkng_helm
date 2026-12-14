import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { checkoutBranch, createGit, fetchBranch, githubRepository, isAllowedConfigKey, originUrl } from "./git.ts";

const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env }).toString().trim();

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "ting-git-"));
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "t@example.com");
  sh(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  sh(dir, "add", ".");
  sh(dir, "commit", "-q", "-m", "base");
  return dir;
}

const git = (remote = "unused") => createGit(remote, async () => "unused");

test("config allowlist", () => {
  for (const k of ["core.hookspath", "core.bare", "remote.origin.url", "remote.a.b.fetch", "branch.main.merge", "branch.bb/x-thr_1.bbowned", "user.name"]) {
    assert.ok(isAllowedConfigKey(k), k);
  }
  for (const k of ["filter.x.clean", "url.https://evil/.insteadof", "http.proxy", "core.sshcommand", "include.path",
    "credential.helper", "remote.origin.pushurl", "remote.a.b.receivepack", "push.recursesubmodules", "submodule.x.update"]) {
    assert.ok(!isAllowedConfigKey(k), k);
  }
});

test("accepts shared repository metadata in a linked worktree", async () => {
  const dir = repo();
  const worktree = join(dir, "linked");
  sh(dir, "worktree", "add", "-q", "--detach", worktree);
  sh(dir, "config", "branch.main.vscode-merge-base", "origin/main");
  sh(dir, "config", "branch.wkng/bklit.base", "main");
  sh(dir, "config", "branch.feature/test.hfbase", "main");
  sh(dir, "config", "branch.feature/test.hfticket", "42");
  sh(dir, "config", "pull.rebase", "true");
  sh(dir, "config", "push.autoSetupRemote", "true");
  sh(dir, "config", "vp.hooks.dir", ".hooks");
  sh(dir, "config", "vp.hooks.prefix", "test");
  assert.equal(await git().isClean(worktree), true);

  sh(dir, "config", "branch.main.mergeOptions", "--no-ff");
  sh(dir, "config", "vp.hooks.other", "unknown");
  await assert.rejects(git().isClean(worktree), /unexpected git config: branch\.main\.mergeoptions, vp\.hooks\.other/);
});

test("refuses a worktree whose local config sets an unexpected key", async () => {
  const dir = repo();
  sh(dir, "config", "filter.x.clean", "touch pwned");
  await assert.rejects(git().isClean(dir), /unexpected git config: filter\.x\.clean/);
});

test("changedFiles lists odd names unquoted and both sides of a rename", async () => {
  const dir = repo();
  mkdirSync(join(dir, "infra"));
  writeFileSync(join(dir, "infra", "ä \"q\".tf"), "x\n");
  sh(dir, "mv", "a.txt", "b.txt");
  sh(dir, "add", ".");
  sh(dir, "commit", "-q", "-m", "change");
  const files = await git().changedFiles(dir, "HEAD~1");
  assert.deepEqual(files.sort(), ["a.txt", "b.txt", "infra/ä \"q\".tf"]);
  assert.equal(await git().isClean(dir), true);
});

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

test("githubRepository reads owner/name from HTTPS and SSH remotes, and nothing from other hosts", () => {
  assert.equal(githubRepository("https://github.com/wkng/wkng_helm.git"), "wkng/wkng_helm");
  assert.equal(githubRepository("https://github.com/wkng/wkng_helm"), "wkng/wkng_helm");
  assert.equal(githubRepository("git@github.com:K3-Cloud/cloud_ctrl.git"), "K3-Cloud/cloud_ctrl");
  assert.equal(githubRepository("https://gitlab.com/a/b.git"), null);
});

test("originUrl is the checkout's origin, or null without one", async () => {
  const dir = repo();
  assert.equal(await originUrl(dir), null);
  sh(dir, "remote", "add", "origin", "https://github.com/wkng/wkng_helm.git");
  assert.equal(await originUrl(dir), "https://github.com/wkng/wkng_helm.git");
});

test("originUrl reads a user's checkout whose config the worktree calls would refuse", async () => {
  const dir = repo();
  sh(dir, "remote", "add", "origin", "git@github.com:K3-Cloud/cloud_ctrl.git");
  sh(dir, "config", "credential.helper", "osxkeychain");
  assert.equal(await originUrl(dir), "git@github.com:K3-Cloud/cloud_ctrl.git");
});

test("stopped runs cannot start a fetch or push", async () => {
  const dir = repo();
  const remote = repo();
  const signal = AbortSignal.abort();
  await assert.rejects(fetchBranch(dir, remote, "unused", "main", signal), { name: "AbortError" });
  const client = createGit(remote, async () => "unused", signal);
  await assert.rejects(client.push(dir, sh(dir, "rev-parse", "HEAD"), "feature"), { name: "AbortError" });
});

test("the markdown base follows the checkout and rejects a branch switch or detached HEAD", async () => {
  const dir = repo();
  sh(dir, "switch", "-q", "-c", "feat/drop-agentcore");
  const base = await checkoutBranch(dir);
  assert.equal(base, "feat/drop-agentcore");
  sh(dir, "switch", "-q", "main");
  await assert.rejects(checkoutBranch(dir, base), /Switch back to feat\/drop-agentcore/);
  sh(dir, "switch", "-q", "--detach");
  await assert.rejects(checkoutBranch(dir), /detached HEAD/);
});
