import { PluginCliError, experimental_BbHttpError, experimental_PluginRpcRefusal, experimental_joinHostPath, type BbPluginApi } from "@get-bb/plugin-sdk";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createGitHubBoard, type Board } from "./board.ts";
import { createCodeReader, resolvedSiblings, type TicketCode } from "./code.ts";
import { parseGhAccounts, type GhAccount } from "./gh-accounts.ts";
import { pushRefusal, syncReasons, type BranchSync } from "./branch-sync.ts";
import { branchState, checkoutBranch, createGit, githubRepository, originUrl } from "./git.ts";
import { limit } from "./limit.ts";
import { branchTip, createRemoteFiles } from "./remote-files.ts";
import { createLocalBoard, type ProjectFiles } from "./local-board.ts";
import { trackerConfig, type TrackerConfig } from "./rpc.ts";
import { withRuns } from "./run-board.ts";
import type { Target } from "./run-queue.ts";
import type { RunRecord, RunTicket } from "./run-record.ts";
import type { MarkdownTicket } from "./ting.ts";

const run = promisify(execFile);

// The token comes from the user's own gh login, read fresh for each run, so there is
// no second credential to store. It is never logged or given to an agent.
async function ghToken(user: string): Promise<string> {
  try {
    const { stdout } = await run("gh", ["auth", "token", "--hostname", "github.com", "--user", user]);
    const token = stdout.trim();
    if (token) return token;
  } catch (error) {
    const reason = (error as { code?: string }).code === "ENOENT" ? "gh not found on PATH" : "gh auth token failed";
    throw new PluginCliError(`${reason} for ${user}`, { code: "not_configured", hint: `gh auth login (as ${user})` });
  }
  throw new PluginCliError(`gh has no token for ${user}`, { code: "not_configured", hint: `gh auth login (as ${user})` });
}

/** The github.com accounts gh is logged in to. */
export async function ghAccounts(): Promise<GhAccount[]> {
  try {
    const { stdout } = await run("gh", ["auth", "status", "--hostname", "github.com", "--json", "hosts"]);
    return parseGhAccounts(stdout);
  } catch (error) {
    // gh exits 1 when an account's token fails, and still prints the JSON; that account shows as not ok.
    const { code, stdout } = error as { code?: string | number; stdout?: string };
    if (code === 1 && stdout) return parseGhAccounts(stdout);
    throw new Error(code === "ENOENT" ? "gh not found on PATH" : "gh auth status failed");
  }
}

/** The gh account `gh` uses by default (no network call), or null when gh has none. */
async function activeGhUser(): Promise<string | null> {
  try {
    const { stdout } = await run("gh", ["config", "get", "-h", "github.com", "user"]);
    return stdout.trim() || null;
  } catch {
    return null; // gh missing or never logged in: the suggestion stays blank and the form asks
  }
}

export async function switchAccount(login: string) {
  if (!(await ghAccounts()).some((a) => a.login === login)) {
    throw new experimental_PluginRpcRefusal({ code: "not_found", message: `gh is not logged in as ${login}` });
  }
  await run("gh", ["auth", "switch", "--hostname", "github.com", "--user", login]);
}

/** A markdown tracker's base branch: the one its settings name, else the branch the project's checkout has checked out. */
export async function markdownBase(code: { baseBranch: string | null }, checkout: string): Promise<string> {
  return code.baseBranch ?? (await checkoutBranch(checkout));
}

type LocalTracker = Extract<TrackerConfig, { kind: "local" }>;

export type GithubProject = { project: string; name: string; tracker: Extract<TrackerConfig, { kind: "github" }> };
export type TicketKey = { project: string; spec: string; ticket: string };

