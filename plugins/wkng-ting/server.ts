// bb-plugin-wkng-ting — turns `afk` GitHub issues into reviewed PRs.
// The control flow lives in ting.ts; this file wires it to bb, GitHub and git.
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
import { MAX_ISSUES_CAP, formatResult, githubTracker, markdownTracker, runIssue, selectIssues, ticketRun, type TingDeps, type MarkdownTicket, type Tracker } from "./ting.ts";
import { createGitHubBoard, type Board, type TicketDetail } from "./board.ts";
import { createGit, fetchBranch, githubRepository, originUrl } from "./git.ts";
import { parseGhAccounts, type GhAccount } from "./gh-accounts.ts";
import { createGitHub } from "./github.ts";
import { createLocalBoard, type ProjectFiles } from "./local-board.ts";
import { withRuns } from "./run-board.ts";
import { createCodeReader, resolvedSiblings, type TicketCode } from "./code.ts";
import { afterDispatch, afterIdle, draft, draftForSpec, grillingLog, makeTickets, openDrafts, specLinks, startDraft, withPublishedSpec, withTickets, writeSpec, type Draft } from "./drafts.ts";
import { boardTag, draftTag, draftsTag, ghAccountsTag, rpcContract, runsTag, slotsTag, trackerConfig, trackersTag, viewedTag, type TrackerConfig } from "./rpc.ts";
import { IMPLEMENTER_EVENT_TYPES, applyEvent, applyImplementerEvents, queuedRecord, runKey, runLabel, runRecord, type RunRecord, type RunTicket } from "./run-record.ts";
import { serial } from "./serial.ts";
import { PROVIDER, skillThread, type Skill } from "./skill-thread.ts";
import { versionLine } from "./version.ts";

const REASONING = ["low", "medium", "high", "xhigh", "max"];
const LOG_LIMIT = 500;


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

