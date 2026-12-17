// A markdown tracker's files as they are on its base branch on GitHub, so the board doesn't depend on
// what the project's local checkout has checked out or how far behind origin it is.
import { githubRest } from "./github.ts";
import { limit } from "./limit.ts";
import type { ProjectFiles } from "./local-board.ts";

const LIMIT = 5000;

type Options = {
  repository: string;
  token: string;
  baseBranch: string;
  signal: AbortSignal;
  /** Where bb opens a file: the project's checkout. */
  locate: ProjectFiles["locate"];
  /** File text by blob hash, kept across board reads: a blob never changes. */
  blobs: Map<string, string>;
};

const isNotFound = (error: unknown) => error instanceof Error && error.message.includes(" 404 ");
const decode = (content: string) => Buffer.from(content, "base64").toString("utf8");
const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

/** The commit GitHub's `branch` of `repository` points at, or null when GitHub has no such branch. */
export async function branchTip(repository: string, token: string, branch: string, signal: AbortSignal): Promise<string | null> {
  try {
    return (await githubRest(token, signal, `/repos/${repository}`)<{ commit: { sha: string } }>("GET", `/branches/${encodePath(branch)}`)).commit.sha;
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

/** Every read is pinned to the base branch's commit at the time of this call. */
export async function createRemoteFiles({ repository, token, baseBranch: branch, signal, locate, blobs }: Options): Promise<ProjectFiles> {
  const get = <T>(path: string) => githubRest(token, signal, `/repos/${repository}`)<T>("GET", path);
  const commit = await branchTip(repository, token, branch, signal);
  if (commit === null) throw new Error(`${branch.slice(0, 100)} is not on GitHub (${repository}). Push it to read its tickets.`);
  // A spec folder can hold hundreds of tickets; unbounded parallel reads hit GitHub's secondary rate limits.
  const read = limit(8, signal);
  /** Blob hash by path, from the folders listed so far. */
  const listed = new Map<string, string>();

  return {
    async list(dir) {
      const res = await get<{ tree: { path: string; type: string; sha: string }[]; truncated: boolean }>(`/git/trees/${commit}:${encodePath(dir)}?recursive=1`);
      const files = res.tree.filter((e) => e.type === "blob");
      if (res.truncated || files.length > LIMIT) throw new Error(`${dir} has more than ${LIMIT} files; the Ting page reads at most ${LIMIT}`);
      for (const f of files) listed.set(`${dir}/${f.path}`, f.sha);
      return files.map((f) => f.path);
    },
    async read(path) {
      const sha = listed.get(path);
      if (sha) {
        // shortcut: the cache is never trimmed; ticket files are small, so bound it if a tracker holds tens of thousands.
        const cached = blobs.get(sha);
        if (cached !== undefined) return cached;
        const text = decode((await read(() => get<{ content: string }>(`/git/blobs/${sha}`))).content);
        blobs.set(sha, text);
        return text;
      }
      try {
        const file = await read(() => get<{ type: string; content?: string }>(`/contents/${encodePath(path)}?ref=${commit}`));
        if (file.type !== "file" || file.content === undefined) throw new Error(`${path} is not a file on ${branch.slice(0, 100)}`);
        return decode(file.content);
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },
    locate,
  };
}
