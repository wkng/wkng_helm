// Git operations on thread worktrees. They run on the bb server's machine.
// shortcut: assumes worktrees live on the server host (true for a single-Mac setup);
// move these into a `bb.host` entry if threads ever run on another machine.
//
// The worktrees are agent-written, so their repo config is untrusted: a key such as
// `filter.x.clean` or `url.x.insteadOf` would make git run a program or send the token
// elsewhere. So:
// - read-only calls run without system/global config or the server's environment, with
//   exec-capable keys pinned on the command line, attributes read from the empty tree
//   (no filter drivers), submodules ignored, and only allowlisted local config keys;
// - the push never runs in the worktree: a server-owned bare repo borrows the worktree's
//   objects (data only, through `objects/info/alternates`) and pushes the reviewed commit.
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { promisify } from "node:util";
import { foldPath, importedPaths, isAgentConfig, isTerraformState } from "./spec-rules.ts";
import type { TingDeps } from "./ting.ts";

const run = promisify(execFile);

export const FULL_HASH = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

const PINNED = [
  `--attr-source=${EMPTY_TREE}`,
  "-c", "core.fsmonitor=false",
  "-c", "core.hooksPath=/dev/null",
  "-c", "core.pager=cat",
  "-c", "core.quotePath=false",
  "-c", "submodule.recurse=false",
  "-c", "diff.ignoreSubmodules=all",
  "-c", "status.submoduleSummary=false",
];

// Local/worktree config keys a worktree may carry (includes resolved). Anything else is refused.
const SAFE_KEY =
  /^(core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|hookspath)|extensions\.(worktreeconfig|objectformat|refstorage)|remote\..+\.(url|fetch)|branch\..+\.(remote|merge|rebase)|user\.(name|email))$/is;

// Linked worktrees share tool metadata with the checkout. Hooks are pinned off,
// Ting never pulls, and pushes use a separate bare repo.
const SAFE_CHECKOUT_KEY =
  /^(branch\..+\.(bbowned|vscode-merge-base|base|hfbase|hfticket)|vp\.hooks\.(dir|prefix)|pull\.rebase|push\.autosetupremote)$/is;

export function isAllowedConfigKey(key: string): boolean {
  return SAFE_KEY.test(key) || SAFE_CHECKOUT_KEY.test(key);
}

/** A failed git call: git's own first error line, never the command line. `code` is git's exit code. */
class GitError extends Error {
  readonly code: number | string | undefined;
  readonly stderr: string;
  /** What git printed before it failed: `merge-tree` answers with exit code 1. */
  readonly stdout: string;
  constructor(subcommand: string, code: number | string | undefined, stderr: string, stdout: string) {
    const line = stderr.split("\n").find((l) => l.trim())?.trim().slice(0, 200);
    super(`git ${subcommand} failed${line ? `: ${line}` : ""}`);
    this.code = code;
    this.stderr = stderr;
    this.stdout = stdout;
  }
}

/** The git subcommand in `args`, past `-C <path>`, `--git-dir <dir>` and other options. */
function subcommand(args: string[]): string {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "-C" || args[i] === "--git-dir") i++;
    else if (!args[i]!.startsWith("-")) return args[i]!;
  }
  return "";
}

const LOCKFILES = ["package-lock.json", "pnpm-lock.yaml", "*.lock"];
/** Files that tools write, by the names they usually have. A repository can mark others with `linguist-generated`. */
const GENERATED = ["npm-shrinkwrap.json", "go.sum", "*.min.js", "*.min.css", "*.map", "*.snap", "*.generated.*", "*.gen.*", "__generated__/**", "generated/**", "dist/**"];
const without = (names: string[]) => names.map(name => `:(top,exclude,glob)**/${name}`);

