import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { createGit, ensurePlanningTip, fastForwardSpec, fetchBranch, githubRepository, isAllowedConfigKey, originUrl, planningCommit } from "./git.ts";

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

/** A checkout cloned from `remote`, on a new local branch `dialer` with `commits` commits of its own. */
function cloneWithBranch(commits: number) {
  const remote = repo();
  const dir = mkdtempSync(join(tmpdir(), "ting-clone-"));
  sh(dir, "clone", "-q", remote, ".");
  sh(dir, "switch", "-q", "-c", "dialer");
  for (let i = 0; i < commits; i++) {
    writeFileSync(join(dir, `c${i}.txt`), `${i}\n`);
    sh(dir, "add", ".");
    sh(dir, "-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-q", "-m", `local ${i}`);
  }
  return { remote, dir };
}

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


test("planning reads only committed work on the assigned branch, leaving the checkout alone", async () => {
  const dir = repo();
  const base = sh(dir, "rev-parse", "HEAD");
  const path = join(dir, "linked");
  sh(dir, "worktree", "add", "-qb", "bb/idea", path);
  const read = () => planningCommit(path, "bb/idea", base);
  writeFileSync(join(path, "spec.md"), "# Idea");
  assert.equal(await read(), null);
  sh(path, "add", "spec.md");
  sh(path, "commit", "-qm", "plan");
  assert.deepEqual(await read(), { commit: sh(path, "rev-parse", "HEAD"), files: ["spec.md"] });
  assert.equal(sh(dir, "rev-parse", "HEAD"), base);
  sh(path, "switch", "-qc", "another");
  await assert.rejects(read, /bb\/idea/);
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

test("the held spec worktree fast-forwards only when clean and never overwrites local commits", async () => {
  const dir = repo();
  const ticket = join(tmpdir(), "ticket-" + dir.split("/").pop());
  sh(dir, "worktree", "add", "-qb", "ticket", ticket);
  writeFileSync(join(ticket, "a.txt"), "reviewed");
  sh(ticket, "commit", "-qam", "reviewed");
  const commit = sh(ticket, "rev-parse", "HEAD");
  const start = sh(dir, "rev-parse", "HEAD");
  writeFileSync(join(dir, "a.txt"), "editing");
  assert.match(await fastForwardSpec(dir, "main", commit) ?? "", /uncommitted/);
  assert.equal(sh(dir, "rev-parse", "HEAD"), start);
  assert.match(sh(dir, "diff"), /editing/);
  sh(dir, "restore", "a.txt");
  assert.equal(await fastForwardSpec(dir, "main", commit), null);
  assert.equal(sh(dir, "rev-parse", "HEAD"), commit);
  assert.equal(sh(dir, "status", "--porcelain"), "");
  sh(dir, "commit", "--allow-empty", "-qm", "planning");
  const local = sh(dir, "rev-parse", "HEAD");
  sh(ticket, "commit", "--allow-empty", "-qm", "another ticket");
  await assert.rejects(fastForwardSpec(dir, "main", sh(ticket, "rev-parse", "HEAD")));
  assert.equal(sh(dir, "rev-parse", "HEAD"), local);
});

test("planning catches up after a skipped landing without disturbing edits on a current branch", async () => {
  const { dir } = cloneWithBranch(1);
  const tip = sh(dir, "rev-parse", "HEAD");
  sh(dir, "switch", "-qc", "bb/spec", "HEAD~1");
  const before = sh(dir, "rev-parse", "HEAD");
  writeFileSync(join(dir, "a.txt"), "editing");
  await assert.rejects(ensurePlanningTip(dir, "bb/spec", tip), /uncommitted/);
  assert.equal(sh(dir, "rev-parse", "HEAD"), before);
  assert.match(sh(dir, "diff"), /editing/);
  sh(dir, "restore", "a.txt");
  await ensurePlanningTip(dir, "bb/spec", tip);
  assert.equal(sh(dir, "rev-parse", "HEAD"), tip);
  writeFileSync(join(dir, "a.txt"), "editing");
  await ensurePlanningTip(dir, "bb/spec", tip);
  assert.match(sh(dir, "diff"), /editing/);
});
