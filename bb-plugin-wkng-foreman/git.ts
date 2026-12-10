// Git operations on thread worktrees. They run on the bb server's machine.
// shortcut: assumes worktrees live on the server host (true for a single-Mac setup);
// move these into a `bb.host` entry if threads ever run on another machine.
//
// The worktrees are agent-written, so their repo config is untrusted: a key such as
// `filter.x.clean` or `url.x.insteadOf` would make git run a program or send the token
// elsewhere. Every call runs without system/global config, with the exec keys we can
// pin overridden on the command line, and refuses a repo whose local config sets any
// other key that runs programs or changes where git connects.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ForemanDeps } from "./foreman.ts";

const run = promisify(execFile);

const PINNED = [
  "-c", "core.fsmonitor=false",
  "-c", "core.hooksPath=/dev/null",
  "-c", "core.pager=cat",
  "-c", "core.quotePath=false",
];

// Matched against keys from local/worktree config (includes resolved).
const UNSAFE_KEY =
  /^(filter|diff|merge|url|http|credential|include|includeif|protocol|gpg|uploadpack|receive|transfer|submodule)\.|^core\.(sshcommand|gitproxy|askpass|editor|alternaterefscommand|attributesfile|excludesfile|worktree)$|^remote\.[^.]+\.(pushurl|proxy|receivepack|uploadpack|vcs)$/i;

export function isUnsafeConfigKey(key: string): boolean {
  return UNSAFE_KEY.test(key);
}

async function runGit(path: string, args: string[], extraEnv: Record<string, string> = {}): Promise<string> {
  const { stdout } = await run("git", ["-C", path, ...PINNED, ...args], {
    // Not process.env: no inherited GIT_* or credential helpers reach these calls.
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
      ...extraEnv,
    },
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout;
}

async function assertSafeConfig(path: string): Promise<void> {
  // Keys only: values can hold secrets and are never read.
  const out = await runGit(path, ["config", "--list", "--name-only", "--show-scope", "--includes"]);
  const unsafe = out
    .split("\n")
    .map((line) => line.split("\t"))
    .filter(([scope, key]) => (scope === "local" || scope === "worktree") && key && isUnsafeConfigKey(key))
    .map(([, key]) => key);
  if (unsafe.length) throw new Error(`refusing worktree with unsafe git config: ${[...new Set(unsafe)].join(", ")}`);
}

async function git(path: string, args: string[], extraEnv?: Record<string, string>): Promise<string> {
  await assertSafeConfig(path);
  return runGit(path, args, extraEnv);
}

export function createGit(repo: string, token: () => Promise<string>): ForemanDeps["git"] {
  return {
    async isClean(path) {
      return (await git(path, ["status", "--porcelain"])).trim() === "";
    },
    async head(path) {
      return (await git(path, ["rev-parse", "HEAD"])).trim();
    },
    async commitsAhead(path, base) {
      return Number((await git(path, ["rev-list", "--count", `${base}..HEAD`])).trim());
    },
    async changedFiles(path, base) {
      // NUL-separated and unquoted; renames split into delete + add so both paths are listed.
      const out = await git(path, ["diff", "--name-only", "-z", "--no-renames", "--no-relative", `${base}...HEAD`]);
      return out.split("\0").filter(Boolean);
    },
    async push(path, branch) {
      // The token goes in through the environment, not argv, so it never shows in `ps`.
      const basic = Buffer.from(`x-access-token:${await token()}`).toString("base64");
      // Hooks are pinned off, so the repo's pre-push guard does not run; foreman.ts refuses
      // protected branches itself.
      await git(path, ["push", `https://github.com/${repo}.git`, `HEAD:refs/heads/${branch}`], {
        GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_0: "credential.helper",
        GIT_CONFIG_VALUE_0: "",
        GIT_CONFIG_KEY_1: "http.https://github.com/.extraheader",
        GIT_CONFIG_VALUE_1: `AUTHORIZATION: basic ${basic}`,
      });
    },
  };
}
