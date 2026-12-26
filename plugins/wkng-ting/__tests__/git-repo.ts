import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGit } from "../git.ts";

const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
export const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env }).toString().trim();

export function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "ting-git-"));
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "t@example.com");
  sh(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  sh(dir, "add", ".");
  sh(dir, "commit", "-q", "-m", "base");
  return dir;
}

export const git = (remote = "unused") => createGit(remote, async () => "unused");

/** A repo with a skill linked into .claude/skills, pushed to `remote` as main. */
export function skillRepo() {
  const dir = repo();
  const remote = join(dir, "origin.git");
  const commit = (message: string) => {
    sh(dir, "add", "--all", "--", ".", ":!origin.git");
    sh(dir, "commit", "-qm", message);
    return sh(dir, "rev-parse", "HEAD");
  };
  mkdirSync(join(dir, ".agents/skills/audit"), { recursive: true });
  mkdirSync(join(dir, ".claude/skills"), { recursive: true });
  writeFileSync(join(dir, ".agents/skills/audit/SKILL.md"), "one");
  symlinkSync("../../.agents/skills/audit", join(dir, ".claude/skills/audit"));
  const trunk = commit("skills");
  sh(dir, "init", "-q", "--bare", remote);
  sh(dir, "push", "-q", remote, "HEAD:refs/heads/main");
  const client = git(remote);

  /** Commits links to a folder and to an absolute path on a new branch `linked`. */
  const link = () => {
    sh(dir, "checkout", "-qb", "linked", trunk);
    mkdirSync(join(dir, "docs"));
    writeFileSync(join(dir, "docs/SKILL.md"), "elsewhere");
    symlinkSync("../../docs", join(dir, ".claude/skills/other"));
    symlinkSync("/tmp/skill", join(dir, ".claude/skills/absolute"));
    return commit("link");
  };
  return { dir, remote, commit, trunk, client, link };
}

/** A checkout cloned from `remote`, on a new local branch `dialer` with `commits` commits of its own. */
export function cloneWithBranch(commits: number) {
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
