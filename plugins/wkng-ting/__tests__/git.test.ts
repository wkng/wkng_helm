import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { githubRepository, isAllowedConfigKey, originUrl, ownCommits } from "../git.ts";
import { git, repo, sh } from "./git-repo.ts";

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

test("changedLines counts edits, and leaves out lockfiles, binaries and the lines of a moved file", async () => {
  const dir = repo();
  mkdirSync(join(dir, "app"));
  writeFileSync(join(dir, "app/old.ts"), "one\ntwo\nthree\nfour\n");
  sh(dir, "add", ".");
  sh(dir, "commit", "-q", "-m", "app");
  const base = sh(dir, "rev-parse", "HEAD");
  sh(dir, "mv", "app/old.ts", "app/new.ts");
  writeFileSync(join(dir, "a.txt"), "b\nc\n");
  writeFileSync(join(dir, "package-lock.json"), "1\n2\n");
  writeFileSync(join(dir, "app/pnpm-lock.yaml"), "1\n2\n");
  writeFileSync(join(dir, "app/logo.png"), Buffer.from([0, 1, 2, 0]));
  sh(dir, "add", ".");
  sh(dir, "commit", "-q", "-m", "change");
  assert.equal(await git().changedLines(dir, base, sh(dir, "rev-parse", "HEAD")), 3);
});

test("ownCommits counts a ticket's own commits, without merged work, lockfiles and generated files", async () => {
  const dir = repo();
  const commit = (files: Record<string, string>, message: string) => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(dir, name, ".."), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    sh(dir, "add", ".");
    sh(dir, "commit", "-q", "-m", message);
    return sh(dir, "rev-parse", "HEAD");
  };
  const base = sh(dir, "rev-parse", "HEAD");
  sh(dir, "switch", "-qc", "other");
  commit({ "other.ts": "1\n2\n3\n4\n5\n" }, "another ticket");
  sh(dir, "switch", "-qc", "ticket", base);
  const first = commit({ "a.txt": "b\n", ".gitattributes": "api.ts linguist-generated\nweb.ts linguist-generated=true\n",
    "api.ts": "1\n", "web.ts": "1\n", "package-lock.json": "1\n", "app/yarn.lock": "1\n", "app/dist/out.js": "1\n", "app/x.generated.ts": "1\n" }, "build");
  sh(dir, "merge", "-q", "--no-edit", "other");
  const fix = commit({ "a.txt": "b\nc\n" }, "fix");
  assert.deepEqual(await ownCommits(dir, base, fix), [{ commit: fix, lines: 1 }, { commit: first, lines: 4 }]);
  await assert.rejects(ownCommits(dir, base, "f".repeat(40)));
});

test("isAncestor tells a dropped commit from a kept one, and reports an unknown commit as an error", async () => {
  const dir = repo();
  const first = sh(dir, "rev-parse", "HEAD");
  sh(dir, "commit", "-q", "--allow-empty", "-m", "reviewed");
  const reviewed = sh(dir, "rev-parse", "HEAD");
  sh(dir, "reset", "-q", "--hard", first);
  sh(dir, "commit", "-q", "--allow-empty", "-m", "rewritten");
  const tip = sh(dir, "rev-parse", "HEAD");
  assert.equal(await git().isAncestor(dir, first, tip), true);
  assert.equal(await git().isAncestor(dir, reviewed, tip), false);
  await assert.rejects(git().isAncestor(dir, "f".repeat(40), tip), /merge-base/);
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
