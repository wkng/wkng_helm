import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { createGit, isUnsafeConfigKey } from "./git.ts";

const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env }).toString();

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "foreman-git-"));
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "t@example.com");
  sh(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  sh(dir, "add", ".");
  sh(dir, "commit", "-q", "-m", "base");
  return dir;
}

const git = createGit("o/r", async () => "unused");

test("unsafe config keys", () => {
  for (const k of ["filter.x.clean", "url.https://evil/.insteadof", "http.proxy", "core.sshcommand",
    "includeif.gitdir:/x.path", "include.path", "credential.helper", "remote.origin.pushurl", "diff.x.textconv"]) {
    assert.ok(isUnsafeConfigKey(k), k);
  }
  for (const k of ["core.hookspath", "core.bare", "remote.origin.url", "remote.origin.fetch", "branch.main.merge", "user.name"]) {
    assert.ok(!isUnsafeConfigKey(k), k);
  }
});

test("refuses a worktree whose local config runs a program", async () => {
  const dir = repo();
  sh(dir, "config", "filter.x.clean", "touch pwned");
  await assert.rejects(git.isClean(dir), /unsafe git config: filter\.x\.clean/);
});

test("changedFiles lists odd names unquoted and both sides of a rename", async () => {
  const dir = repo();
  mkdirSync(join(dir, "infra"));
  writeFileSync(join(dir, "infra", "ä \"q\".tf"), "x\n");
  sh(dir, "mv", "a.txt", "b.txt");
  sh(dir, "add", ".");
  sh(dir, "commit", "-q", "-m", "change");
  const files = await git.changedFiles(dir, "HEAD~1");
  assert.deepEqual(files.sort(), ["a.txt", "b.txt", "infra/ä \"q\".tf"]);
  assert.equal(await git.isClean(dir), true);
});
