// What a ticket, or a whole pull request, changed between saved commits. It only reads the project's
// checkout: git runs in a server-owned bare repo that borrows the checkout's objects, so the
// checkout's files, branch, index and config play no part.
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FileChange } from "./file-change.ts";
import { exitCode, FULL_HASH, runGit } from "./git.ts";

/** One run's work: the commit it started from and the last one it published. */
export type CommitRange = { base: string; tip: string };

// shortcut: larger changes are listed without their lines; load one file at a time if that hides real work.
const MAX_FILE_LINES = 5_000;
const MAX_LINES = 50_000;

const KINDS: Record<string, FileChange["changeKind"]> = { A: "added", M: "modified", D: "deleted", R: "renamed", C: "copied", T: "type_changed" };

type Objects = ReturnType<typeof objects>;

/** Runs `read` on the checkout's commits. */
async function withObjects<T>(checkout: string, read: (repo: Objects) => Promise<T>): Promise<T> {
  // Finding the folder runs no program, so the checkout's own config does not matter here.
  const shared = join((await runGit(["-C", checkout, "rev-parse", "--path-format=absolute", "--git-common-dir"])).trim(), "objects");
  const bare = await mkdtemp(join(tmpdir(), "ting-read-"));
  try {
    await runGit(["init", "--bare", "-q", bare]);
    await writeFile(join(bare, "objects", "info", "alternates"), `${shared}\n`);
    return await read(objects(bare));
  } finally {
    await rm(bare, { recursive: true, force: true, maxRetries: 3 });
  }
}

const identity = { GIT_AUTHOR_NAME: "Ting", GIT_AUTHOR_EMAIL: "ting@localhost", GIT_COMMITTER_NAME: "Ting", GIT_COMMITTER_EMAIL: "ting@localhost" };

function objects(bare: string) {
  const git = async (...args: string[]) => (await runGit(["--git-dir", bare, ...args], identity)).trim();
  const lines = async (...args: string[]) => (await git(...args)).split("\n").filter(Boolean);
  /** Whether git said yes. Exit code 1 is its no. */
  async function holds(...args: string[]) {
    try {
      await git(...args);
      return true;
    } catch (error) {
      if (exitCode(error) === 1) return false;
      throw error;
    }
  }
  const contains = (tip: string, commit: string) => holds("merge-base", "--is-ancestor", commit, tip);

  /** `baseline` with `merged` added to it, for merged work that does not build on it. */
  async function join(baseline: string, merged: string) {
    let out: string;
    try {
      out = await git("merge-tree", "--write-tree", "--no-messages", "-X", "theirs", baseline, merged);
    } catch (error) {
      // A conflict still leaves a tree. How the ticket solved it is the ticket's own work.
      if (exitCode(error) !== 1) throw error;
      out = (error as { stdout: string }).stdout;
    }
    return git("commit-tree", out.split("\n")[0]!, "-p", baseline, "-p", merged, "-m", "baseline");
  }

  return {
    git, lines, contains,
    async has(commit: string) {
      if (!FULL_HASH.test(commit)) throw new Error("Expected a full commit hash.");
      try {
        await git("cat-file", "-e", `${commit}^{commit}`);
        return true;
      } catch (error) {
        if (typeof exitCode(error) === "number") return false;
        throw error;
      }
    },
    /** The merges of other work into `range`, oldest first. What Ting can't place counts as the ticket's own: show more, never hide. */
    async mergedIn({ base, tip }: CommitRange, others: string[], trunk: ReadonlySet<string>) {
      const found: string[] = [];
      const foreign: string[] = [];
      const merges = await lines("rev-list", "--first-parent", "--merges", "--reverse", "--parents", `${base}..${tip}`);
      if (!merges.length) return found;
      // A later ticket builds on this one, so its commits say nothing about whose work was merged.
      for (const other of new Set(others)) if (!await contains(other, tip)) foreign.push(other);
      for (const [, , ...parents] of merges.map(line => line.split(" ")))
        for (const parent of parents) {
          let known = trunk.has(parent);
          for (const other of foreign) known ||= await contains(other, parent);
          if (known) found.push(parent);
        }
      return found;
    },
    /** The state to compare a ticket's last commit with: where it started, plus the other work merged into it. */
    async baseline(range: CommitRange, others: string[], trunk: ReadonlySet<string>) {
      let baseline = await git("merge-base", range.base, range.tip);
      for (const merged of await this.mergedIn({ base: baseline, tip: range.tip }, others, trunk)) {
        if (await contains(baseline, merged)) continue;
        baseline = await contains(merged, baseline) ? merged : await join(baseline, merged);
      }
      return baseline;
    },
    diff: (from: string, to: string, ignoreWhitespace: boolean) => readDiff(bare, from, to, ignoreWhitespace),
  };
}

