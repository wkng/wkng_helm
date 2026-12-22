// The code behind a ticket, read from GitHub: the PR that closes a GitHub ticket, or for a local
// tracker the commit that set the ticket's `Status: resolved` (and the PR that commit came from).
import { z } from "zod";
import { githubRest } from "./github.ts";

const changedFile = z.object({
  path: z.string(),
  previousPath: z.string().nullable(),
  status: z.string(),
  additions: z.number(),
  deletions: z.number(),
  /** Unified patch for this one file; null when GitHub leaves it out (binary or too large). */
  patch: z.string().nullable(),
  /** The file's blob at this version, so a Viewed mark lapses when the file changes. */
  blob: z.string(),
});
export type ChangedFile = z.infer<typeof changedFile>;

const pr = z.object({ number: z.number(), url: z.string(), state: z.enum(["open", "merged", "closed"]), title: z.string() });

export const ticketCode = z.object({
  sharedSpec: z.string().optional(),
  source: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("pr"), pr }),
      z.object({ kind: z.literal("commit"), sha: z.string(), url: z.string(), subject: z.string(), pr: pr.nullable() }),
    ])
    .nullable(),
  /** Why there is no code to show, when `source` is null. */
  reason: z.string().nullable(),
  /** Other tickets of the same spec that the same commit resolved, so the diff covers more than this one. */
  alsoResolves: z.array(z.string()),
  files: z.array(changedFile),
  /** True when the change has more files than we read. */
  truncated: z.boolean(),
});
export type TicketCode = z.infer<typeof ticketCode>;

type RawFile = {
  filename: string;
  previous_filename?: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
  sha: string;
};
type RawPull = { number: number; html_url: string; state: "open" | "closed"; merged_at: string | null; title: string };
type RawCommit = { sha: string; html_url: string; commit: { message: string }; files?: RawFile[] };

const toFile = (f: RawFile): ChangedFile => ({
  path: f.filename,
  previousPath: f.previous_filename ?? null,
  status: f.status,
  additions: f.additions,
  deletions: f.deletions,
  patch: f.patch ?? null,
  blob: f.sha,
});

const toPr = (p: RawPull) => ({
  number: p.number,
  url: p.html_url,
  state: p.state === "open" ? ("open" as const) : p.merged_at ? ("merged" as const) : ("closed" as const),
  title: p.title,
});

/** True when the patch adds a `Status: resolved` line. */
export function addsResolved(patch: string | null): boolean {
  return /^\+\s*\**Status:?\**:?\s*`?resolved`?\s*$/im.test(patch ?? "");
}

/** Ticket labels ("01") of the spec's issue files that this commit resolved, other than `self`. */
export function resolvedSiblings(files: readonly RawFile[], issuesDir: string, self: string): string[] {
  return files
    .filter((f) => f.filename.startsWith(`${issuesDir}/`) && f.filename !== self && addsResolved(f.patch ?? null))
    .map((f) => f.filename.slice(issuesDir.length + 1).match(/^(\d{1,3})-/)?.[1])
    .filter((n): n is string => n !== undefined)
    .map((n) => n.padStart(2, "0"))
    .sort();
}

// shortcut: 3 pages of 100 files; a bigger change shows `truncated`. Page further if reviews need it.
const MAX_PAGES = 3;
// shortcut: the 20 newest commits touching a ticket file; an older resolution is not found. Page further if that happens.
const MAX_COMMITS = 20;

export function createCodeReader(repo: string, token: string, signal: AbortSignal) {
  const request = githubRest(token, signal, `/repos/${repo}`);
  const get = <T>(path: string) => request<T>("GET", path);

  async function pagedFiles(path: string, pick: (page: unknown) => RawFile[]) {
    const files: RawFile[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const batch = pick(await get<unknown>(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`));
      files.push(...batch);
      if (batch.length < 100) return { files, truncated: false };
    }
    return { files, truncated: true };
  }

  /** The PR's state and size, in one request. */
  async function pullState(n: number) {
    const p = await get<RawPull & { changed_files: number; additions: number; deletions: number }>(`/pulls/${n}`);
    const { number, url, state } = toPr(p);
    return { pr: { number, url, state }, size: { files: p.changed_files, additions: p.additions, deletions: p.deletions } };
  }

  return {
    pullState,

    /** The PR whose head is this repository's `branch` (a merged one first, then an open one), with its state and size; null when there is none. */
    async pullForHead(branch: string) {
      const owner = repo.split("/")[0];
      // shortcut: the 30 newest PRs from one branch; a branch reused for more PRs than that may miss a merged one.
      const pulls = await get<RawPull[]>(`/pulls?state=all&head=${encodeURIComponent(`${owner}:${branch}`)}`);
      const pick = pulls.find((p) => p.merged_at) ?? pulls.find((p) => p.state === "open") ?? pulls[0];
      return pick ? pullState(pick.number) : null;
    },

    async pullRequest(number: number) {
      const [pull, { files, truncated }] = await Promise.all([
        get<RawPull>(`/pulls/${number}`),
        pagedFiles(`/pulls/${number}/files`, (p) => p as RawFile[]),
      ]);
      return { source: { kind: "pr" as const, pr: toPr(pull) }, files: files.map(toFile), truncated };
    },

    /** The newest commit on `branch` (null: the default branch) that set `ticketPath`'s status to resolved, or null if none of the recent ones did. */
    async resolvingCommit(ticketPath: string, branch: string | null) {
      const on = branch === null ? "" : `&sha=${encodeURIComponent(branch)}`;
      const commits = await get<RawCommit[]>(`/commits?path=${encodeURIComponent(ticketPath)}${on}&per_page=${MAX_COMMITS}`);
      for (const c of commits) {
        const { files, truncated } = await pagedFiles(`/commits/${c.sha}`, (p) => (p as RawCommit).files ?? []);
        const own = files.find((f) => f.filename === ticketPath);
        if (!own || !addsResolved(own.patch ?? null)) continue;
        const pulls = await get<RawPull[]>(`/commits/${c.sha}/pulls`);
        const merged = pulls.find((p) => p.merged_at) ?? pulls[0];
        return {
          source: {
            kind: "commit" as const,
            sha: c.sha,
            url: c.html_url,
            subject: c.commit.message.split("\n")[0],
            pr: merged ? toPr(merged) : null,
          },
          files: files.map(toFile),
          raw: files,
          truncated,
        };
      }
      return null;
    },
  };
}
