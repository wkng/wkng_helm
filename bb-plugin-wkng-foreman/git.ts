// Git operations on thread worktrees. They run on the bb server's machine.
// shortcut: assumes worktrees live on the server host (true for a single-Mac setup);
// move these into a `bb.host` entry if threads ever run on another machine.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ForemanDeps } from "./foreman.ts";

const run = promisify(execFile);

async function git(path: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await run("git", ["-C", path, ...args], {
    env: { ...process.env, ...env },
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout.trim();
}

export function createGit(repo: string, token: () => Promise<string>): ForemanDeps["git"] {
  return {
    async isClean(path) {
      return (await git(path, ["status", "--porcelain"])) === "";
    },
    head(path) {
      return git(path, ["rev-parse", "HEAD"]);
    },
    async commitsAhead(path, base) {
      return Number(await git(path, ["rev-list", "--count", `${base}..HEAD`]));
    },
    async changedFiles(path, base) {
      const out = await git(path, ["diff", "--name-only", `${base}...HEAD`]);
      return out ? out.split("\n") : [];
    },
    async push(path, branch) {
      // The token goes in through the environment, not argv, so it never shows in `ps`.
      const basic = Buffer.from(`x-access-token:${await token()}`).toString("base64");
      // Hooks off: an agent-written hook must never run with the token in its environment.
      // foreman.ts already refuses protected branches, so the repo's pre-push guard adds nothing here.
      await git(
        path,
        [
          "-c", "core.hooksPath=/dev/null",
          "-c", "core.fsmonitor=false",
          "push",
          `https://github.com/${repo}.git`,
          `HEAD:refs/heads/${branch}`,
        ],
        {
          GIT_TERMINAL_PROMPT: "0",
          GIT_CONFIG_COUNT: "2",
          GIT_CONFIG_KEY_0: "credential.helper",
          GIT_CONFIG_VALUE_0: "",
          GIT_CONFIG_KEY_1: "http.https://github.com/.extraheader",
          GIT_CONFIG_VALUE_1: `AUTHORIZATION: basic ${basic}`,
        },
      );
    },
  };
}