async function readDiff(bare: string, from: string, to: string, ignoreWhitespace: boolean): Promise<FileChange[]> {
  const diff = (...args: string[]) => runGit(["--git-dir", bare, "diff", "--find-renames", "--no-ext-diff", "--no-textconv", "--no-abbrev",
    // The repository's .gitmodules can ask git to leave submodules out.
    "--ignore-submodules=none", "--submodule=short",
    ...(ignoreWhitespace ? ["--ignore-all-space"] : []), ...args]);
  const counts = new Map<string, { additions: number; deletions: number; binary: boolean }>();
  const stats = (await diff("--numstat", "-z", from, to, "--")).split("\0");
  for (let i = 0; i < stats.length - 1; i++) {
    const [added, removed, path] = stats[i]!.split("\t");
    // A renamed file's old and new name follow in fields of their own.
    const name = path || stats[i += 2]!;
    counts.set(name, { additions: Number(added) || 0, deletions: Number(removed) || 0, binary: added === "-" });
  }
  const files: (FileChange & { header: string })[] = [];
  const raw = (await diff("--raw", "-z", from, to, "--")).split("\0");
  for (let i = 0; i < raw.length - 1; i += 2) {
    const [, , before, after, status] = raw[i]!.split(" ");
    const kind = KINDS[status![0]!];
    if (!kind) throw new Error(`Unexpected change ${status}.`);
    const previousPath = kind === "renamed" || kind === "copied" ? raw[++i]! : null;
    const path = raw[i + 1]!;
    const size = counts.get(path) ?? { additions: 0, deletions: 0, binary: false };
    // Only whitespace changed in it.
    if (ignoreWhitespace && kind === "modified" && !size.binary && !size.additions && !size.deletions && before !== after) continue;
    files.push({ path, previousPath, changeKind: kind, ...size, revision: digest([before!, after!]), patches: null, header: `diff --git a/${previousPath ?? path} b/${path}` });
  }
  let left = MAX_LINES;
  const shown = files.filter(f => {
    const size = f.additions + f.deletions;
    if (size > MAX_FILE_LINES || size > left) return false;
    left -= size;
    return true;
  });
  if (shown.length) {
    const skipped = files.filter(f => !shown.includes(f)).flatMap(f => [f.path, ...(f.previousPath ? [f.previousPath] : [])]);
    const patch = await diff("--patch", from, to, "--", ":(top)", ...skipped.map(path => `:(top,exclude,literal)${path}`));
    // Every line of a file's content starts with a space, + or -, so this only matches headers. Not ^, which also matches after \r and U+2028.
    // A file that became a link has two patches with the same header: one that removes it and one that adds it.
    const patches = new Map<string, string[]>();
    for (const text of patch.split(/(?<=\n)(?=diff --git )/)) {
      const header = text.slice(0, text.indexOf("\n"));
      patches.set(header, [...patches.get(header) ?? [], text]);
    }
    for (const file of shown) file.patches = patches.get(file.header) ?? null;
  }
  return files.map(({ header: _, ...file }) => file);
}

const digest = (parts: string[]) => createHash("sha1").update(parts.join(" ")).digest("hex");