export function createTrackers(
  bb: BbPluginApi,
  projectRuns: (project: string) => Promise<RunRecord[]>,
  isBusy: (project: string, ticket: RunTicket) => boolean,
) {
  // The Ting page: each bb project picks where its specs and tickets live (rpc.ts trackerConfig).
  const trackerKey = (project: string) => `tracker:${project}`;

  async function savedTracker(project: string): Promise<TrackerConfig | null> {
    const raw = await bb.storage.kv.get<unknown>(trackerKey(project));
    return raw === null || raw === undefined ? null : trackerConfig.parse(raw);
  }

  async function projectFolder(projectId: string, signal: AbortSignal) {
    const project = await bb.sdk.projects.get({ projectId, signal });
    const source = project.sources.find((src) => src.isDefault);
    if (!source) throw new Error(`project ${project.name} has no default folder`);
    return { project, hostId: source.hostId, root: source.path };
  }

  function projectFiles(folder: { hostId: string; root: string }, signal: AbortSignal): ProjectFiles {
    const inside = (relativePath: string) => {
      const path = experimental_joinHostPath({ rootPath: folder.root, relativePath });
      if (path === null) throw new Error(`${relativePath.slice(0, 100)} is outside the project`);
      return path;
    };
    const LIMIT = 5000;
    // A spec folder can hold hundreds of tickets; unbounded parallel reads exhaust bb's loopback connections.
    const read = limit(8, signal);
    return {
      async list(dir) {
        const res = await bb.sdk.files.list({ hostId: folder.hostId, path: inside(dir), limit: LIMIT, signal });
        if (res.truncated) throw new Error(`${dir} has more than ${LIMIT} files; the Ting page reads at most ${LIMIT}`);
        return res.files.map((f) => f.path);
      },
      async read(relativePath) {
        try {
          // `rootPath` is the symlink guard: bb refuses a read whose real path leaves the project
          // ("escapes read root"), and `files.list` skips symlinks. Keep it on every read.
          const res = await read(() => bb.sdk.files.read({ hostId: folder.hostId, rootPath: folder.root, path: inside(relativePath), signal }));
          if (res.contentEncoding !== "utf8") throw new Error(`${relativePath} is not a text file`);
          return res.content;
        } catch (error) {
          if (error instanceof experimental_BbHttpError && error.status === 404) return null;
          throw error;
        }
      },
      locate: (relativePath) => ({ hostId: folder.hostId, path: inside(relativePath) }),
    };
  }

  async function requireTracker(projectId: string): Promise<TrackerConfig> {
    const tracker = await savedTracker(projectId);
    if (!tracker) throw new experimental_PluginRpcRefusal({ code: "not_found", message: "Choose where this project keeps its tickets first" });
    return tracker;
  }

  async function boardFor(
    projectId: string,
    signal = AbortSignal.timeout(30_000),
  ): Promise<{ kind: TrackerConfig["kind"]; source: string; read: Board }> {
    const tracker = await requireTracker(projectId);
    if (tracker.kind === "github") {
      return { kind: "github", source: tracker.repository, read: createGitHubBoard(tracker.repository, await ghToken(tracker.githubUser), signal, tracker.githubUser) };
    }
    return { kind: "local", source: tracker.directory, read: await localBoard(projectId, tracker, signal) };
  }

  // Ticket file text by blob hash, shared by every board read.
  const blobs = new Map<string, string>();

  /**
   * A markdown tracker's files: on GitHub at its base branch (`branch`, else `markdownBase`) when it names a code
   * repository, so the board matches what the runs build on rather than the local checkout; without one, the
   * checkout is all there is.
   */
  async function trackerFiles(projectId: string, tracker: LocalTracker, signal: AbortSignal, token?: string, branch?: string): Promise<ProjectFiles> {
    const folder = await projectFolder(projectId, signal);
    const local = projectFiles(folder, signal);
    const code = tracker.code;
    if (!code) return local;
    return createRemoteFiles({
      repository: code.repository,
      token: token ?? (await ghToken(code.githubUser)),
      baseBranch: branch ?? (await markdownBase(code, folder.root)),
      signal,
      locate: local.locate,
      blobs,
    });
  }

  async function localBoard(projectId: string, tracker: LocalTracker, signal: AbortSignal, token?: string, branch?: string) {
    const local = createLocalBoard(await trackerFiles(projectId, tracker, signal, token, branch), tracker.directory);
    const runs = async () =>
      (await projectRuns(projectId)).flatMap((r) => (r.spec === null ? [] : [{ spec: r.spec, ticket: r.ticket, active: r.phase !== "done" && isBusy(projectId, r), outcome: r.outcome, branch: r.branch, resolved: r.resolvedAt !== null }]));
    return withRuns(local, runs, tracker.code ? codePulls(tracker.code, signal, token) : null);
  }

  /** PR lookups on a markdown tracker's code repository, at most 8 at once; the token is read on first use. */
  function codePulls(code: NonNullable<Extract<TrackerConfig, { kind: "local" }>["code"]>, signal: AbortSignal, token?: string) {
    let auth: Promise<string> | undefined;
    const read = limit(8, signal);
    const reader = async () => createCodeReader(code.repository, token ?? (await (auth ??= ghToken(code.githubUser))), signal);
    return {
      byNumber: (n: number) => read(async () => (await reader()).pullState(n)),
      byHead: (branch: string) => read(async () => (await reader()).pullForHead(branch)),
    };
  }

  async function ticketCodeFor(key: TicketKey, signal: AbortSignal): Promise<TicketCode> {
    const none = (reason: string) => ({ source: null, reason, alsoResolves: [], files: [], truncated: false });
    const tracker = await requireTracker(key.project);

    if (tracker.kind === "github") {
      const token = await ghToken(tracker.githubUser);
      const ticket = await createGitHubBoard(tracker.repository, token, signal, tracker.githubUser).getTicketSummary(key.ticket);
      if (!ticket.pr) return none("No PR closes this ticket yet.");
      const code = createCodeReader(tracker.repository, token, signal);
      return { ...(await code.pullRequest(ticket.pr.number)), reason: null, alsoResolves: [] };
    }

    const board = await localBoard(key.project, tracker, signal);
    const ticket = await board.getTicket(key.spec, key.ticket);
    if (!tracker.code) return none("Add this project's GitHub repository to its tracker settings to see code.");
    if (ticket.location.kind !== "local") throw new Error("a local tracker returned a GitHub ticket");
    const code = createCodeReader(tracker.code.repository, await ghToken(tracker.code.githubUser), signal);
    const found = await code.resolvingCommit(ticket.location.path);
    // Until its PR merges, a ticket Ting passed shows that PR (see run-board.ts).
    if (!found && ticket.status === "review" && ticket.pr) return { ...(await code.pullRequest(ticket.pr.number)), reason: null, alsoResolves: [] };
    if (!found) {
      return none(
        ticket.state === "closed"
          ? "None of the recent commits on GitHub set this ticket resolved."
          : "Not resolved yet. Code shows here once a commit on GitHub sets Status: resolved.",
      );
    }
    const issuesDir = ticket.location.path.slice(0, ticket.location.path.lastIndexOf("/"));
    return {
      source: found.source,
      reason: null,
      alsoResolves: resolvedSiblings(found.raw, issuesDir, ticket.location.path),
      files: found.files,
      truncated: found.truncated,
    };
  }

  type ProjectRow = { id: string; gitRemoteUrl: string | null; sources: Array<{ hostId: string; path: string; isDefault: boolean }> };

  async function suggestTracker(project: ProjectRow, signal: AbortSignal) {
    const source = project.sources.find((src) => src.isDefault);
    // bb stores gitRemoteUrl only when the project is created; the checkout's origin is current.
    const remote = source ? await originUrl(source.path) : project.gitRemoteUrl;
    const repository = (remote && githubRepository(remote)) ?? "";
    const github = { kind: "github" as const, repository, githubUser: (await activeGhUser()) ?? "", directory: ".scratch" };
    const doc = source
      ? await projectFiles({ hostId: source.hostId, root: source.path }, signal).read("docs/agents/issue-tracker.md")
      : null;
    if (!doc || !/^#.*local markdown/im.test(doc)) return github;
    const directory = doc.match(/markdown files in `([\w./-]+?)\/?`/i)?.[1] ?? ".scratch";
    return { ...github, kind: "local" as const, directory };
  }

  /** A markdown ticket as the implementer reads it, from where the board reads it. */
  async function markdownTicket(project: string, directory: string, baseBranch: string, t: RunTicket, signal: AbortSignal): Promise<MarkdownTicket> {
    if (t.spec === null) throw new Error(`markdown ticket ${t.ticket} has no spec`);
    const tracker = await requireTracker(project);
    if (tracker.kind !== "local") throw new Error(`${project} no longer keeps its tickets in markdown files`);
    // shortcut: tickets are read at the branch's tip a moment before the implementer fetches it, so a push in
    // between gives it newer code than ticket; pin both to one commit if that ever bites.
    const files = await trackerFiles(project, { ...tracker, directory }, signal, undefined, baseBranch);
    const board = createLocalBoard(files, directory);
    const [ticket, spec] = await Promise.all([board.getTicket(t.spec, t.ticket), board.getSpec(t.spec)]);
    if (ticket.location.kind !== "local" || spec.location.kind !== "local") throw new Error("a local tracker returned a GitHub ticket");
    const [text, specText] = await Promise.all([files.read(ticket.location.path), files.read(`${directory}/${t.spec}/spec.md`)]);
    if (text === null) throw new Error(`${ticket.location.path} disappeared while reading`);
    return { kind: "markdown", spec: t.spec, ticket: ticket.id, title: ticket.title, text, path: ticket.location.path, specPath: spec.location.path, specText };
  }

  /**
   * Use the same tracker and login for validation and execution. A markdown run builds on its base branch on
   * GitHub, so it is refused while the checkout has tickets or commits on that branch that GitHub lacks.
   */
  async function runContext(project: string, spec: string, signal: AbortSignal) {
    const tracker = await requireTracker(project);
    const specPr = async (board: Board, base: string) =>
      tracker.pullRequests === "spec" ? { branch: `ting/spec-${spec}`, title: (await board.getSpec(spec)).title, base } : null;
    if (tracker.kind === "github") {
      const target = await projectTarget({ project, tracker });
      const board = createGitHubBoard(target.repository, target.githubToken, signal, tracker.githubUser);
      return { target, specPr: await specPr(board, "main"), summary: board.getTicketSummary };
    }
    if (!tracker.code) {
      throw new experimental_PluginRpcRefusal({ code: "invalid", message: "Add this project's GitHub repository to its tracker settings to run tickets." });
    }
    const githubToken = await ghToken(tracker.code.githubUser);
    const sync = await localSync(project, tracker.directory, tracker.code, signal, githubToken);
    const reasons = syncReasons(sync);
    if (reasons.length) throw new experimental_PluginRpcRefusal({ code: "conflict", message: reasons.join(" ") });
    const target: Target = {
      project, repository: tracker.code.repository, githubToken, pullRequests: tracker.pullRequests,
      tracker: { kind: "markdown", directory: tracker.directory, baseBranch: sync.branch },
    };
    const board = await localBoard(project, tracker, signal, githubToken, sync.branch);
    return { target, specPr: await specPr(board, sync.branch), summary: (id: string) => board.getTicket(spec, id) };
  }

  /** The checkout's base branch against GitHub's, for a markdown tracker with a code repository. */
  async function localSync(projectId: string, directory: string, code: NonNullable<LocalTracker["code"]>, signal: AbortSignal, token: string): Promise<BranchSync> {
    const { root } = await projectFolder(projectId, signal);
    const branch = await markdownBase(code, root);
    const remote = await branchTip(code.repository, token, branch, signal);
    const local = await branchState(root, branch, remote, directory);
    return { branch, repository: code.repository, directory, onGitHub: remote !== null, ...local };
  }

  /** What the Ting page says about the base branch; null for a tracker that doesn't build on one. */
  async function branchSync(projectId: string, signal: AbortSignal): Promise<BranchSync | null> {
    const tracker = await requireTracker(projectId);
    if (tracker.kind !== "local" || !tracker.code) return null;
    return localSync(projectId, tracker.directory, tracker.code, signal, await ghToken(tracker.code.githubUser));
  }

  /**
   * Push the checkout's base branch to GitHub with Ting's token, only on a person's click; never forced.
   * `seen` is the tip the page showed: agent worktrees share the checkout's refs, so the branch may have moved.
   */
  async function pushBase(projectId: string, seen: string, signal: AbortSignal): Promise<{ branch: string; commit: string }> {
    const tracker = await requireTracker(projectId);
    if (tracker.kind !== "local" || !tracker.code) {
      throw new experimental_PluginRpcRefusal({ code: "invalid", message: "Only a markdown tracker with a GitHub repository builds on a base branch." });
    }
    const token = await ghToken(tracker.code.githubUser);
    const sync = await localSync(projectId, tracker.directory, tracker.code, signal, token);
    const refusal = pushRefusal(sync);
    if (refusal) throw new experimental_PluginRpcRefusal({ code: "conflict", message: refusal });
    if (sync.tip !== seen) {
      throw new experimental_PluginRpcRefusal({ code: "conflict", message: `${sync.branch} moved to ${sync.tip!.slice(0, 12)} since the page showed ${seen.slice(0, 12)}. Check it, then push again.` });
    }
    const { root } = await projectFolder(projectId, signal);
    await createGit(`https://github.com/${sync.repository}.git`, async () => token, signal).push(root, sync.tip!, sync.branch);
    return { branch: sync.branch, commit: sync.tip! };
  }

  /** Projects whose tickets are markdown files with a GitHub repository to build on. */
  async function markdownProjects(only?: string) {
    const projects = await bb.sdk.projects.list({ signal: AbortSignal.timeout(30_000) });
    const found: { project: string; name: string; tracker: LocalTracker }[] = [];
    for (const p of projects.filter((p) => !only || p.id === only)) {
      const tracker = await savedTracker(p.id);
      if (tracker?.kind === "local" && tracker.code) found.push({ project: p.id, name: p.name, tracker });
    }
    return found;
  }

  const issueNumber = (ticket: string) => {
    const n = Number(ticket);
    if (!Number.isInteger(n) || n < 1) throw new experimental_PluginRpcRefusal({ code: "invalid", message: `${ticket} is not a GitHub issue number` });
    return n;
  };

  /** A markdown ticket's id as its board shows it: `NN`, at least two digits. */
  const markdownTicketId = (ticket: string) => {
    if (!/^\d{1,3}$/.test(ticket)) throw new experimental_PluginRpcRefusal({ code: "invalid", message: `${ticket.slice(0, 10)} is not a markdown ticket number` });
    return String(Number(ticket)).padStart(2, "0");
  };

  /** The run a page action names: a GitHub issue by its number, a markdown ticket by its spec and number. */
  async function pageRun(project: string, spec: string, ticket: string): Promise<RunTicket> {
    const tracker = await requireTracker(project);
    return ticketRunId(tracker.kind, spec, ticket);
  }

  function ticketRunId(kind: TrackerConfig["kind"] | "markdown", spec: string, ticket: string): RunTicket {
    return kind === "github" ? { ticket: String(issueNumber(ticket)), spec: null } : { ticket: markdownTicketId(ticket), spec };
  }

  /** Projects whose tickets are GitHub issues, set up on the Ting page; just `only` when given. */
  async function githubProjects(only?: string): Promise<GithubProject[]> {
    const projects = await bb.sdk.projects.list({ signal: AbortSignal.timeout(30_000) });
    const found: GithubProject[] = [];
    for (const p of projects.filter((p) => !only || p.id === only)) {
      const tracker = await savedTracker(p.id);
      if (tracker?.kind === "github") found.push({ project: p.id, name: p.name, tracker });
    }
    if (only && !found.length) {
      throw new PluginCliError(`${only} is not a bb project set up with GitHub issues`, {
        code: "not_configured",
        hint: "Pick the project on the Ting page and choose GitHub Issues",
      });
    }
    return found;
  }

  async function projectTarget(p: Pick<GithubProject, "project" | "tracker">): Promise<Target> {
    return { project: p.project, repository: p.tracker.repository, githubToken: await ghToken(p.tracker.githubUser), pullRequests: p.tracker.pullRequests, tracker: { kind: "github" } };
  }

  return {
    trackerKey, savedTracker, requireTracker, boardFor, ticketCodeFor, suggestTracker, markdownTicket,
    runContext, pageRun, ticketRunId, githubProjects, projectTarget, branchSync, pushBase, markdownProjects,
  };
}
