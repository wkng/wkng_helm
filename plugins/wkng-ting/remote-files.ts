// A markdown tracker's files as they are on its base branch on GitHub, so the board doesn't depend on
// what the project's local checkout has checked out or how far behind origin it is.
import { githubRest } from "./github.ts";
import { limit } from "./limit.ts";
import type { Board } from "./board.ts";
import type { SpecState } from "./spec-store.ts";
import { createLocalBoard, ticketNumber, type ProjectFiles } from "./local-board.ts";

const LIMIT = 5000;

type Options = {
  repository: string;
  token: string;
  /** null: the repository's default branch. */
  baseBranch: string | null;
  signal: AbortSignal;
  /** File text by blob hash, kept across board reads: a blob never changes. */
  blobs: Map<string, string>;
};

const isNotFound = (error: unknown) => error instanceof Error && error.message.includes(" 404 ");
const decode = (content: string) => Buffer.from(content, "base64").toString("utf8");
const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

/** The repository's default branch on GitHub: a markdown tracker's base branch when it names none. */
export async function defaultBranch(repository: string, token: string, signal: AbortSignal): Promise<string> {
  return (await githubRest(token, signal, `/repos/${repository}`)<{ default_branch: string }>("GET", "")).default_branch;
}

/** Every read is pinned to the base branch's commit at the time of this call. */
export async function createRemoteFiles(options: Options): Promise<ProjectFiles> {
  const { repository, token, baseBranch, signal } = options;
  const get = <T>(path: string) => githubRest(token, signal, `/repos/${repository}`)<T>("GET", path);
  const branch = baseBranch ?? (await defaultBranch(repository, token, signal));
  let commit: string;
  try {
    commit = (await get<{ commit: { sha: string } }>(`/branches/${encodePath(branch)}`)).commit.sha;
  } catch (error) {
    if (!isNotFound(error)) throw error;
    // GitHub answers 404 for a repository this account can't see too; only a visible one can lack the branch.
    try {
      await get("");
    } catch (repoError) {
      if (isNotFound(repoError)) throw new Error(`GitHub shows no repository ${repository} to this account. Check the tracker's repository and account.`);
      throw repoError;
    }
    throw new Error(`${branch.slice(0, 100)} is not on GitHub (${repository}). Push it, then retry.`);
  }
  return filesAt(options, commit, limit(8, signal));
}

function filesAt({ repository, token, signal, blobs }: Options, commit: string, read: ReturnType<typeof limit>): ProjectFiles {
  const get = <T>(path: string) => githubRest(token, signal, `/repos/${repository}`)<T>("GET", path);
  /** Blob hash by path, from the folders listed so far. */
  const listed = new Map<string, string>();

  return {
    async list(dir) {
      type Tree = { tree: { path: string; type: string; sha: string }[]; truncated: boolean };
      let res: Tree;
      try {
        res = await read(() => get<Tree>(`/git/trees/${commit}:${encodePath(dir)}?recursive=1`));
      } catch (error) {
        // The first spec may be the first file in the tracker directory.
        if (isNotFound(error)) return [];
        throw error;
      }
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
        if (file.type !== "file" || file.content === undefined) throw new Error(`${path} is not a file at ${commit}`);
        return decode(file.content);
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },
    locate: path => ({ commit, url: `https://github.com/${repository}/blob/${commit}/${encodePath(path)}` }),
  };
}

/** One board snapshot. Each managed spec owns only its folder, even on a stacked branch. */
export function createRemoteBoard(options: Options, directory: string, specs: SpecState[]): Board {
  const { token, signal, repository } = options;
  const call = githubRest(token, signal, `/repos/${repository}`);
  const read = limit(8, signal);
  const managed = new Map(specs.filter(s => s.repository.toLowerCase() === repository.toLowerCase() && s.prNumber !== null).map(s => [s.spec, s]));

  async function fromPull(s: SpecState) {
    type Pull = { state: string; head: { ref: string; sha: string; repo: { full_name: string } | null } };
    let pr: Pull;
    try {
      pr = await read(() => call<Pull>("GET", `/pulls/${s.prNumber}`));
    } catch (error) {
      if (isNotFound(error)) return;
      throw error;
    }
    if (pr.state !== "open" || pr.head.ref !== s.branch || pr.head.repo?.full_name.toLowerCase() !== repository.toLowerCase()) return;
    const files = filesAt(options, pr.head.sha, read);
    const paths = await files.list(`${directory}/${s.spec}`);
    if (!paths.some(path => path === "spec.md" || ticketNumber(path) !== null)) return;
    const board = createLocalBoard({
      ...files,
      list: async () => paths.map(path => `${s.spec}/${path}`),
    }, directory);
    return { board, threadId: s.specThreadId, slug: s.spec };
  }

  // Resolve only the requested PR on detail reads. Reuse its head when run counts need another read.
  const heads = new Map<string, ReturnType<typeof fromPull>>();
  function head(id: string) {
    const spec = managed.get(id);
    if (!spec) return;
    if (!heads.has(id)) heads.set(id, fromPull(spec));
    return heads.get(id);
  }

  let baseFiles: Promise<ProjectFiles> | undefined;
  async function base(exclude = new Set<string>()) {
    const files = await (baseFiles ??= createRemoteFiles(options));
    return createLocalBoard({
      ...files,
      async list(dir) {
        return (await files.list(dir)).filter(path => !exclude.has(path.split("/")[0]));
      },
    }, directory);
  }

  async function boards() {
    const active = (await Promise.all([...managed.keys()].map(head))).filter(s => s !== undefined);
    const other = await base(new Set(active.map(s => s.slug)));
    return [other, ...active.map(s => s.board)];
  }

  return {
    async listSpecs() { return (await Promise.all((await boards()).map(b => b.listSpecs()))).flat(); },
    async search(query) { return (await Promise.all((await boards()).map(b => b.search(query)))).flat(); },
    async getSpec(id) {
      const current = await head(id);
      if (!current) return (await base()).getSpec(id);
      return { ...await current.board.getSpec(id), specThreadId: current.threadId };
    },
    async getTicket(id, ticket) {
      const current = await head(id);
      return (current?.board ?? await base()).getTicket(id, ticket);
    },
  };
}