/** Several changes as one list. A file that more than one of them touched has a patch from each. */
export function combine(runs: FileChange[][]): FileChange[] {
  const files = new Map<string, FileChange>();
  for (const file of runs.flat()) {
    const seen = files.get(file.path);
    files.set(file.path, !seen ? file : {
      path: file.path, previousPath: seen.previousPath ?? file.previousPath,
      changeKind: file.changeKind === "deleted" ? "deleted" : seen.changeKind === "deleted" ? "modified" : seen.changeKind,
      additions: seen.additions + file.additions, deletions: seen.deletions + file.deletions,
      binary: seen.binary || file.binary, revision: digest([seen.revision, file.revision]),
      patches: seen.patches && file.patches && [...seen.patches, ...file.patches],
    });
  }
  return [...files.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** The commits that made up the trunk itself, so not the ones a pull request brought in. Empty while the checkout does not know the branch. */
async function trunkCommits(checkout: string, trunk: string | null, repo: Objects) {
  const tip = trunk && await refCommit(checkout, `refs/remotes/origin/${trunk}`);
  return new Set(tip ? await repo.lines("rev-list", "--first-parent", tip) : []);
}

async function refCommit(checkout: string, ref: string) {
  try {
    return (await runGit(["-C", checkout, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).trim();
  } catch (error) {
    if (exitCode(error) === 1) return null; // git's answer for a ref that does not exist
    throw error;
  }
}

export function missingCommits(checkout: string, commits: string[]): Promise<string[]> {
  return withObjects(checkout, async repo => {
    const missing: string[] = [];
    for (const commit of new Set(commits)) if (!await repo.has(commit)) missing.push(commit);
    return missing;
  });
}

/** Which of `commits` are in `head`. The checkout has them all. */
export function heldBy(checkout: string, head: string, commits: string[]): Promise<string[]> {
  return withObjects(checkout, async repo => {
    const held: string[] = [];
    for (const commit of commits) if (await repo.contains(head, commit)) held.push(commit);
    return held;
  });
}

/** Whether `commit` is in one of `commits`, of those that this repository has. */
export function isInAny(checkout: string, commit: string, commits: string[]) {
  return withObjects(checkout, async repo => {
    for (const other of commits) if (await repo.has(other) && await repo.contains(other, commit)) return true;
    return false;
  });
}

/** Whether the checkout's copy of the trunk has `commit`. The checkout has the commit itself. */
export async function trunkHolds(checkout: string, trunk: string, commit: string) {
  const tip = await refCommit(checkout, `refs/remotes/origin/${trunk}`);
  return !!tip && (await heldBy(checkout, tip, [commit])).length > 0;
}

type Options = {
  /** The other tickets' work, which must not show. */
  others: CommitRange[];
  /** The branch the pull request merges into. */
  trunk: string | null;
  ignoreWhitespace: boolean;
};

export function ticketChanges(checkout: string, { ranges, others, trunk, ignoreWhitespace }: Options & { ranges: CommitRange[] }): Promise<FileChange[]> {
  return withObjects(checkout, async repo => {
    const main = await trunkCommits(checkout, trunk, repo);
    const tips = others.map(o => o.tip);
    const runs: FileChange[][] = [];
    for (const range of ranges) runs.push(await repo.diff(await repo.baseline(range, tips, main), range.tip, ignoreWhitespace));
    return combine(runs);
  });
}

/**
 * The commit to compare a running ticket's worktree with. bb's Git plugin compares with one commit the branch contains.
 * shortcut: so work merged in from a line without the start commit (main, mostly) shows until the ticket is published.
 */
export function worktreeBase(checkout: string, { base, branch, others, trunk }: Omit<Options, "ignoreWhitespace"> & { base: string; branch: string }): Promise<string> {
  return withObjects(checkout, async repo => {
    // Worktrees share their branches with the checkout, so nothing runs in the worktree itself.
    const tip = await refCommit(checkout, `refs/heads/${branch}`);
    if (!tip) return base;
    let latest = base;
    for (const merged of await repo.mergedIn({ base, tip }, others.map(o => o.tip), await trunkCommits(checkout, trunk, repo)))
      if (await repo.contains(merged, latest)) latest = merged;
    return latest;
  });
}

/** A pull request's changes per ticket, in the order they were published. `ticket: null` holds what belongs to none of them. */
export function pullChanges(checkout: string, { head, baseCommit, earlier, tickets, trunk, ignoreWhitespace }: Omit<Options, "others"> & {
  head: string; baseCommit: string;
  /** Published commits that an earlier pull request of the spec holds. They are shown there. */
  earlier: ReadonlySet<string>;
  /** `done`: its work has reached the pull request. */
  tickets: { id: number; ranges: CommitRange[]; done: boolean }[];
}): Promise<{ ticket: number | null; files: FileChange[] }[]> {
  return withObjects(checkout, async repo => {
    const main = await trunkCommits(checkout, trunk, repo);
    const all = tickets.flatMap(t => t.ranges.map(range => ({ ...range, ticket: t.id, done: t.done })));
    const inPull: (typeof all[number] & { position: number })[] = [];
    const waiting: typeof all = [];
    for (const range of all) {
      if (earlier.has(range.tip)) continue;
      if (await repo.contains(head, range.tip)) inPull.push({ ...range, position: Number(await repo.git("rev-list", "--count", range.tip)) });
      else if (!range.done) waiting.push(range);
    }
    inPull.sort((a, b) => a.position - b.position);
    const found = new Map<number | null, FileChange[][]>();
    const add = (ticket: number | null, files: FileChange[]) => { if (files.length) found.set(ticket, [...found.get(ticket) ?? [], files]); };
    async function show(ticket: number | null, range: CommitRange, others: string[]) {
      add(ticket, await repo.diff(await repo.baseline(range, others, main), range.tip, ignoreWhitespace));
    }
    // Where the branch left the trunk. The trunk may have been merged in since.
    const own = await repo.lines("rev-list", "--first-parent", "--parents", head, `^${baseCommit}`);
    let at = own.at(-1)?.split(" ")[1] ?? head;
    const tips = all.map(r => r.tip);
    for (const range of inPull) {
      if (!await repo.contains(at, range.base)) await show(null, { base: at, tip: range.base }, tips);
      await show(range.ticket, range, all.filter(r => r.ticket !== range.ticket).map(r => r.tip));
      if (await repo.contains(range.tip, at)) at = range.tip;
    }
    if (at !== head) await show(null, { base: at, tip: head }, tips);
    for (const range of waiting) await show(range.ticket, range, all.filter(r => r.ticket !== range.ticket).map(r => r.tip));
    const rest = found.get(null);
    found.delete(null);
    return [...found, ...(rest ? [[null, rest] as const] : [])].map(([ticket, runs]) => ({ ticket, files: combine(runs) }));
  });
}