export async function runGit(args: string[], extraEnv: Record<string, string> = {}, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  try {
    const { stdout } = await run("git", [...PINNED, ...args], {
      signal,
      // Not process.env: no inherited GIT_* or credential helpers reach these calls.
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_TERMINAL_PROMPT: "0",
        // A worktree's refs/replace could show these checks different content than the commit holds.
        GIT_NO_REPLACE_OBJECTS: "1",
        ...extraEnv,
      },
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout;
  } catch (error) {
    // execFile's message is the whole command line; callers and logs get git's own error instead.
    if ((error as Error).name === "AbortError") throw error;
    const { code, stderr, stdout } = error as { code?: number | string; stderr?: string; stdout?: string };
    throw new GitError(subcommand(args), code, stderr ?? "", stdout ?? "");
  }
}

/** git's exit code, for calls that answer with it. */
export const exitCode = (error: unknown) => error instanceof GitError ? error.code : undefined;

async function assertSafeConfig(path: string): Promise<void> {
  // Keys only: values can hold secrets and are never read.
  const out = await runGit(["-C", path, "config", "--list", "--name-only", "--show-scope", "--includes"]);
  const refused = out
    .split("\n")
    .map((line) => line.split("\t"))
    .filter(([scope, key]) => scope !== "command" && key && !isAllowedConfigKey(key))
    .map(([, key]) => key);
  if (refused.length) {
    throw new Error(`refusing worktree with unexpected git config: ${[...new Set(refused)].join(", ")}`);
  }
}

// shortcut: check-then-run leaves a window if a process in the worktree rewrites the config
// between the two calls; the agent thread is idle by then and the push does not use this
// config at all. Close it with server-owned clones if worker threads ever keep background jobs.
async function git(path: string, args: string[]): Promise<string> {
  await assertSafeConfig(path);
  return runGit(["-C", path, ...args]);
}

/**
 * The checkout's `origin` URL, or null when it has no `origin`. Reading one config value runs no
 * program (no hooks, filters or fsmonitor), so this skips the allowlist: a user's own checkout
 * carries keys like `credential.helper` that the worktree calls rightly refuse.
 */
export async function originUrl(repoPath: string): Promise<string | null> {
  try {
    return (await runGit(["-C", repoPath, "config", "--get", "remote.origin.url"])).trim() || null;
  } catch (e) {
    if ((e as { code?: unknown }).code === 1) return null; // git config's "key not set"
    throw e;
  }
}

/** `owner/name` of a GitHub remote URL (HTTPS or SSH), or null for any other host. */
export function githubRepository(url: string): string | null {
  return url.match(/github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/)?.[1] ?? null;
}

/** GitHub auth for one git call. Through the environment, not argv, so the token never shows in `ps`. */
function authEnv(token: string): Record<string, string> {
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  return {
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: "",
    GIT_CONFIG_KEY_1: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_1: `AUTHORIZATION: basic ${basic}`,
  };
}

/**
 * Bring `refs/remotes/origin/<branch>` in the project's checkout up to date with the remote,
 * using Ting's token: the host's own git login may not be allowed to read the repo.
 * Like push, the token is only used from a server-owned bare repo: the checkout's config is
 * shared with agent worktrees, so a key like `url.x.insteadOf` there could redirect it. The
 * checkout then fetches from that bare repo with no token, and the result is checked.
 * Returns the commit it now points at.
 */
export async function fetchBranch(repoPath: string, remoteUrl: string, token: string, branch: string, signal?: AbortSignal): Promise<string> {
  if (!/^[\w][\w./-]*$/.test(branch) || branch.includes("..")) throw new Error("fetch: unexpected branch name");
  return fetchRef(repoPath, remoteUrl, token, { from: `refs/heads/${branch}`, name: branch, to: `refs/remotes/origin/${branch}` }, signal);
}

/** Where `fetchPull` leaves a PR's latest commit in the checkout. */
export const pullRef = (number: number) => `refs/remotes/origin/ting-pull/${number}`;

/** Like `fetchBranch`, for the latest commit of a PR. GitHub keeps it after the PR's branch is deleted. */
export function fetchPull(repoPath: string, remoteUrl: string, token: string, number: number, signal?: AbortSignal): Promise<string> {
  return fetchRef(repoPath, remoteUrl, token, { from: `refs/pull/${number}/head`, name: `PR #${number}`, to: pullRef(number) }, signal);
}

async function fetchRef(repoPath: string, remoteUrl: string, token: string, { from, name, to: ref }: { from: string; name: string; to: string }, signal?: AbortSignal): Promise<string> {
  const objects = join((await git(repoPath, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).trim(), "objects");
  const bare = await mkdtemp(join(tmpdir(), "ting-fetch-"));
  try {
    await runGit(["init", "--bare", "-q", bare]);
    await writeFile(join(bare, "objects", "info", "alternates"), `${objects}\n`);
    try {
      await runGit(["--git-dir", bare, "fetch", "--quiet", "--no-tags", remoteUrl, `+${from}:refs/heads/fetched`], authEnv(token), signal);
    } catch (error) {
      // Only git's own "no such ref" means the branch is missing; auth and network failures say what they are.
      if (error instanceof GitError && /couldn't find remote ref/i.test(error.stderr)) {
        throw new Error(`${name} is not on GitHub (${githubRepository(remoteUrl) ?? remoteUrl}). Push it, then retry.`);
      }
      throw error;
    }
    const tip = (await runGit(["--git-dir", bare, "rev-parse", "--verify", "refs/heads/fetched^{commit}"])).trim();
    await git(repoPath, ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", bare, `+refs/heads/fetched:${ref}`]);
    const now = (await git(repoPath, ["rev-parse", "--verify", `${ref}^{commit}`])).trim();
    if (now !== tip) throw new Error(`fetch: ${ref} is ${now}, expected ${tip}`);
    return tip;
  } finally {
    await rm(bare, { recursive: true, force: true, maxRetries: 3 });
  }
}

// A net diff misses files added and removed in separate commits. Inspect every
// incoming commit, including merge resolutions, before review or planning publication.
async function rejectStateHistory(path: string, base: string, tip: string) {
  const paths = await git(path, [
    "log", "--format=", "--name-only", "-z", "--no-renames", "--diff-merges=first-parent",
    "--root", `${base}..${tip}`, "--",
  ]);
  if (paths.split("\0").some(isTerraformState)) throw new Error("Change touches Terraform state.");
}

export function createGit(remoteUrl: string, token: () => Promise<string>, signal?: AbortSignal): TingDeps["git"] {
  return {
    async fetchParent(path, branch, expected, base) {
      const tip = await fetchBranch(path, remoteUrl, await token(), branch, signal);
      if (tip !== expected) throw new Error("The publication branch moved again. Retry the ticket.");
      await requirePlanningDocs(path, base, tip);
    },
    requireAncestor: requirePlanningDocs,
    isAncestor,
    async isClean(path) {
      return (await git(path, ["status", "--porcelain", "--ignore-submodules=all"])).trim() === "";
    },
    async head(path) {
      return (await git(path, ["rev-parse", "--verify", "HEAD^{commit}"])).trim();
    },
    async commitsAhead(path, base) {
      return Number((await git(path, ["rev-list", "--count", `${base}..HEAD`])).trim());
    },
    async changedFiles(path, base, tip = "HEAD") {
      await rejectStateHistory(path, base, tip);
      // NUL-separated and unquoted; renames split into delete + add so both paths are listed.
      const out = await git(path, [
        "diff", "--name-only", "-z", "--no-renames", "--no-relative", "--ignore-submodules=all", `${base}...${tip}`,
      ]);
      return out.split("\0").filter(Boolean);
    },
    async changedLines(path, base, tip) {
      const out = await git(path, [
        "diff", "--numstat", "--find-renames", "--no-ext-diff", "--no-textconv", "--no-relative", "--ignore-submodules=all", `${base}...${tip}`, "--",
        ":(top)", ...without(LOCKFILES),
      ]);
      // Binary files report "-" and have no lines.
      return [...out.matchAll(/^(\d+)\t(\d+)\t/gm)].reduce((sum, m) => sum + Number(m[1]) + Number(m[2]), 0);
    },
    async unmergedAgentConfig(path, trunk, tip) {
      // The reviewer's checkout is made by bb, which would follow replacements that these calls ignore.
      if ((await git(path, ["for-each-ref", "--count=1", "refs/replace/"])).trim())
        throw new Error("The repository has git replace refs, so the reviewed files cannot be verified. Remove them and retry.");
      const base = await fetchBranch(path, remoteUrl, await token(), trunk, signal);
      const changed = await git(path, [
        "diff", "--name-only", "-z", "--no-renames", "--no-relative", "--ignore-submodules=all", `${base}...${tip}`,
      ]);
      const found = changed.split("\0").filter(isAgentConfig);
      // A merged link can load instructions from a path the name check above does not cover. New or edited links
      // are already in `found`. Compare the names macOS would open.
      const within = (path: string, parent: string) => (path + "/").startsWith(parent + "/");
      const touches = (a: string, b: string) => within(a, b) || within(b, a);
      const edited = changed.split("\0").filter(Boolean).map(foldPath);
      const tree = await git(path, ["ls-tree", "-r", "-z", "--full-tree", tip]);
      const blobs = tree.split("\0").flatMap(entry => {
        const file = /^(\d+) blob ([0-9a-f]+)\t([\s\S]+)$/.exec(entry);
        return file ? [{ link: file[1] === "120000", blob: file[2]!, name: file[3]! }] : [];
      });
      const links = blobs.filter(file => file.link);
      const isMarkdown = (name: string) => /\.md$/.test(foldPath(name));
      const pending = blobs.filter(file => !file.link && isAgentConfig(file.name) && isMarkdown(file.name)).map(file => ({ ...file, from: file.name }));
      for (const { blob, name } of links.filter(link => isAgentConfig(link.name))) {
        const destination = await git(path, ["cat-file", "blob", blob]);
        const target = posix.join(posix.dirname(name), destination).replace(/\/$/, "");
        if (posix.isAbsolute(destination) || target === ".." || target.startsWith("../")) continue; // The branch cannot edit these.
        // Imports in a linked file may resolve from the link or from its target, so check both.
        const goal = foldPath(target);
        for (const file of blobs.filter(file => !file.link && isMarkdown(file.name) && within(foldPath(file.name), goal)))
          pending.push({ ...file, from: foldPath(name) + foldPath(file.name).slice(goal.length) }, { ...file, from: file.name });
        if (isAgentConfig(target)) continue; // The name check covers it.
        // A second link on the way could lead anywhere, so do not try to follow it.
        const chained = links.some(other => other.name !== name && touches(foldPath(other.name), foldPath(target)));
        if (target === "." ? edited.length : chained || edited.some(file => touches(file, foldPath(target)))) found.push(name);
      }
      // Instruction files can also import others by path, and those can import more.
      const read = new Set<string>();
      for (const file of pending) {
        if (read.has(foldPath(file.from))) continue;
        read.add(foldPath(file.from));
        for (const target of importedPaths(file.from, await git(path, ["cat-file", "blob", file.blob]))) {
          if (edited.includes(target) || links.some(link => !isAgentConfig(link.name) && within(target, foldPath(link.name)))) found.push(target);
          const next = blobs.find(other => !other.link && foldPath(other.name) === target);
          if (next) pending.push({ ...next, from: next.name });
        }
      }
      return [...new Set(found)];
    },
    async push(path, commit, branch, expected) {
      if (!FULL_HASH.test(commit)) throw new Error("push: commit is not a full hash");
      if (!/^[\w][\w./-]*$/.test(branch) || branch.includes("..")) throw new Error("push: unexpected branch name");
      const objects = join(
        (await git(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).trim(),
        "objects",
      );
      const bare = await mkdtemp(join(tmpdir(), "ting-push-"));
      try {
        await runGit(["init", "--bare", "-q", bare]);
        await writeFile(join(bare, "objects", "info", "alternates"), `${objects}\n`);
        // Only our temporary bare repo may supply a hook. Check the advertised old
        // id in the push itself, including deletion or rewind after the REST check.
        const guard: string[] = [];
        if (expected !== undefined) {
          if (!FULL_HASH.test(expected)) throw new Error("push: invalid expected commit");
          await writeFile(join(bare, "pre-push"), `#!/bin/sh
read -r local_ref local_sha remote_ref remote_sha
if [ "$remote_sha" != "${expected}" ]; then
  echo "Remote spec branch moved. Expected ${expected}, found $remote_sha." >&2
  exit 1
fi
`, { mode: 0o700 });
          guard.push("-c", `core.hooksPath=${bare}`);
        }
        await runGit([...guard, "--git-dir", bare, "push", remoteUrl, `${commit}:refs/heads/${branch}`], authEnv(await token()), signal);
      } finally {
        await rm(bare, { recursive: true, force: true, maxRetries: 3 });
      }
    },
  };
}

/**
 * The lines added and removed by each commit made on this line of work after `base`. Merges are left out, and so is
 * what they brought in from elsewhere. So are lockfiles and generated files.
 */
export async function ownCommits(path: string, base: string, tip: string): Promise<{ commit: string; lines: number }[]> {
  if (!FULL_HASH.test(base) || !FULL_HASH.test(tip)) throw new Error("Expected two full commits.");
  // Attributes come from the reviewed commit. They only pick files here: `git` refuses a config that names a program.
  const out = await git(path, [
    `--attr-source=${tip}`, "log", "--first-parent", "--no-merges", "--format=commit %H", "--numstat", "--find-renames", "--no-ext-diff", "--no-textconv",
    "--no-relative", "--ignore-submodules=all", "--full-history", `${base}..${tip}`, "--",
    ":(top)", ...without([...LOCKFILES, ...GENERATED]), ":(top,exclude,attr:linguist-generated)*", ":(top,exclude,attr:linguist-generated=true)*",
  ]);
  return out.split(/^commit /m).slice(1).map(part => ({
    commit: part.slice(0, part.indexOf("\n")),
    // Binary files report "-" and have no lines.
    lines: [...part.matchAll(/^(\d+)\t(\d+)\t/gm)].reduce((sum, m) => sum + Number(m[1]) + Number(m[2]), 0),
  }));
}

export async function requireSpecBranch(path: string, branch: string) {
  const ref = (await git(path, ["symbolic-ref", "HEAD"])).trim();
  if (ref !== `refs/heads/${branch}`) throw new Error(`Expected spec branch ${branch}, found ${ref}`);
}

/** Pin the exact commit we inspect and push, even if the spec thread resumes. */
export async function planningCommit(path: string, branch: string, base: string) {
  await requireSpecBranch(path, branch);
  const commit = (await git(path, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`])).trim();
  if (commit === base) return null;
  await git(path, ["merge-base", "--is-ancestor", base, commit]);
  await rejectStateHistory(path, base, commit);
  const names = await git(path, ["diff", "--name-only", "-z", "--no-renames", "--diff-filter=AM", base, commit]);
  return { commit, files: names.split("\0").filter(Boolean) };
}

/** After publication, update only the assigned branch. Never stash, discard, or merge local work. */
export async function fastForwardSpec(path: string, branch: string, commit: string): Promise<string | null> {
  await requireSpecBranch(path, branch);
  if ((await git(path, ["status", "--porcelain", "--untracked-files=all"])).trim()) {
    return "Skipped worktree update because it has uncommitted edits.";
  }
  await git(path, ["merge", "--ff-only", "--no-overwrite-ignore", "--no-stat", commit]);
  return null;
}

/** A ticket may have landed while the spec thread had uncommitted edits. */
export async function ensurePlanningTip(path: string, branch: string, expected?: string | null) {
  await requireSpecBranch(path, branch);
  if (!expected) return;
  if (await isAncestor(path, expected, "HEAD")) return;
  const notice = await fastForwardSpec(path, branch, expected);
  if (notice) throw new Error(`The spec worktree is behind. Save the uncommitted edits on ${branch} and sync it before retrying.`);
}

async function isAncestor(path: string, commit: string, tip: string): Promise<boolean> {
  try {
    await git(path, ["merge-base", "--is-ancestor", commit, tip]);
    return true;
  } catch (error) {
    if (error instanceof GitError && error.code === 1) return false;
    throw error;
  }
}

export async function requirePlanningDocs(path: string, commit: string, tip: string) {
  if (!FULL_HASH.test(commit) || !FULL_HASH.test(tip)) throw new Error("Missing planning commit or spec branch tip.");
  await git(path, ["merge-base", "--is-ancestor", commit, tip]);
}

/** Only a single, clean, explicitly approved documentation commit may seed a shared spec branch. */
export async function approvedDocs(path: string, commit: string, base: string) {
  if (!FULL_HASH.test(commit) || !FULL_HASH.test(base)) throw new Error("Provide the full planning commit SHA.");
  if ((await git(path, ["rev-parse", "HEAD"])).trim() !== commit ||
      (await git(path, ["status", "--porcelain", "--untracked-files=all"])).trim())
    throw new Error("Expected a clean planning worktree at the approved commit.");
  const parents = (await git(path, ["show", "-s", "--format=%P", commit])).trim();
  if (!FULL_HASH.test(parents)) throw new Error("Expected one planning commit without merges.");
  await git(path, ["merge-base", "--is-ancestor", parents, base]);
  const raw = await git(path, ["diff-tree", "-r", "--raw", "--no-renames", "-z", parents, commit]);
  const entries = raw.split("\0");
  const files: string[] = [];
  for (let i = 0; i < entries.length - 1; i += 2) {
    const file = entries[i + 1]!;
    if (isTerraformState(file) || !/^:(000000|100644) 100644 [a-f0-9]+ [a-f0-9]+ [AM]$/.test(entries[i]!) ||
        !/^(?:GLOSSARY(?:-MAP)?\.md|docs\/adr\/[\w.-]+\.md|src\/[\w-]+\/(?:GLOSSARY\.md|docs\/adr\/[\w.-]+\.md))$/.test(file))
      throw new Error("Only regular glossary and ADR additions or edits can seed a spec PR.");
    files.push(file);
  }
  if (!files.length) throw new Error("The planning commit has no documentation changes.");
  if (parents !== base && (await git(path, ["diff", "--name-only", parents, base, "--", ...files])).trim())
    throw new Error("The base changed these documents. Reconcile and approve the changes again.");
  return files;
}
