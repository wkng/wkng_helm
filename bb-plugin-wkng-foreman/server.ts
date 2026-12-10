// bb-plugin-wkng-foreman — turns `afk` GitHub issues into reviewed PRs.
// The control flow lives in foreman.ts; this file wires it to bb, GitHub and git.
import {
  PluginCliError,
  cliCommand,
  defineCli,
  experimental_BbHttpError,
  experimental_PluginRpcRefusal,
  experimental_joinHostPath,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { MAX_ISSUES_CAP, runForeman, selectIssues, type ForemanDeps } from "./foreman.ts";
import { createGitHubBoard, type Board } from "./board.ts";
import { createGit } from "./git.ts";
import { createGitHub } from "./github.ts";
import { createLocalBoard, type ProjectFiles } from "./local-board.ts";
import { createCodeReader, resolvedSiblings, type TicketCode } from "./code.ts";
import { boardTag, rpcContract, trackerConfig, trackersTag, viewedTag, type TrackerConfig } from "./rpc.ts";

const PROVIDER = "claude-code";
const REASONING = ["low", "medium", "high", "xhigh", "max"];
const LOG_LIMIT = 500;

type RunState = { startedAt: string; finishedAt?: string; lines: string[] };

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

/** Run at most `n` of the returned function's tasks at once. */
function limit(n: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= n) await new Promise<void>((resolve) => queue.push(resolve));
    active++;
    try {
      return await task();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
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

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    project: { type: "project", label: "bb project the foreman works in" },
    repository: {
      type: "string",
      label: "GitHub repository (owner/name)",
      default: "wkng/wkng_helm",
      experimental_schema: z.string().regex(/^[\w.-]+\/[\w.-]+$/, "Use owner/name"),
    },
    githubUser: {
      type: "string",
      label: "gh account to act as (must be logged in: gh auth login)",
      default: "wkng",
      experimental_schema: z.string().regex(/^[\w-]+$/, "GitHub username"),
    },
    maxIssues: {
      type: "number",
      label: `Max issues per run (1–${MAX_ISSUES_CAP})`,
      default: MAX_ISSUES_CAP,
      experimental_schema: z.number().int().min(1).max(MAX_ISSUES_CAP),
    },
    implementerModel: { type: "string", label: "Implementer model", default: "claude-opus-5-5" },
    implementerReasoning: {
      type: "select",
      label: "Implementer reasoning",
      options: REASONING,
      default: "medium",
    },
    reviewerModel: { type: "string", label: "Reviewer model", default: "claude-opus-5-5" },
    reviewerReasoning: {
      type: "select",
      label: "Reviewer reasoning",
      options: REASONING,
      default: "high",
    },
    nightly: {
      type: "boolean",
      label: "Run nightly at 02:00 (server time)",
      default: false,
    },
  });

  let current: { controller: AbortController; state: RunState } | null = null;

  // The Foreman page: each bb project picks where its specs and tickets live (rpc.ts trackerConfig).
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
    const read = limit(8);
    return {
      async list(dir) {
        const res = await bb.sdk.files.list({ hostId: folder.hostId, path: inside(dir), limit: LIMIT, signal });
        if (res.truncated) throw new Error(`${dir} has more than ${LIMIT} files; the Foreman page reads at most ${LIMIT}`);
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
      return { kind: "github", source: tracker.repository, read: createGitHubBoard(tracker.repository, await ghToken(tracker.githubUser), signal) };
    }
    const folder = await projectFolder(projectId, signal);
    return { kind: "local", source: tracker.directory, read: createLocalBoard(projectFiles(folder, signal), tracker.directory) };
  }

  type TicketKey = { project: string; spec: string; ticket: string };
  const readViewed = async (key: TicketKey) => (await bb.storage.kv.get<Record<string, string>>(viewedTag(key))) ?? {};

  async function ticketCodeFor(key: TicketKey): Promise<Omit<TicketCode, "viewed">> {
    const none = (reason: string) => ({ source: null, reason, alsoResolves: [], files: [], truncated: false });
    const signal = AbortSignal.timeout(60_000);
    const tracker = await requireTracker(key.project);
    const ticket = await (await boardFor(key.project, signal)).read.getTicket(key.spec, key.ticket);

    if (tracker.kind === "github") {
      if (!ticket.pr) return none("No PR closes this ticket yet.");
      const code = createCodeReader(tracker.repository, await ghToken(tracker.githubUser), signal);
      return { ...(await code.pullRequest(ticket.pr.number)), reason: null, alsoResolves: [] };
    }

    if (!tracker.code) return none("Add this project's GitHub repository to its tracker settings to see code.");
    if (ticket.location.kind !== "local") throw new Error("a local tracker returned a GitHub ticket");
    const code = createCodeReader(tracker.code.repository, await ghToken(tracker.code.githubUser), signal);
    const found = await code.resolvingCommit(ticket.location.path);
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
    const s = await settings.get();
    const fromRemote = project.gitRemoteUrl?.match(/github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/)?.[1];
    const repository = fromRemote ?? (project.id === s.project ? s.repository : "");
    // The configured account for the foreman's own owner; elsewhere whoever gh is logged in as.
    const sameOwner = repository.split("/")[0] === s.repository.split("/")[0];
    const github = {
      kind: "github" as const,
      repository,
      githubUser: sameOwner ? s.githubUser : ((await activeGhUser()) ?? ""),
      directory: ".scratch",
    };
    const source = project.sources.find((src) => src.isDefault);
    const doc = source
      ? await projectFiles({ hostId: source.hostId, root: source.path }, signal).read("docs/agents/issue-tracker.md")
      : null;
    if (!doc || !/^#.*local markdown/im.test(doc)) return github;
    const directory = doc.match(/markdown files in `([\w./-]+?)\/?`/i)?.[1] ?? ".scratch";
    return { ...github, kind: "local" as const, directory };
  }

  bb.rpc.register(rpcContract, {
    async projects() {
      const signal = AbortSignal.timeout(30_000);
      const projects = await bb.sdk.projects.list({ signal });
      return Promise.all(
        projects.map(async (p) => ({
          id: p.id,
          name: p.name,
          tracker: await savedTracker(p.id),
          suggested: await suggestTracker(p, signal),
        })),
      );
    },
    async setTracker({ project, tracker }) {
      await bb.sdk.projects.get({ projectId: project }); // refuses an unknown project
      await bb.storage.kv.set(trackerKey(project), tracker);
      bb.rpc.experimental_invalidate([trackersTag, ...boardTag({ project })]);
      return null;
    },
    async specs({ project }) {
      const { kind, source, read } = await boardFor(project);
      return { kind, source, specs: await read.listSpecs() };
    },
    async spec({ project, spec }) {
      return (await boardFor(project)).read.getSpec(spec);
    },
    async ticket({ project, spec, ticket }) {
      return (await boardFor(project)).read.getTicket(spec, ticket);
    },
    async code(key) {
      const [code, marks] = await Promise.all([ticketCodeFor(key), readViewed(key)]);
      return { ...code, viewed: code.files.filter((f) => marks[f.path] === f.blob).map((f) => f.path) };
    },
    async markViewed({ files, viewed, ...key }) {
      const marks = await readViewed(key);
      for (const f of files) {
        if (viewed) marks[f.path] = f.blob;
        else delete marks[f.path];
      }
      await bb.storage.kv.set(viewedTag(key), marks);
      bb.rpc.experimental_invalidate([viewedTag(key)]);
      return null;
    },
  });

  async function config() {
    const s = await settings.get();
    if (!s.project) {
      throw new PluginCliError("no project configured", {
        code: "not_configured",
        hint: "bb plugin config wkng-foreman set project <proj_id>",
      });
    }
    return { ...s, project: String(s.project), githubToken: await ghToken(s.githubUser) };
  }

  function buildDeps(
    s: Awaited<ReturnType<typeof config>>,
    signal: AbortSignal,
    log: (line: string) => void,
  ): ForemanDeps {
    const threads = bb.sdk.threads;
    async function spawn(title: string, prompt: string, model: string, reasoning: string, baseBranch?: string) {
      const project = await bb.sdk.projects.get({ projectId: s.project, signal });
      const hostId = project.sources.find((src) => src.isDefault)?.hostId;
      if (!hostId) throw new Error(`project ${s.project} has no default source host`);
      const thread = await threads.spawn({
        projectId: s.project,
        providerId: PROVIDER,
        model,
        reasoningLevel: reasoning,
        permissionMode: "auto", // never inherit `full`: workers stay in the workspace sandbox
        title,
        prompt,
        environment: {
          type: "host",
          hostId,
          workspace: {
            type: "managed-worktree",
            baseBranch: baseBranch ? { kind: "named", name: baseBranch } : { kind: "default" },
          },
        },
      });
      return String(thread.id);
    }
    return {
      github: createGitHub(s.repository, s.githubToken, signal),
      git: createGit(`https://github.com/${s.repository}.git`, async () => s.githubToken),
      log,
      agents: {
        spawnImplementer: (issue, prompt) =>
          spawn(
            `foreman #${issue.number}: ${issue.title}`.slice(0, 80),
            prompt,
            s.implementerModel,
            s.implementerReasoning,
          ),
        spawnReviewer: (issue, branch, round, prompt) =>
          spawn(`foreman #${issue.number} review ${round}`, prompt, s.reviewerModel, s.reviewerReasoning, branch),
        async waitIdle(threadId, timeoutMs) {
          const result = await threads.wait({ threadId, status: "idle", timeoutMs, signal });
          if (result.target.kind === "status" && "thread" in result && result.thread.status !== "idle") {
            throw new Error(`thread ${threadId} ended in status ${result.thread.status}`);
          }
        },
        async send(threadId, text) {
          await threads.send({ threadId, mode: "auto", input: [{ type: "text", text, mentions: [] }] });
        },
        async output(threadId) {
          return (await threads.output({ threadId, signal })).output ?? "";
        },
        async workspace(threadId) {
          const thread = await threads.get({ threadId, signal });
          if (!thread.environmentId) throw new Error(`thread ${threadId} has no environment`);
          const env = await bb.sdk.environments.get({ environmentId: thread.environmentId, signal });
          if (!env.path || !env.branchName) {
            throw new Error(`environment ${env.id} has no path or branch`);
          }
          return { path: env.path, branch: env.branchName };
        },
        async archive(threadId) {
          await threads.archive({ threadId });
        },
        async stop(threadId) {
          await threads.stop({ threadId });
        },
      },
    };
  }

  async function start(only?: number): Promise<string> {
    if (current && !current.state.finishedAt) {
      throw new PluginCliError("a foreman run is already in progress", {
        code: "already_running",
        hint: "bb wkng-foreman status",
      });
    }
    const s = await config();
    const controller = new AbortController();
    const state: RunState = { startedAt: new Date().toISOString(), lines: [] };
    const log = (line: string) => {
      const stamped = `${new Date().toISOString()} ${line}`;
      state.lines.push(stamped);
      if (state.lines.length > LOG_LIMIT) state.lines.shift();
      bb.log.info(`foreman: ${line}`);
    };
    current = { controller, state };
    const deps = buildDeps(s, controller.signal, log);
    void runForeman(
      deps,
      {
        maxIssues: s.maxIssues,
        baseRef: "origin/main",
        implementerTimeoutMs: 2 * 60 * 60_000,
        fixTimeoutMs: 60 * 60_000,
        reviewerTimeoutMs: 45 * 60_000,
      },
      controller.signal,
      only,
    )
      .catch((error: unknown) => log(`run failed: ${error instanceof Error ? error.message : String(error)}`))
      .finally(async () => {
        state.finishedAt = new Date().toISOString();
        await bb.storage.kv.set("lastRun", state);
      });
    return state.startedAt;
  }

  bb.cli.register(
    defineCli({
      name: "wkng-foreman",
      summary: "Turn afk GitHub issues into reviewed PRs with Claude Code threads",
      commands: {
        run: cliCommand({
          summary: `Start a run in the background (at most ${MAX_ISSUES_CAP} issues)`,
          options: {
            issue: { type: "integer", min: 1, max: 1_000_000, description: "Only this issue number, if it is eligible" },
          },
          async run(input) {
            const issue = input.options.issue;
            const startedAt = await start(issue === undefined ? undefined : Number(issue));
            return {
              exitCode: 0,
              stdout: `Foreman run started at ${startedAt}. Follow it with: bb wkng-foreman status`,
            };
          },
        }),
        plan: cliCommand({
          summary: "List the issues a run would pick now, without changing anything",
          async run() {
            const s = await config();
            const controller = new AbortController();
            const deps = buildDeps(s, controller.signal, () => {});
            const picked = await selectIssues(deps, s.maxIssues);
            const text = picked.length
              ? picked.map((c) => `#${c.number} ${c.title}`).join("\n")
              : "No eligible afk issues.";
            return { exitCode: 0, stdout: text };
          },
        }),
        status: cliCommand({
          summary: "Show the current or last run's log",
          async run() {
            const state = current?.state ?? (await bb.storage.kv.get<RunState>("lastRun"));
            if (!state) return { exitCode: 0, stdout: "No runs yet." };
            const head = state.finishedAt
              ? `Last run ${state.startedAt} → ${state.finishedAt}`
              : `Running since ${state.startedAt}`;
            return { exitCode: 0, stdout: [head, ...state.lines.slice(-100)].join("\n") };
          },
        }),
        stop: cliCommand({
          summary: "Stop the current run: stops its threads and removes in-progress labels",
          async run() {
            if (!current || current.state.finishedAt) return { exitCode: 0, stdout: "No run in progress." };
            current.controller.abort();
            return { exitCode: 0, stdout: "Stopping. Check with: bb wkng-foreman status" };
          },
        }),
      },
    }),
  );

  bb.background.schedule("nightly", "0 2 * * *", async () => {
    if (!(await settings.get()).nightly) return;
    await start();
  });

  bb.onDispose(() => {
    current?.controller.abort();
  });

  bb.log.info("loaded");
}