/** The github.com accounts gh is logged in to. */
async function ghAccounts(): Promise<GhAccount[]> {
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

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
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
  });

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
    const read = limit(8);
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
    const folder = await projectFolder(projectId, signal);
    const local = createLocalBoard(projectFiles(folder, signal), tracker.directory);
    const runs = async () =>
      (await projectRuns(projectId)).flatMap((r) => (r.spec === null ? [] : [{ spec: r.spec, ticket: r.ticket, active: r.phase !== "done" && isBusy(projectId, r), outcome: r.outcome }]));
    const code = tracker.code;
    const pull = code ? async (n: number) => createCodeReader(code.repository, await ghToken(code.githubUser), signal).pullState(n) : null;
    return { kind: "local", source: tracker.directory, read: withRuns(local, runs, pull) };
  }

  type TicketKey = { project: string; spec: string; ticket: string };
  const readViewed = async (key: TicketKey) => (await bb.storage.kv.get<Record<string, string>>(viewedTag(key))) ?? {};

  async function ticketCodeFor(key: TicketKey): Promise<TicketCode> {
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


  /**
   * Where a run works: the bb project its threads start in, the GitHub repository its branch is pushed to
   * and its PR opened on, and where its ticket lives (the repository's issues, or the project's markdown folder).
   */
  type Target = { project: string; repository: string; githubToken: string; tracker: { kind: "github" } | { kind: "markdown"; directory: string } };

  /** A markdown ticket as the implementer reads it, from the project's checkout. */
  async function markdownTicket(project: string, directory: string, t: RunTicket, signal: AbortSignal): Promise<MarkdownTicket> {
    if (t.spec === null) throw new Error(`markdown ticket ${t.ticket} has no spec`);
    const files = projectFiles(await projectFolder(project, signal), signal);
    const board = createLocalBoard(files, directory);
    const [ticket, spec] = await Promise.all([board.getTicket(t.spec, t.ticket), board.getSpec(t.spec)]);
    if (ticket.location.kind !== "local" || spec.location.kind !== "local") throw new Error("a local tracker returned a GitHub ticket");
    const [text, specText] = await Promise.all([files.read(ticket.location.path), files.read(`${directory}/${t.spec}/spec.md`)]);
    if (text === null) throw new Error(`${ticket.location.path} disappeared while reading`);
    return { kind: "markdown", spec: t.spec, ticket: ticket.id, title: ticket.title, text, path: ticket.location.path, specPath: spec.location.path, specText };
  }

  function trackerFor(target: Target, github: ReturnType<typeof createGitHub>, signal: AbortSignal): Tracker {
    if (target.tracker.kind === "github") return githubTracker(github);
    const { directory } = target.tracker;
    return markdownTracker((t) => markdownTicket(target.project, directory, t, signal));
  }

  function buildDeps(target: Target, signal: AbortSignal, record: TingDeps["record"]): TingDeps {
    const threads = bb.sdk.threads;
    const github = createGitHub(target.repository, target.githubToken, signal);
    const remoteUrl = `https://github.com/${target.repository}.git`;
    async function defaultSource() {
      const project = await bb.sdk.projects.get({ projectId: target.project, signal });
      const source = project.sources.find((src) => src.isDefault);
      if (!source) throw new Error(`project ${target.project} has no default source`);
      return source;
    }
    async function spawn(title: string, prompt: string, model: string, reasoning: string, baseBranch?: string) {
      const { hostId } = await defaultSource();
      const thread = await threads.spawn({
        projectId: target.project,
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
      tracker: trackerFor(target, github, signal),
      pulls: { openPullRequest: github.openPullRequest },
      git: createGit(remoteUrl, async () => target.githubToken),
      log,
      record,
      agents: {
        spawnImplementer: async (ticket, prompt) => {
          const s = await settings.get();
          // A default base is local main when it is ahead of origin, and a pass would push those commits.
          // The full ref skips bb's host fetch, which the host's git login may not be allowed to make,
          // so Ting fetches with its own token first.
          const commit = await fetchBranch((await defaultSource()).path, remoteUrl, target.githubToken, BASE_BRANCH);
          record(ticketRun(ticket), { type: "base", commit });
          return spawn(`Ting ${runLabel(ticketRun(ticket))}: ${ticket.title}`.slice(0, 80), prompt, s.implementerModel, s.implementerReasoning, `refs/remotes/${BASE_REF}`);
        },
        spawnReviewer: async (ticket, branch, round, prompt) => {
          const s = await settings.get();
          return spawn(`Ting ${runLabel(ticketRun(ticket))} review ${round}`.slice(0, 80), prompt, s.reviewerModel, s.reviewerReasoning, branch);
        },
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
        workspace: (threadId) => threadWorkspace(threadId, signal),
        async archive(threadId) {
          await threads.archive({ threadId });
        },
        async stop(threadId) {
          await threads.stop({ threadId });
        },
      },
    };
  }

  async function threadWorkspace(threadId: string, signal: AbortSignal) {
    const thread = await bb.sdk.threads.get({ threadId, signal });
    if (!thread.environmentId) throw new Error(`thread ${threadId} has no environment`);
    const env = await bb.sdk.environments.get({ environmentId: thread.environmentId, signal });
    if (!env.path || !env.branchName) throw new Error(`environment ${env.id} has no path or branch`);
    return { path: env.path, branch: env.branchName };
  }

  const gitFiles = z.discriminatedUnion("outcome", [
    z.object({ outcome: z.literal("available"), files: z.array(z.object({ path: z.string(), additions: z.number(), deletions: z.number() }).passthrough()) }).passthrough(),
    z.object({ outcome: z.literal("not_applicable"), message: z.string() }).passthrough(),
    z.object({ outcome: z.literal("unavailable"), failure: z.unknown() }).passthrough(),
  ]);

  /**
   * What a working implementer has changed since main, committed or not. Read through bb's
   * Git plugin, never by running git ourselves: the agent is still writing that worktree,
   * including its git config, so our own git there could be made to run its programs.
   */
  async function touchedFiles(threadId: string, signal: AbortSignal) {
    const thread = await bb.sdk.threads.get({ threadId, signal });
    if (!thread.environmentId) return []; // bb is still creating the worktree
    const res = await bb.sdk.plugins.callRpc({
      pluginId: "bb--git",
      method: "files",
      input: { environmentId: thread.environmentId, target: { type: "all", mergeBaseBranch: BASE_REF }, ignoreWhitespace: false },
      outputSchema: gitFiles,
      signal,
    });
    if (res.outcome !== "available") throw new Error(`bb's Git plugin could not read the implementer's changes (${res.outcome})`);
    return res.files.map((f) => ({ path: f.path, additions: f.additions, deletions: f.deletions }));
  }

  // Runs: one per ticket, at most MAX_ISSUES_CAP at once, the rest queued in order. The
  // Ting page and the CLI share this queue. Each run's record is saved as it changes.
  type Job = Target & RunTicket & { notes: string | null };
  const queue: Job[] = [];
  const active = new Map<string, { job: Job; controller: AbortController }>();
  const records = new Map<string, RunRecord>();
  // `run:<project>:28` for a GitHub issue, `run:<project>:<spec>/<NN>` for a markdown ticket.
  const jobKey = (project: string, t: RunTicket) => `${project}:${runKey(t)}`;
  const recordKey = (project: string, t: RunTicket) => `run:${project}:${runKey(t)}`;
  const BASE_BRANCH = "main";
  const BASE_REF = `origin/${BASE_BRANCH}`;

  /** Every run recorded for the project's tickets, the active ones as they are now. */
  async function projectRuns(project: string): Promise<RunRecord[]> {
    const keys = await bb.storage.kv.list(`run:${project}:`);
    return Promise.all(
      keys.map(async (key) => {
        const saved = runRecord.parse(await bb.storage.kv.get<unknown>(key));
        return records.get(jobKey(saved.project, saved)) ?? saved;
      }),
    );
  }

  async function readRecord(project: string, t: RunTicket): Promise<RunRecord | null> {
    const cached = records.get(jobKey(project, t));
    if (cached) return cached;
    const raw = await bb.storage.kv.get<unknown>(recordKey(project, t));
    return raw === undefined || raw === null ? null : runRecord.parse(raw);
  }

  async function writeRecord(r: RunRecord) {
    records.set(jobKey(r.project, r), r);
    await bb.storage.kv.set(recordKey(r.project, r), r);
  }

  async function saveRecord(r: RunRecord) {
    await writeRecord(r);
    bb.rpc.experimental_invalidate(runsTag({ project: r.project }));
  }

  // The Run tab's live updates invalidate a project's runs at most once a second.
  const invalidateTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const lastInvalidated = new Map<string, number>();
  function invalidateRunsSoon(project: string) {
    if (invalidateTimers.has(project)) return;
    const wait = Math.max(0, (lastInvalidated.get(project) ?? 0) + 1000 - Date.now());
    invalidateTimers.set(
      project,
      setTimeout(() => {
        invalidateTimers.delete(project);
        lastInvalidated.set(project, Date.now());
        bb.rpc.experimental_invalidate(runsTag({ project }));
      }, wait),
    );
  }

  /** Each active run's record changes, one at a time and in order, so it is never written out of order. */
  const recordQueues = new Map<string, ReturnType<typeof serial>>();

  const view = (r: RunRecord) => ({ ...r, interrupted: r.phase !== "done" && !isBusy(r.project, r) });

  function isBusy(project: string, t: RunTicket) {
    const k = jobKey(project, t);
    return active.has(k) || queue.some((j) => jobKey(j.project, j) === k);
  }

  async function enqueue(job: Job) {
    if (isBusy(job.project, job)) throw new Error(`${runLabel(job)} is already queued or running`);
    queue.push(job);
    await saveRecord(queuedRecord(job.project, job, job.notes, new Date().toISOString()));
    // A queued markdown ticket reads running on its board (run-board.ts).
    bb.rpc.experimental_invalidate(boardTag({ project: job.project }));
    pump();
  }

  function pump() {
    while (active.size < MAX_ISSUES_CAP && queue.length) startJob(queue.shift()!);
  }

  function startJob(job: Job) {
    const k = jobKey(job.project, job);
    const controller = new AbortController();
    active.set(k, { job, controller });
    bb.rpc.experimental_invalidate([slotsTag]);
    const changes = serial((error) => log(`${runLabel(job)} could not save its run record: ${error instanceof Error ? error.message : String(error)}`));
    recordQueues.set(k, changes);
    const record: TingDeps["record"] = (t, event) => {
      changes.run(async () => {
        const current = (await readRecord(job.project, t)) ?? queuedRecord(job.project, t, job.notes, new Date().toISOString());
        await saveRecord(applyEvent(current, event, new Date().toISOString()));
        if (event.type === "started" || event.type === "done") bb.rpc.experimental_invalidate(boardTag({ project: job.project }));
      });
    };
    const deps = buildDeps(job, controller.signal, record);
    void runIssue(
      deps,
      { maxIssues: MAX_ISSUES_CAP, baseRef: BASE_REF, implementerTimeoutMs: 2 * 60 * 60_000, fixTimeoutMs: 60 * 60_000, reviewerTimeoutMs: 45 * 60_000 },
      { ticket: job.ticket, spec: job.spec },
      controller.signal,
      job.notes ?? undefined,
    )
      .then((result) => log(formatResult(result)))
      .catch((error: unknown) => {
        log(`${runLabel(job)} run failed: ${error instanceof Error ? error.message : String(error)}`);
        record(job, { type: "done", outcome: { kind: "fail", reason: error instanceof Error ? error.message.split("\n")[0]! : String(error) } });
      })
      .finally(async () => {
        // No new change can queue once it's gone; then wait for those queued, so none writes after the run ends.
        recordQueues.delete(k);
        await changes.drained();
        active.delete(k);
        bb.rpc.experimental_invalidate([slotsTag]);
        pump();
      });
  }

  async function stopJob(project: string, t: RunTicket) {
    const k = jobKey(project, t);
    const queued = queue.findIndex((j) => jobKey(j.project, j) === k);
    if (queued >= 0) {
      queue.splice(queued, 1);
      const r = await readRecord(project, t);
      if (r) await saveRecord(applyEvent(r, { type: "done", outcome: { kind: "stopped" } }, new Date().toISOString()));
      bb.rpc.experimental_invalidate(boardTag({ project }));
      return;
    }
    active.get(k)?.controller.abort();
  }

  // Follow each working implementer's thread: bb announces new events at most once a second per
  // thread; the new ones are folded into the run's rolling summary and the Run tab re-reads.
  bb.events.on("experimental_thread.events", ({ thread, sequence }) => {
    const threadId = String(thread.id);
    const k = [...active.keys()].find((key) => records.get(key)?.implementer?.threadId === threadId);
    const changes = k && recordQueues.get(k);
    const job = k && active.get(k)?.job;
    if (!k || !changes || !job) return;
    const { project } = job;
    changes.run(async () => {
      let r = await readRecord(project, job);
      if (!r || r.implementer?.threadId !== threadId || (r.latest?.seq ?? 0) >= sequence) return;
      const signal = AbortSignal.timeout(20_000);
      try {
        // Page until an empty page: the server may cap `limit`, so a short page doesn't mean the end.
        for (;;) {
          const rows = await bb.sdk.threads.events.list({ threadId, afterSeq: String(r.latest?.seq ?? 0), order: "asc", limit: "500", types: IMPLEMENTER_EVENT_TYPES, signal });
          if (rows.length === 0) break;
          r = applyImplementerEvents(r, rows);
        }
      } catch (error) {
        log(`${runLabel(job)} could not read its implementer's events: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
      // Every matching event up to `sequence` has been read; the others needn't be listed again.
      if (r.latest && r.latest.seq < sequence) r = { ...r, latest: { ...r.latest, seq: sequence } };
      await writeRecord(r);
      invalidateRunsSoon(project);
    });
  });

  // The page works out "implementing · 6m" and "review round 1 · 2m" when it renders, and a quiet
  // implementer or a review sends no events, so the runs are re-read every 10 s while any is active.
  const refresh = setInterval(() => {
    for (const project of new Set([...active.values()].map((a) => a.job.project))) invalidateRunsSoon(project);
  }, 10_000);

  /** Where a page action's runs work. A markdown tracker's PRs go to its `code` repository, so it needs one. */
  async function runTarget(project: string): Promise<Target> {
    const tracker = await requireTracker(project);
    if (tracker.kind === "github") {
      return { project, repository: tracker.repository, githubToken: await ghToken(tracker.githubUser), tracker: { kind: "github" } };
    }
    if (!tracker.code) {
      throw new experimental_PluginRpcRefusal({ code: "invalid", message: "Add this project's GitHub repository to its tracker settings to run tickets." });
    }
    return { project, repository: tracker.code.repository, githubToken: await ghToken(tracker.code.githubUser), tracker: { kind: "markdown", directory: tracker.directory } };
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
    return tracker.kind === "github" ? { ticket: String(issueNumber(ticket)), spec: null } : { ticket: markdownTicketId(ticket), spec };
  }

  const draftKey = (threadId: string) => `draft:${threadId}`;
  async function readDraft(threadId: string): Promise<Draft | null> {
    const raw = await bb.storage.kv.get<unknown>(draftKey(threadId));
    return raw === undefined || raw === null ? null : draft.parse(raw);
  }
  async function saveDraft(d: Draft) {
    await bb.storage.kv.set(draftKey(d.threadId), d);
    // Reaching Build: the row's counts read the board, which may still hold the spec from before its tickets.
    bb.rpc.experimental_invalidate([...draftTag(d), ...draftsTag(d), ...(d.stage === "build" ? boardTag(d) : [])]);
  }

  // shortcut: reads every draft record on each call; index by project if drafts pile up into the hundreds.
  async function allDrafts(): Promise<Draft[]> {
    const keys = await bb.storage.kv.list(draftKey(""));
    return Promise.all(keys.map(async (key) => draft.parse(await bb.storage.kv.get<unknown>(key))));
  }

  /** A thread's user and assistant messages in order, full text, read 20 at a time. */
  async function conversation(threadId: string, signal: AbortSignal) {
    const { items } = await bb.sdk.threads.conversationOutline({ threadId, signal });
    const out: { role: "user" | "assistant"; text: string }[] = [];
    let next: number | undefined = items[0]?.messageSeq;
    while (next !== undefined) {
      const page = await bb.sdk.threads.message({ threadId, seq: next, after: 20, signal });
      out.push(...(out.length ? page.after : [page.message, ...page.after]).map((m) => ({ role: m.role, text: m.text })));
      next = page.after.length === 20 ? page.after.at(-1)?.messageSeq : undefined;
    }
    return out;
  }

  // Any thread in a GitHub-tracked project joins the row at /to-spec (a markdown spec is a folder, not the
  // `#n` a draft follows). The hook only watches: it always proceeds, and the record is written after it
  // answers so a slow store never holds a message.
  bb.experimental_hooks.on("message.dispatch", ({ thread, project, input }) => {
    const threadId = String(thread.id);
    void (async () => {
      const d = await readDraft(threadId);
      if (!d && (await savedTracker(String(project.id)))?.kind !== "github") return;
      const idea = thread.title ?? thread.titleFallback ?? "";
      const next = afterDispatch(d, input.blocks, { threadId, project: String(project.id), idea }, new Date().toISOString());
      if (next && next !== d) await saveDraft(next);
    })().catch((error: unknown) => bb.log.error(`draft for ${threadId} after dispatch: ${(error as Error).message}`));
    return { action: "proceed" };
  });

  bb.events.on("thread.idle", async ({ thread, lastAssistantText }) => {
    const d = await readDraft(String(thread.id));
    if (!d) return;
    const text = lastAssistantText ?? "";
    let next = afterIdle(d, text);
    // A typed /to-spec or /to-tickets asks for no closing line, so GitHub says what it made since.
    if (next === d && d.running && d.typedAt !== null) {
      const tracker = await savedTracker(d.project);
      if (tracker?.kind === "github") {
        const board = (await boardFor(d.project)).read;
        const linked = specLinks(d, text, tracker.repository);
        if (linked.length) next = withPublishedSpec(d, await Promise.all(linked.map(async (n) => ({ number: n, createdAt: (await board.getSpec(String(n))).createdAt }))));
        if (d.stage === "tickets" && d.spec !== null) next = withTickets(d, (await board.getSpec(String(d.spec))).tickets);
      }
    }
    if (next !== d) await saveDraft(next);
  });

  /** Where a skill thread finds a spec or ticket: its GitHub issue, or its markdown file. */
  const whereIs = (item: { label: string; location: TicketDetail["location"] }) =>
    item.location.kind === "github" ? `GitHub issue ${item.label.replace(/^spec /, "")} (${item.location.url})` : `the file ${item.location.path}`;

  /** Start a Claude Code thread in the project's default checkout that runs `skill` on `argument`. */
  async function startSkillThread(p: { project: string; skill: Skill; argument: string; title: string }): Promise<string> {
    const project = await bb.sdk.projects.get({ projectId: p.project });
    const source = project.sources.find((src) => src.isDefault);
    if (!source) throw new experimental_PluginRpcRefusal({ code: "invalid", message: `${project.name} has no default source` });
    const thread = await bb.sdk.threads.spawn(skillThread({ ...p, source }));
    return String(thread.id);
  }

  bb.rpc.register(rpcContract, {
    async newIdea({ project, idea, skill }) {
      await requireTracker(project); // the spec and tickets land in the project's tracker
      const threadId = await startSkillThread({ project, skill, argument: idea, title: `Idea: ${idea.slice(0, 60)}` });
      await saveDraft(startDraft({ threadId, project, idea }, new Date().toISOString()));
      return { threadId };
    },
    async draft({ threadId }) {
      return readDraft(threadId);
    },
    async drafts({ project }) {
      return openDrafts(await allDrafts(), project);
    },
    async grillingLog({ project, spec }) {
      const d = draftForSpec(await allDrafts(), project, spec);
      if (!d) return null;
      return { threadId: d.threadId, idea: d.idea, createdAt: d.createdAt, entries: grillingLog(await conversation(d.threadId, AbortSignal.timeout(30_000))) };
    },
    async grillAgain({ project, spec }) {
      const s = await (await boardFor(project)).read.getSpec(spec);
      const threadId = await startSkillThread({ project, skill: "grill-me", argument: `the spec "${s.title}" in ${whereIs(s)}`, title: `Grill again: ${s.title.slice(0, 60)}` });
      return { threadId };
    },
    async grillTicket({ project, spec, ticket }) {
      const t = await (await boardFor(project)).read.getTicket(spec, ticket);
      const threadId = await startSkillThread({ project, skill: "grill-me", argument: `the ticket "${t.title}" in ${whereIs(t)}`, title: `Grill: ${t.title.slice(0, 60)}` });
      return { threadId };
    },
    async splitTicket({ project, spec, ticket }) {
      const t = await (await boardFor(project)).read.getTicket(spec, ticket);
      const where = t.parent ? ` Each new ticket belongs to the same spec (${t.parent.title}).` : "";
      const threadId = await startSkillThread({
        project,
        skill: "to-tickets",
        argument: `the ticket "${t.title}" in ${whereIs(t)}: split it into smaller tickets that together replace it.${where}`,
        title: `Split: ${t.title.slice(0, 60)}`,
      });
      return { threadId };
    },
    async advanceDraft({ threadId }) {
      const d = await readDraft(threadId);
      if (!d) throw new experimental_PluginRpcRefusal({ code: "not_found", message: "This thread is not grilling an idea" });
      let step: { draft: Draft; prompt: string };
      try {
        step = d.stage === "grilling" ? writeSpec(d) : makeTickets(d);
      } catch (error) {
        throw new experimental_PluginRpcRefusal({ code: "conflict", message: (error as Error).message });
      }
      await bb.sdk.threads.send({ threadId, mode: "auto", input: [{ type: "text", text: step.prompt, mentions: [] }] });
      await saveDraft(step.draft);
      return null;
    },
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
    async githubAccounts() {
      return ghAccounts();
    },
    async switchGithubAccount({ login }) {
      if (!(await ghAccounts()).some((a) => a.login === login)) {
        throw new experimental_PluginRpcRefusal({ code: "not_found", message: `gh is not logged in as ${login}` });
      }
      await run("gh", ["auth", "switch", "--hostname", "github.com", "--user", login]);
      log(`gh active account switched to ${login}`);
      // The tracker form suggests the active account.
      bb.rpc.experimental_invalidate([ghAccountsTag, trackersTag]);
      return null;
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
    async search({ project, query }) {
      return (await boardFor(project)).read.search(query);
    },
    async spec({ project, spec }) {
      return (await boardFor(project)).read.getSpec(spec);
    },
    async ticket({ project, spec, ticket }) {
      return (await boardFor(project)).read.getTicket(spec, ticket);
    },
    async code(key) {
      return ticketCodeFor(key);
    },
    async viewed(key) {
      return readViewed(key);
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
    async slots() {
      return { used: active.size, max: MAX_ISSUES_CAP };
    },
    async runs({ project }) {
      return (await projectRuns(project)).map(view);
    },
    async run({ project, spec, ticket }) {
      const s = await settings.get();
      const r = await readRecord(project, await pageRun(project, spec, ticket));
      const base = { implementerReasoning: s.implementerReasoning, reviewerReasoning: s.reviewerReasoning };
      if (!r) return { ...base, record: null, live: null };
      const working = (r.phase === "implementing" || r.phase === "fixing") && r.implementer && active.has(jobKey(project, r));
      const record = view(r);
      if (!working || !r.implementer) return { ...base, record, live: null };
      return { ...base, record, live: { files: await touchedFiles(r.implementer.threadId, AbortSignal.timeout(20_000)) } };
    },
    async implement({ project, spec, tickets }) {
      const target = await runTarget(project);
      const signal = AbortSignal.timeout(60_000);
      const board = (await boardFor(project, signal)).read;
      const ready: RunTicket[] = [];
      for (const id of tickets) {
        const run = await pageRun(project, spec, id);
        if (isBusy(project, run)) continue;
        const t = await board.getTicket(spec, id);
        if (t.status !== "ready") throw new experimental_PluginRpcRefusal({ code: "invalid", message: `${t.label} is ${t.status}, not ready` });
        if (t.labels.includes("blocked")) throw new experimental_PluginRpcRefusal({ code: "invalid", message: `${t.label} is labelled blocked` });
        ready.push(run);
      }
      for (const run of ready) await enqueue({ ...target, ...run, notes: null });
      return { queued: ready.length };
    },
    async retry({ project, spec, ticket, notes }) {
      const target = await runTarget(project);
      const run = await pageRun(project, spec, ticket);
      const signal = AbortSignal.timeout(60_000);
      const t = await (await boardFor(project, signal)).read.getTicket(spec, ticket);
      if (t.status !== "failed") throw new experimental_PluginRpcRefusal({ code: "invalid", message: `${t.label} is ${t.status}; only a failed ticket can be retried` });
      if (isBusy(project, run)) throw new experimental_PluginRpcRefusal({ code: "conflict", message: `${t.label} is already queued or running` });
      if (target.tracker.kind === "github") await createGitHub(target.repository, target.githubToken, signal).removeLabel(Number(run.ticket), "needs-human");
      await enqueue({ ...target, ...run, notes: notes.trim() || null });
      return null;
    },
    async stopRun({ project, spec, ticket }) {
      await stopJob(project, await pageRun(project, spec, ticket));
      return null;
    },
  });

  // The CLI's log of what runs did, newest last; `status` prints it.
  const logLines: string[] = [];
  function log(line: string) {
    logLines.push(`${new Date().toISOString()} ${line}`);
    if (logLines.length > LOG_LIMIT) logLines.shift();
    bb.log.info(`Ting: ${line}`);
  }

  type GithubProject = { project: string; name: string; tracker: Extract<TrackerConfig, { kind: "github" }> };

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

  async function projectTarget(p: GithubProject): Promise<Target> {
    return { project: p.project, repository: p.tracker.repository, githubToken: await ghToken(p.tracker.githubUser), tracker: { kind: "github" } };
  }

  const afkQueue = (target: Target) => createGitHub(target.repository, target.githubToken, AbortSignal.timeout(60_000));

  /** A project's eligible afk issues, queued like the page's Implement. */
  async function queueProject(p: GithubProject, only?: number): Promise<number> {
    const target = await projectTarget(p);
    const picked = await selectIssues(afkQueue(target), (await settings.get()).maxIssues, only);
    const issueRun = (c: { number: number }): RunTicket => ({ ticket: String(c.number), spec: null });
    const fresh = picked.filter((c) => !isBusy(p.project, issueRun(c)));
    for (const c of fresh) await enqueue({ ...target, ...issueRun(c), notes: null });
    log(fresh.length ? `${p.name}: queued ${fresh.map((c) => `#${c.number}`).join(", ")}` : `${p.name}: no eligible afk issues`);
    return fresh.length;
  }

  bb.cli.register(
    defineCli({
      name: "wkng-ting",
      summary: "Turn afk GitHub issues into reviewed PRs with Claude Code threads",
      commands: {
        run: cliCommand({
          summary: `Queue eligible afk issues of every project set up with GitHub issues, or one; at most ${MAX_ISSUES_CAP} run at once`,
          options: {
            project: { type: "string", description: "Only this bb project (proj_…), with the repo and gh account saved on the Ting page" },
            issue: { type: "integer", min: 1, max: 1_000_000, description: "Only this issue number, if it is eligible; needs --project" },
          },
          async run(input) {
            const { project, issue } = input.options;
            if (issue !== undefined && !project) throw new PluginCliError("--issue needs --project", { code: "invalid_value" });
            let queued = 0;
            for (const p of await githubProjects(project)) queued += await queueProject(p, issue === undefined ? undefined : Number(issue));
            return {
              exitCode: 0,
              stdout: queued ? `Queued ${queued} issue${queued === 1 ? "" : "s"}. Follow with: bb wkng-ting status` : "No eligible afk issues.",
            };
          },
        }),
        plan: cliCommand({
          summary: "List the issues a run would pick now, per project, without changing anything",
          options: {
            project: { type: "string", description: "Only this bb project (proj_…)" },
          },
          async run(input) {
            const { maxIssues } = await settings.get();
            const lines: string[] = [];
            for (const p of await githubProjects(input.options.project)) {
              const picked = await selectIssues(afkQueue(await projectTarget(p)), maxIssues);
              lines.push(`${p.name} (${p.tracker.repository} as ${p.tracker.githubUser}${p.tracker.nightly ? ", nightly" : ""}):`);
              lines.push(...(picked.length ? picked.map((c) => `  #${c.number} ${c.title}`) : ["  no eligible afk issues"]));
            }
            return { exitCode: 0, stdout: lines.join("\n") || "No project is set up with GitHub issues." };
          },
        }),
        status: cliCommand({
          summary: "Show running and queued issues and the recent log",
          async run() {
            const head = [
              `Running: ${[...active.values()].map((a) => runLabel(a.job)).join(", ") || "none"}`,
              `Queued: ${queue.map(runLabel).join(", ") || "none"}`,
            ];
            return { exitCode: 0, stdout: [...head, ...logLines.slice(-100)].join("\n") };
          },
        }),
        stop: cliCommand({
          summary: "Stop every run and clear the queue: stops their threads and removes GitHub issues' in-progress labels",
          async run() {
            if (!active.size && !queue.length) return { exitCode: 0, stdout: "No run in progress." };
            for (const j of [...queue]) await stopJob(j.project, j);
            for (const a of active.values()) a.controller.abort();
            return { exitCode: 0, stdout: "Stopping. Check with: bb wkng-ting status" };
          },
        }),
        version: cliCommand({
          summary: "Print the plugin version",
          async run() {
            return { exitCode: 0, stdout: versionLine() };
          },
        }),
      },
    }),
  );

  bb.background.schedule("nightly", "0 2 * * *", async () => {
    for (const p of (await githubProjects()).filter((p) => p.tracker.nightly)) {
      // One project's failure (say, a gh login gone) is logged and doesn't stop the others.
      await queueProject(p).catch((error: Error) => log(`${p.name}: nightly run failed: ${error.message}`));
    }
  });

  bb.onDispose(() => {
    clearInterval(refresh);
    for (const t of invalidateTimers.values()) clearTimeout(t);
    for (const a of active.values()) a.controller.abort();
  });

  bb.log.info("loaded");
}
