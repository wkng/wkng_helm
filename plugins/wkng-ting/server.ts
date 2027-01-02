// bb-plugin-wkng-ting — turns `afk` GitHub issues into reviewed PRs.
// The control flow lives in ting.ts; this file wires it to bb, GitHub and git.
import {
  PluginCliError,
  cliCommand,
  defineCli,
  experimental_BbHttpError,
  experimental_PluginRpcRefusal,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { MAX_ISSUES_CAP, formatResult, type PendingPublication, type PublicationStore, type SpecPr, githubTracker, boardTracker, runIssue, selectIssues, ticketRun, type TingDeps, type Tracker } from "./ting.ts";
import { evidenceRules } from "./prompts.ts";
import { createGit, fetchBranch, fetchPull, requirePlanningDocs } from "./git.ts";
import { refuseOwnAgentConfig } from "./final-review.ts";
import { createGitHub } from "./github.ts";
import { afterDispatch, afterIdle, draft, draftForSpec, grillingLog, makeTickets, openDrafts, specLinks, startDraft, withPublishedSpec, withTickets, writeSpec, type Draft } from "./drafts.ts";
import { boardTag, draftTag, draftsTag, ghAccountsTag, modelSettingsTag, rpcContract, slotsTag, trackersTag, viewedTag } from "./rpc.ts";
import { IMPLEMENTER_EVENT_TYPES, applyEvent, interfaceReview, markResolved, passedChange, publishedCommits, queuedRecord, readImplementerEvents, runLabel, type RunRecord, type RunTicket } from "./run-record.ts";
import { readWorker, waitIdle, waitReport } from "./worker-status.ts";
import { evidenceService } from "./evidence.ts";
import { evidenceProblem } from "./evidence-files.ts";
import { sendable } from "./evidence-model.ts";
import { publicationQueue } from "./publication.ts";
import { createRunQueue, jobKey, type Job, type Target } from "./run-queue.ts";
import { createRunStore } from "./run-store.ts";
import { createTrackers, ghAccounts, ghToken, switchAccount, type GithubProject, type TicketKey } from "./trackers.ts";
import { recoverRuns } from "./recover.ts";
import { serial } from "./serial.ts";
import { createTokenReader } from "./tokens.ts";
import { backlogService } from "./backlog-service.ts";
import { createSpecThreads } from "./spec-threads.ts";
import { CLAUDE, PROVIDER, workerParent, shellGuidance, DEFAULT_GRILL, skillThread, type GrillSkill, type PlanningSkill, type Skill } from "./skill-thread.ts";
import { executionSchema, defaultSpecialists, interfaceCheck, skillInput, defaultSkills, skillName } from "./execution-skills.ts";
import { skillsService } from "./skills-service.ts";
import { efforts } from "./effort.ts";
import { PRINCIPLES_LABEL, principlesFile } from "./principles.ts";
import { execution, type ModelChoice, type ModelSettings } from "./model-choice.ts";
import { versionLine } from "./version.ts";

const LOG_LIMIT = 500;

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    maxIssues: {
      type: "number",
      label: `Max issues per run (1–${MAX_ISSUES_CAP})`,
      default: MAX_ISSUES_CAP,
      experimental_schema: z.number().int().min(1).max(MAX_ISSUES_CAP),
    },
    ticketSkill: { type: "string", label: "Ticket and fix skill", default: defaultSkills.ticketSkill, experimental_schema: skillName },
    reviewSkill: { type: "string", label: "Independent review skill", default: defaultSkills.reviewSkill, experimental_schema: skillName },
    principlesFile: { type: "string", label: PRINCIPLES_LABEL, description: "Absolute path to the principles the Standards review also reads. Leave empty for none.", default: "" },
    implementerModel: { type: "string", label: "Implementer model", default: "claude-opus-5-5" },
    implementerReasoning: {
      type: "select",
      label: "Implementer reasoning",
      options: [...efforts],
      default: "medium",
    },
    reviewerModel: { type: "string", label: "Reviewer model", default: "claude-opus-5-5" },
    reviewerReasoning: {
      type: "select",
      label: "Reviewer reasoning",
      options: [...efforts],
      default: "high",
    },
  });

  async function modelSettings(): Promise<ModelSettings> {
    const s = await settings.get();
    return {
      builder: { providerId: PROVIDER, model: s.implementerModel, reasoningLevel: s.implementerReasoning },
      reviewer: { providerId: PROVIDER, model: s.reviewerModel, reasoningLevel: s.reviewerReasoning },
    };
  }

  settings.onChange(() => bb.rpc.experimental_invalidate([modelSettingsTag]));

  const readViewed = async (key: TicketKey) => (await bb.storage.kv.get<Record<string, string>>(viewedTag(key))) ?? {};

  function trackerFor(target: Job, github: ReturnType<typeof createGitHub>, signal: AbortSignal): Tracker {
    if (target.tracker.kind === "github") return githubTracker(github);
    if (target.tracker.kind === "ting") {
      const { item } = target.tracker;
      return boardTracker(async () => item);
    }
    const { directory, baseBranch } = target.tracker;
    return boardTracker((t) => markdownTicket(target.project, target.repository, directory, baseBranch, t, signal));
  }

  function buildDeps(target: Job, signal: AbortSignal, record: TingDeps["record"]): TingDeps {
    const threads = bb.sdk.threads;
    const github = createGitHub(target.repository, target.githubToken, signal);
    const remoteUrl = `https://github.com/${target.repository}.git`;
    async function defaultSource() {
      const project = await bb.sdk.projects.get({ projectId: target.project, signal });
      const source = project.sources.find((src) => src.isDefault);
      if (!source) throw new Error(`project ${target.project} has no default source`);
      return source;
    }
    async function availableSpecThread(id: string | null | undefined) {
      if (!id) return;
      try {
        const thread = await threads.get({ threadId: id, signal });
        if (thread.archivedAt == null) return id;
      } catch {
        signal.throwIfAborted();
      }
      log(`Spec thread ${id} unavailable. Starting a standalone implementation thread.`);
    }
    async function spawn(title: string, prompt: string, startedWith: ModelChoice, baseBranch: string, parentThreadId?: string) {
      const { hostId } = await defaultSource();
      const thread = await threads.spawn({
        projectId: target.project,
        ...execution(startedWith), // never bb's default mode: without the user's yes a worker stays in the workspace sandbox
        title,
        input: skillInput(prompt),
        ...workerParent(parentThreadId),
        environment: {
          type: "host",
          hostId,
          workspace: {
            type: "managed-worktree",
            baseBranch: { kind: "named", name: baseBranch },
          },
        },
      });
      return { threadId: String(thread.id), startedWith };
    }
    return {
      publication: target.specPr?.stack ? undefined
        : target.tracker.kind === "ting" ? target.specPr ? shared.publication(target.tracker.id, target.repository, target.specPr.branch) : undefined
        : target.tracker.kind === "github" ? issuePublication(target) : undefined,
      checkout: async () => (await defaultSource()).path,
      principles: async () => principlesFile((await settings.get()).principlesFile),
      tracker: trackerFor(target, github, signal),
      landed: plans.landed,
      pulls: github,
      git: createGit(remoteUrl, async () => target.githubToken, signal),
      log,
      record,
      agents: {
        spawnImplementer: async (ticket, prompt, effort, from, expectedTip, anchor) => {
          // A default base is local main when it is ahead of origin, and a pass would push those commits.
          // The full ref skips bb's host fetch, which the host's git login may not be allowed to make,
          // so Ting fetches with its own token first.
          const checkout = (await defaultSource()).path;
          const base = await fetchBranch(checkout, remoteUrl, target.githubToken, from, signal);
          const required = anchor ?? target.specPr?.docsCommit;
          if (required) await requirePlanningDocs(checkout, required, base);
          const expected = target.specPr?.managed?.expected ?? expectedTip;
          if (expected && base !== expected) throw new Error(`Remote ${from} moved. Expected ${expected}, fetched ${base}.`);
          const { startedWith, skills } = target.tracker.kind === "ting" ? await shared.newBuilder(target.tracker.id, effort, target.project)
            : { startedWith: { ...(await modelSettings()).builder, reasoningLevel: effort }, skills: await settingsSkills(target.project, "implement") };
          record(ticketRun(ticket), { type: "base", commit: base });
          const specThread = target.tracker.kind === "ting" ? shared.specThread(target.tracker.id) : target.specPr?.managed?.threadId;
          const parent = await availableSpecThread(specThread);
          const spawned = await spawn(`Ting ${runLabel(ticketRun(ticket))}: ${ticket.title}`.slice(0, 80),
            prompt(skills), startedWith, `refs/remotes/origin/${from}`, parent);
          return { ...spawned, skills, base };
        },
        spawnReviewer: async (ticket, implementerId, branch, round, prompt) => {
          const { startedWith, skills } = target.tracker.kind === "ting" ? await shared.newReviewer(target.tracker.id, target.project)
            : { startedWith: (await modelSettings()).reviewer, skills: await settingsSkills(target.project, "review") };
          return { ...await spawn(`Ting ${runLabel(ticketRun(ticket))} review ${round}`.slice(0, 80), prompt(skills), startedWith, branch, implementerId), skills };
        },
        waitIdle: (threadId, timeoutMs) => waitIdle(threads, threadId, timeoutMs, signal),
        waitReport: (threadId, timeoutMs) => waitReport(threads, { threadId, signal }, timeoutMs),
        async send(threadId, text, effort) {
          await threads.send({ threadId, ...(effort && { reasoningLevel: effort }), mode: "auto", input: skillInput(text) });
        },
        async output(threadId) {
          return (await readWorker(() => threads.output({ threadId, signal }), signal)).output ?? "";
        },
        workspace: (threadId) => readWorker(() => threadWorkspace(threadId, signal), signal),
        async evidenceProblem({ threadId }) {
          return evidenceProblem((await readWorker(() => threads.storageLocation({ threadId, signal }), signal)).storageRootPath);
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

  // A GitHub issue's pending publication, like a shared ticket's in the backlog database.
  const publicationKey = (project: string, t: RunTicket) => `publication:${jobKey(project, t)}`;
  function issuePublication(job: Job): PublicationStore {
    const key = publicationKey(job.project, job);
    return {
      load: async () => (await bb.storage.kv.get<PendingPublication>(key)) ?? null,
      save: (p) => bb.storage.kv.set(key, p),
      discard: () => bb.storage.kv.delete(key),
    };
  }

  /** Queue a run from the board or the nightly. Without new notes it first finishes what an earlier run was publishing. */
  async function enqueueRun(job: Job, releaseGate?: () => Promise<void>) {
    const interrupted = job.tracker.kind === "github" && !job.notes && (await bb.storage.kv.get<unknown>(publicationKey(job.project, job)));
    await enqueue({ ...job, resume: interrupted ? (await readRecord(job.project, job)) ?? undefined : undefined }, releaseGate);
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
   * What a working implementer has changed since the commit it started from, committed or not. Read through bb's
   * Git plugin, never by running git ourselves: the agent is still writing that worktree,
   * including its git config, so our own git there could be made to run its programs.
   */
  async function touchedFiles(threadId: string, baseCommit: string, signal: AbortSignal) {
    const thread = await bb.sdk.threads.get({ threadId, signal });
    if (!thread.environmentId) return []; // bb is still creating the worktree
    const res = await bb.sdk.plugins.callRpc({
      pluginId: "bb--git",
      method: "files",
      input: { environmentId: thread.environmentId, target: { type: "all", mergeBaseBranch: baseCommit }, ignoreWhitespace: false },
      outputSchema: gitFiles,
      signal,
    });
    if (res.outcome !== "available") throw new Error(`bb's Git plugin could not read the implementer's changes (${res.outcome})`);
    return res.files.map((f) => ({ path: f.path, additions: f.additions, deletions: f.deletions }));
  }

  const BASE_BRANCH = "main";
  const { projectRuns, allRuns, readRecord, writeRecord, saveRecord, invalidateRunsSoon, implementer } = createRunStore(bb);
  const { active, queued, hasRoom, inLine, startWaiting, enqueue, isBusy, specRun, stopSpec, stopJob, stopAll, dispose } = createRunQueue({
    async save(r) {
      await saveRecord(r);
      bb.rpc.experimental_invalidate(boardTag(r));
    },
    execute: executeJob,
    stopWorker,
    completed(job) {
      if (job.tracker.kind === "ting") {
        const { id } = job.tracker;
        shared.stats.finished(id);
        void shared.reconcile(undefined, id).then(() => shared.ended(id, !!job.reviewOnly)).catch(e => log(String(e)));
      }
      else shared.manager.refresh();
      // shortcut: not tried again after a failure or a restart, and the page then offers the click; retry if that happens often.
      void evidence.publishIfPrivate({ project: job.project, spec: job.spec, ticket: job.ticket })
        .then(() => bb.rpc.experimental_invalidate(["backlog"]))
        .catch(e => log(`${runLabel(job)} could not publish its evidence: ${e instanceof Error ? e.message : String(e)}`));
    },
    readTokens: waiting => Promise.all(waiting.map(({ tracker }) => tracker.kind === "ting" ? shared.readTokens(tracker.id) : null)),
    async notifyStopped(threadId, ticket) {
      await bb.sdk.threads.send({ threadId, mode: "auto", input: [{ type: "text", text: `${ticket} stopped`, mentions: [] }] });
    },
    slotsChanged: () => bb.rpc.experimental_invalidate([slotsTag, "backlog"]),
    onError: (error) => log(`Run failed: ${String(error)}`),
  });

  async function stopWorker(threadId: string) {
    try {
      const { status } = await bb.sdk.threads.get({ threadId });
      // An idle reviewer can still have sub-agents running.
      if (status !== "error") await bb.sdk.threads.stop({ threadId });
    } catch (error) {
      if (!(error instanceof experimental_BbHttpError && error.status === 404)) throw error;
    }
  }

  function specPrFor(target: Target, spec: { id: string; title: string } | null): SpecPr | null {
    if (target.pullRequests !== "spec" || spec === null) return null;
    return { branch: `ting/spec-${spec.id}`, title: spec.title, base: BASE_BRANCH };
  }

  const {
    trackerKey, savedTracker, requireTracker, boardFor, ticketCodeFor, suggestTracker, markdownTicket,
    runContext, pageRun, ticketRunId, githubProjects, projectTarget,
  } = createTrackers(bb, projectRuns, isBusy, readDraft);

  const { handlers: skillHandlers, skillCatalog, workerSkills, planningCommands } = skillsService(bb, {
    defaults: async () => executionSchema.parse(await settings.get()), trackerKey, savedTracker, now: () => new Date(),
  });

  /** A planning skill's command in Claude Code. Throws when the project lacks the skill. */
  const claudeCommand = async (project: string, skill: PlanningSkill) => (await planningCommands(project, CLAUDE, [skill]))[0]!;

  /** For GitHub issues and markdown tickets, which follow the settings and name no specialists. */
  const settingsSkills = (project: string, stage: "implement" | "review") => workerSkills(project, stage, { id: PROVIDER, name: PROVIDER }, []);

  const tokens = createTokenReader(bb, {
    async host(project) {
      const source = (await bb.sdk.projects.get({ projectId: project })).sources.find(src => src.isDefault);
      if (!source) throw new Error(`Project ${project} has no default source`);
      return source.hostId;
    },
    models: modelSettings,
    changed: () => bb.rpc.experimental_invalidate(["backlog"]),
  });

  const shared = backlogService(bb, { requireTracker, isBusy, inLine, startWaiting, readRecord, enqueue, stopJob,
    async specialists(project) {
      const config = (await savedTracker(project))?.specialists ?? defaultSpecialists;
      if (!config.skills.length) return { ...config, skills: [] };
      const { skills } = await skillCatalog({ project });
      return { ...config, skills: config.skills.map(s => ({ ...s, description: skills.find(i => i.name === s.name)?.description ?? null })) };
    },
    modelSettings, workerSkills, planningCommands,
    logs: { claude: join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects"), codex: process.env.CODEX_HOME ?? join(homedir(), ".codex") },
    evidence: {
      unpublished: key => evidence.unpublished(key),
      inspect: key => evidence.inspect(key),
      // The pages of GitHub issues and markdown tickets publish here too, and name a ticket the way their board does.
      setAutoPublish: wanted => evidence.setAutoPublish(wanted),
      publish: async ({ spec, ...key }, digest) => evidence.publish(await evidenceKey({ ...key, spec: spec! }), digest),
    },
    async fetchBase(project, repository, githubToken, base) {
      const source = (await bb.sdk.projects.get({ projectId: project })).sources.find(src => src.isDefault);
      if (!source) throw new Error(`Project ${project} has no default source`);
      return fetchBranch(source.path, `https://github.com/${repository}.git`, githubToken, base);
    },
    finalReviewer: {
      async fetch(c, signal) {
        const source = (await bb.sdk.projects.get({ projectId: c.project, signal })).sources.find(src => src.isDefault);
        if (!source) throw new Error(`Project ${c.project} has no default source`);
        const { path } = source;
        const remoteUrl = `https://github.com/${c.repository}.git`;
        const git = createGit(remoteUrl, async () => c.githubToken, signal);
        const trunk = await fetchBranch(path, remoteUrl, c.githubToken, c.base, signal);
        const tip = await fetchPull(path, remoteUrl, c.githubToken, c.number, signal);
        if (tip !== c.tip) throw new Error(`PR #${c.number} moved. Expected ${c.tip}, fetched ${tip}.`);
        await refuseOwnAgentConfig(git, path, c, tip);
        // The base branch already has a merged PR's changes, so that one is compared with the base it merged into.
        return { path, base: c.merged && c.baseCommit ? c.baseCommit : trunk, since: c.since && await git.isAncestor(path, c.since, tip) ? c.since : null };
      },
      async untouched(threadId, commit, signal) {
        const git = createGit("", async () => "", signal);
        const { path } = await readWorker(() => threadWorkspace(threadId, signal), signal);
        return await git.isClean(path) && await git.head(path) === commit;
      },
    },
    tokens,
    capacity: hasRoom,
    async stopManaged(id, session) {
      const job = [...queued(), ...[...active.values()].map(a => a.job)].find(j =>
        j.manager === session && j.tracker.kind === "ting" && j.tracker.id === id);
      if (job) await stopJob(job.project, job);
    },
  });

  /** Each active run's record changes, one at a time and in order, so it is never written out of order. */
  const recordQueues = new Map<string, ReturnType<typeof serial>>();

  const view = (r: RunRecord) => ({ ...r, interrupted: r.phase !== "done" && !isBusy(r.project, r) });

  const acquire = publicationQueue();
  const evidence = evidenceService(bb, {
    tracker: requireTracker, acquire,
    async change(key) {
      if (key.spec && /^S-\d+$/.test(key.spec) && /^T-\d+$/.test(key.ticket)) return shared.passedChange(key);
      return passedChange(await readRecord(key.project, key));
    },
    async title(key) {
      if (key.spec && /^S-\d+$/.test(key.spec) && /^T-\d+$/.test(key.ticket))
        return shared.evidenceTitle(Number(key.ticket.slice(2)));
      const board = await boardFor(key.project);
      return (await board.read.getTicket(key.spec ?? "", key.ticket)).title;
    },
    async pull(key, repo) {
      if (key.spec && /^S-\d+$/.test(key.spec) && /^T-\d+$/.test(key.ticket))
        return shared.codePull(key.spec, key.ticket, key.project, repo);
      const run = await readRecord(key.project, key);
      if (run?.outcome?.kind === "pass") return run.outcome.pr;
      const board = await boardFor(key.project, AbortSignal.timeout(30000));
      return (await board.read.getTicket(key.spec ?? "", key.ticket)).pr?.number;
    },
  });
  const evidenceKey = async (k: TicketKey) => ({ project: k.project, ...await pageRun(k.project, k.spec, k.ticket) });
  async function executeJob(job: Job, signal: AbortSignal) {
    const k = jobKey(job.project, job);
    const changes = serial((error) => log(`${runLabel(job)} could not save its run record: ${error instanceof Error ? error.message : String(error)}`));
    recordQueues.set(k, changes);
    const record: TingDeps["record"] = (t, event) => {
      changes.run(async () => {
        const current = (await readRecord(job.project, t)) ?? queuedRecord(job.project, t, job.notes, new Date().toISOString());
        const next = applyEvent(current, event, new Date().toISOString());
        await saveRecord(next);
        if (job.tracker.kind === "ting") shared.stats.track(job.tracker.id, next);
        if (job.tracker.kind === "ting" && ["started", "implementer", "review-started", "fixing", "publishing-wait", "reconciling", "pushing", "done"].includes(event.type)) {
          bb.rpc.experimental_invalidate(["backlog"]);
        }
        if (event.type === "started" || event.type === "done") bb.rpc.experimental_invalidate(boardTag({ project: job.project }));
      });
    };
    let release: (() => void) | undefined;
    try {
      const resolve = job.resolveTarget;
      if (resolve) job.specPr = resolve();
      const deps = buildDeps(job, signal, record);
      if (resolve) deps.reservePublication = async () => {
        release ??= await acquire(job.repository, job.spec!, signal);
        return resolve();
      };
      const prior = job.reviewOnly;
      const cutOff = job.carryOn;
      if (cutOff) {
        const owner = await bb.sdk.threads.get({ threadId: cutOff.implementer!.threadId, signal });
        if (owner.projectId !== job.project || owner.archivedAt != null) throw new Error("The implementation thread is no longer available to continue.");
      }
      if (prior) {
        const owner = await bb.sdk.threads.get({ threadId: prior.implementer!.threadId, signal });
        if (owner.status !== "idle" || owner.projectId !== job.project || owner.archivedAt != null)
          throw new Error("The implementation thread is no longer available for review.");
      }
      const specialists = job.tracker.kind === "ting" ? shared.specialists(job.tracker.id) : null;
      const before = cutOff ?? prior;
      // Checked when it was queued, but it can have waited in line since. Finishing a publication needs no workers.
      const onlyVerdict = prior && !job.specPr;
      if (onlyVerdict) await (job.tracker.kind === "ting" ? shared.newReviewer(job.tracker.id, job.project) : settingsSkills(job.project, "review"));
      else if (job.tracker.kind !== "ting") for (const stage of ["implement", "review"] as const) await settingsSkills(job.project, stage);
      else if (!job.resume) await shared.requireWorkers(job.tracker.id, job.project, before);
      const skills = before && !onlyVerdict ? await (job.tracker.kind === "ting" ? shared.builderSkills(job.tracker.id, job.project, before) : settingsSkills(job.project, "implement")) : undefined;
      const result = await runIssue(
        deps,
        { effort: job.tracker.kind === "ting" ? await shared.builderEffort(job.tracker, before) : (await settings.get()).implementerReasoning, interfaceCheck: interfaceCheck((await savedTracker(job.project))?.specialists, specialists), captureRules: (await requireTracker(job.project)).evidence === "automatic" ? evidenceRules : undefined, maxIssues: MAX_ISSUES_CAP, baseBranch: job.trunk ?? (job.tracker.kind === "markdown" ? job.tracker.baseBranch : BASE_BRANCH), implementerTimeoutMs: 2 * 60 * 60_000, fixTimeoutMs: 60 * 60_000, reviewerTimeoutMs: 45 * 60_000 },
        { ticket: job.ticket, spec: job.spec },
        signal,
        { notes: job.notes ?? undefined, resume: !!job.resume, specPr: job.specPr, carryOn: cutOff && {
          threadId: cutOff.implementer!.threadId, base: cutOff.baseCommit!, rounds: cutOff.rounds, after: cutOff.after, skills,
        }, reviewOnly: prior && {
          threadId: prior.implementer!.threadId, branch: prior.branch!, base: prior.baseCommit!, previousRounds: prior.rounds.length, rounds: prior.rounds, interfaceReview: interfaceReview(prior.rounds), skills,
        } },
      );
      if (job.tracker.kind === "ting" && result.outcome === "pass") {
        await changes.drained();
        shared.passed(job.tracker.id, job.repository, result.pr, publishedCommits(await readRecord(job.project, job)));
      }
      if (job.tracker.kind === "github" && result.outcome === "pass") await deps.publication!.discard();
      log(formatResult(result));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      log(`${runLabel(job)} run failed: ${reason}`);
      record(job, { type: "done", outcome: { kind: "fail", reason: reason.split("\n")[0]! } });
    } finally {
      release?.();
      recordQueues.delete(k);
      await changes.drained();
    }
  }

  // A fast Stop can reach idle before bb delivers the debounced event.
  bb.events.on("experimental_thread.events", async ({ thread }) => {
    const threadId = String(thread.id);
    if (!specRun(threadId)) return;
    if (thread.status === "stopping") return stopSpec(threadId);
    if (thread.status !== "idle") return;
    const [last] = await bb.sdk.threads.events.list({
      threadId, order: "desc", limit: "1", types: ["system/thread/interrupted", "turn/completed"],
    });
    if ((last?.type === "system/thread/interrupted" && last.data.reason === "manual-stop") ||
        (last?.type === "turn/completed" && last.data.status === "interrupted")) {
      await stopSpec(threadId, last.createdAt);
    }
  });

  // Follow each working implementer's thread: bb announces new events at most once a second per
  // thread; the new ones are folded into the run's rolling summary and the Run tab re-reads.
  bb.events.on("experimental_thread.events", ({ thread, sequence }) => {
    const threadId = String(thread.id);
    const k = [...active.keys()].find((key) => implementer(key) === threadId);
    const changes = k && recordQueues.get(k);
    const job = k && active.get(k)?.job;
    if (!k || !changes || !job) return;
    const { project } = job;
    changes.run(async () => {
      let r = await readRecord(project, job);
      if (!r || r.implementer?.threadId !== threadId || (r.latest?.seq ?? 0) >= sequence) return;
      const signal = AbortSignal.any([active.get(k)!.controller.signal, AbortSignal.timeout(20_000)]);
      try {
        r = await readImplementerEvents(r, (page) => bb.sdk.threads.events.list({ threadId, ...page, order: "asc", types: IMPLEMENTER_EVENT_TYPES, signal }));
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

  const draftKey = (threadId: string) => `draft:${threadId}`;
  async function readDraft(threadId: string): Promise<Draft | null> {
    const raw = await bb.storage.kv.get<unknown>(draftKey(threadId));
    return raw === undefined || raw === null ? null : draft.parse(raw);
  }
  async function saveDraft(d: Draft) {
    await bb.storage.kv.set(draftKey(d.threadId), d);
    // The first planning push can put the spec on the board before it has tickets.
    bb.rpc.experimental_invalidate([...draftTag(d), ...draftsTag(d), ...(d.stage === "build" || d.markdown?.published ? boardTag(d) : [])]);
  }

  const plans = createSpecThreads(bb, {
    requireTracker, readDraft, saveDraft, stopSpec, log, skillCommand: claudeCommand,
    async forgetDraft(d) {
      await bb.storage.kv.delete(draftKey(d.threadId));
      bb.rpc.experimental_invalidate([...draftTag(d), ...draftsTag(d), ...boardTag(d)]);
    },
  });

  // shortcut: reads every draft record on each call; index by project if drafts pile up into the hundreds.
  async function allDrafts(): Promise<Draft[]> {
    const keys = await bb.storage.kv.list(draftKey(""));
    const rows = await Promise.all(keys.map(key => bb.storage.kv.get<unknown>(key)));
    return rows.filter(row => row != null).map(row => draft.parse(row));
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
      if (d?.markdown) return;
      if (!d && (await savedTracker(String(project.id)))?.kind !== "github") return;
      const idea = thread.title ?? thread.titleFallback ?? "";
      const next = afterDispatch(d, input.blocks, { threadId, project: String(project.id), idea }, new Date().toISOString());
      if (next && next !== d && !shared.linkedPlan(threadId)) await saveDraft(next);
    })().catch((error: unknown) => bb.log.error(`draft for ${threadId} after dispatch: ${(error as Error).message}`));
    return { action: "proceed" };
  });

  bb.events.on("thread.idle", ({ thread }) => shared.stats.turnEnded(String(thread.id)));
  bb.events.on("thread.failed", ({ thread }) => shared.stats.turnEnded(String(thread.id)));
  bb.events.on("thread.active", ({ thread }) => {
    const threadId = String(thread.id);
    if (shared.linkedPlan(threadId)) return bb.rpc.experimental_invalidate(draftTag({ threadId }));
    void shared.answered(threadId).catch(e => bb.log.error(String(e)));
  });
  bb.events.on("thread.idle", async ({ thread, lastAssistantText }) => {
    const id = String(thread.id);
    if (shared.linkedPlan(id)) return bb.rpc.experimental_invalidate(draftTag({ threadId: id }));
    void shared.reconcile(id).catch(e => bb.log.error(String(e)));
    // The user may have answered while another message kept the thread at work.
    void shared.answered(id).catch(e => bb.log.error(String(e)));
    if (plans.isPending(id)) return plans.publish(id);
    const d = await readDraft(id);
    if (d?.markdown) return plans.publish(id);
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

  async function planTicket({ project, spec, ticket }: TicketKey, action: "grill" | "triage" | "split", skill: GrillSkill = DEFAULT_GRILL) {
    const t = await (await boardFor(project)).read.getTicket(spec, ticket);
    if (action === "triage" && !t.canTriage) {
      throw new experimental_PluginRpcRefusal({ code: "invalid", message: `Ticket ${t.label} is not awaiting triage or information in an open spec.` });
    }
    const split = action === "split";
    if (t.location.kind === "local") {
      if (!t.specThreadId) throw new experimental_PluginRpcRefusal({ code: "invalid", message: "This ticket has no open spec thread." });
      const target = `markdown ticket ${t.label} in ${t.location.path}`;
      const invoke = await claudeCommand(project, action === "grill" ? skill : split ? "to-tickets" : "triage");
      const steps = {
        grill: `Grill ${target} and record agreed changes in the ticket.`,
        triage: `Triage ${target}. Record the outcome by updating its Status: line using the project's triage labels. Keep triage notes in the file.`,
        split: `Split ${target} into smaller tickets that replace it in the same spec's issues folder. Update dependencies.`,
      };
      return plans.message(project, spec, t.specThreadId, `${invoke} ${steps[action]} ${shellGuidance}`);
    }

    if (t.location.kind !== "github") throw new Error("Open the Ting planning thread.");
    const target = `the ticket "${t.title}" in GitHub issue ${t.label} (${t.location.url})`;
    const where = t.parent ? ` Each new ticket belongs to the same spec (${t.parent.title}).` : "";
    const threadId = await startSkillThread({
      project, skill: split ? "to-tickets" : skill,
      argument: split ? `${target}: split it into smaller tickets that together replace it.${where}` : target,
      title: `${split ? "Split" : "Grill"}: ${t.title.slice(0, 60)}`,
    });
    return { threadId };
  }

  /** Start a Claude Code thread in the project's default checkout that runs `skill` on `argument`. */
  async function startSkillThread(p: { project: string; skill: Skill; argument: string; title: string }): Promise<string> {
    const project = await bb.sdk.projects.get({ projectId: p.project });
    const source = project.sources.find((src) => src.isDefault);
    if (!source) throw new experimental_PluginRpcRefusal({ code: "invalid", message: `${project.name} has no default source` });
    const thread = await bb.sdk.threads.spawn(skillThread({ ...p, invoke: await claudeCommand(p.project, p.skill), source }));
    return String(thread.id);
  }

  const readSignal = (signal: AbortSignal, ms = 30_000) => AbortSignal.any([signal, AbortSignal.timeout(ms)]);

  async function implement({ project, spec, tickets }: { project: string; spec: string; tickets: string[] }) {
    const { target, summary, specPr } = await runContext(project, spec, AbortSignal.timeout(60_000));
    if (target.tracker.kind === "markdown" && tickets.length !== 1) {
      throw new experimental_PluginRpcRefusal({ code: "invalid", message: "Choose one ticket at a time for a markdown spec." });
    }
    const ready: RunTicket[] = [];
    for (const id of tickets) {
      const run = ticketRunId(target.tracker.kind, spec, id);
      if (isBusy(project, run)) {
        if (run.spec !== null) throw new experimental_PluginRpcRefusal({ code: "conflict", message: `${runLabel(run)} is already queued or running` });
        continue;
      }
      const t = await summary(id);
      if (t.status !== "ready") throw new experimental_PluginRpcRefusal({ code: "invalid", message: `${t.label} is ${t.status}, not ready` });
      if (t.labels.includes("blocked")) throw new experimental_PluginRpcRefusal({ code: "invalid", message: `${t.label} is labelled blocked` });
      ready.push(run);
    }
    for (const run of ready) await enqueueRun({ ...target, ...run, notes: null, specPr });
    return { queued: ready.length };
  }

  bb.rpc.register(rpcContract, {
    ...shared.handlers,
    ...skillHandlers,
    async evidence(key) { return sendable(await evidence.inspect(await evidenceKey(key))); },
    async captureEvidence(key) { return evidence.capture(await evidenceKey(key)); },
    async stopSpec({ threadId }) {
      if (!(await readDraft(threadId))?.markdown) throw new Error("No markdown spec for this thread");
      await Promise.all([stopSpec(threadId), bb.sdk.threads.stop({ threadId })]);
      return null;
    },
    async dropSpec({ threadId }) {
      await plans.drop(threadId);
      return null;
    },
    async retryPlan({ threadId }) {
      await plans.publish(threadId);
      return null;
    },
    async newIdea({ project, idea, skill, shared: inBacklog, stacked }) {
      if (inBacklog) return shared.newIdea(project, idea, skill, stacked);
      const tracker = await requireTracker(project);
      if (tracker.kind !== "github") throw new Error("Start a spec from the shared backlog.");
      const threadId = await startSkillThread({ project, skill, argument: idea, title: `Idea: ${idea.slice(0, 60)}` });
      await saveDraft(startDraft({ threadId, project, idea }, new Date().toISOString()));
      return { threadId };
    },
    async draft({ threadId }) {
      const link = shared.linkedPlan(threadId);
      if (!link) {
        const worker = await shared.workerRow(threadId);
        return worker ? { worker } : readDraft(threadId);
      }
      const idle = !link.total && (await bb.sdk.threads.get({ threadId })).status === "idle";
      return { shared: { ...link, idle } };
    },
    async drafts({ project }) {
      return openDrafts(await allDrafts(), project);
    },
    async grillingLog({ project, spec }) {
      const d = draftForSpec(await allDrafts(), project, spec);
      if (!d) return null;
      return { threadId: d.threadId, idea: d.idea, createdAt: d.createdAt, entries: grillingLog(await conversation(d.threadId, AbortSignal.timeout(30_000))) };
    },
    async grillAgain({ project, spec, skill = DEFAULT_GRILL }) {
      const s = await (await boardFor(project)).read.getSpec(spec);
      if (s.location.kind === "local") {
        if (!s.specThreadId) throw new experimental_PluginRpcRefusal({ code: "invalid", message: "This spec has no open spec thread." });
        return plans.message(project, spec, s.specThreadId, `${await claudeCommand(project, skill)} Grill the spec in ${s.location.path} and record agreed changes there. ${shellGuidance}`);
      }
      if (s.location.kind !== "github") throw new Error("Open the Ting planning thread.");
      const threadId = await startSkillThread({
        project, skill, title: `Grill again: ${s.title.slice(0, 60)}`,
        argument: `the spec "${s.title}" in GitHub issue ${s.label.replace(/^spec /, "")} (${s.location.url})`,
      });
      return { threadId };
    },
    grillTicket: input => planTicket(input, "grill", input.skill),
    triageTicket: input => planTicket(input, "triage"),
    splitTicket: input => planTicket(input, "split"),
    async advanceDraft({ threadId }) {
      const d = await readDraft(threadId);
      if (!d) throw new experimental_PluginRpcRefusal({ code: "not_found", message: "This thread is not grilling an idea" });
      if (d.markdown) {
        await plans.advance(threadId);
        return null;
      }
      const { projectId } = await bb.sdk.threads.get({ threadId });
      const invoke = await claudeCommand(projectId, d.stage === "grilling" ? "to-spec" : "to-tickets");
      let step: { draft: Draft; prompt: string };
      try {
        step = d.stage === "grilling" ? writeSpec(d, invoke) : makeTickets(d, invoke);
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
          autoPublishes: await evidence.autoPublishes(p.id),
        })),
      );
    },
    async suggestTracker({ project }, ctx) {
      const signal = readSignal(ctx.experimental_signal);
      return suggestTracker(await bb.sdk.projects.get({ projectId: project, signal }));
    },
    async githubAccounts() {
      return ghAccounts();
    },
    async switchGithubAccount({ login }) {
      await switchAccount(login);
      log(`gh active account switched to ${login}`);
      // The tracker form suggests the active account.
      bb.rpc.experimental_invalidate([ghAccountsTag]);
      return null;
    },
    async specs({ project }, ctx) {
      const { kind, source, read } = await boardFor(project, readSignal(ctx.experimental_signal));
      return { kind, source, specs: await read.listSpecs() };
    },
    async search({ project, query }, ctx) {
      return (await boardFor(project, readSignal(ctx.experimental_signal))).read.search(query);
    },
    async spec({ project, spec }, ctx) {
      return (await boardFor(project, readSignal(ctx.experimental_signal))).read.getSpec(spec);
    },
    async ticket({ project, spec, ticket }, ctx) {
      return (await boardFor(project, readSignal(ctx.experimental_signal))).read.getTicket(spec, ticket);
    },
    async code(key, ctx) {
      return ticketCodeFor(key, readSignal(ctx.experimental_signal, 60_000));
    },
    async ticketChanges(input, ctx) {
      return shared.changesOfTicket(input, readSignal(ctx.experimental_signal, 60_000));
    },
    async specChanges(input, ctx) {
      return shared.changesOfSpec(input, readSignal(ctx.experimental_signal, 60_000));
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
      const running = active.get(jobKey(project, r));
      const working = (r.phase === "implementing" || r.phase === "fixing") && r.implementer && running;
      const record = view(r);
      if (!working || !r.implementer || !r.baseCommit) return { ...base, record, live: null };
      return { ...base, record, live: { files: await touchedFiles(r.implementer.threadId, r.baseCommit, AbortSignal.timeout(20_000)) } };
    },
    implement,
    async retry({ project, spec, ticket, notes }) {
      const signal = AbortSignal.timeout(60_000);
      const { target, summary, specPr } = await runContext(project, spec, signal);
      const run = ticketRunId(target.tracker.kind, spec, ticket);
      const t = await summary(ticket);
      if (t.status !== "failed") throw new experimental_PluginRpcRefusal({ code: "invalid", message: `${t.label} is ${t.status}; only a failed ticket can be retried` });
      if (isBusy(project, run)) throw new experimental_PluginRpcRefusal({ code: "conflict", message: `${t.label} is already queued or running` });
      const releaseGate = target.tracker.kind === "github"
        ? () => createGitHub(target.repository, target.githubToken, signal).removeLabel(Number(run.ticket), "needs-human")
        : undefined;
      await enqueueRun({ ...target, ...run, notes: notes.trim() || null, specPr }, releaseGate);
      return null;
    },
    async markResolved({ project, spec, ticket }) {
      const board = await boardFor(project, AbortSignal.timeout(60_000));
      if (board.kind !== "local") throw new experimental_PluginRpcRefusal({ code: "invalid", message: "A GitHub issue is resolved on GitHub: close it there" });
      const run = ticketRunId(board.kind, spec, ticket);
      const t = await board.read.getTicket(spec, run.ticket);
      if (t.status !== "failed") throw new experimental_PluginRpcRefusal({ code: "invalid", message: `${t.label} is ${t.status}; only a failed ticket can be marked resolved` });
      const r = await readRecord(project, run);
      if (!r) throw new Error(`${runLabel(run)} reads failed but has no run record`);
      await saveRecord(markResolved(r, new Date().toISOString()));
      bb.rpc.experimental_invalidate(boardTag({ project }));
      return null;
    },
    async stopRun({ project, spec, ticket }) {
      if (/^S-\d+$/.test(spec) && /^T-\d+$/.test(ticket)) return shared.stopRun({ project, spec, ticket });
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

  const afkQueue = (target: Target) => createGitHub(target.repository, target.githubToken, AbortSignal.timeout(60_000));

  /** A project's eligible afk issues, queued like the page's Implement. */
  async function queueProject(p: GithubProject, only?: number): Promise<number> {
    const target = await projectTarget(p);
    const picked = await selectIssues(afkQueue(target), (await settings.get()).maxIssues, only);
    const issueRun = (c: { number: number }): RunTicket => ({ ticket: String(c.number), spec: null });
    const fresh = picked.filter((c) => !isBusy(p.project, issueRun(c)));
    const github = afkQueue(target);
    for (const c of fresh) {
      const parent = target.pullRequests === "spec" ? await github.parentIssue(c.number) : null;
      const specPr = specPrFor(target, parent && { id: String(parent.number), title: parent.title });
      await enqueueRun({ ...target, ...issueRun(c), notes: null, specPr });
    }
    log(fresh.length ? `${p.name}: queued ${fresh.map((c) => `#${c.number}`).join(", ")}` : `${p.name}: no eligible afk issues`);
    return fresh.length;
  }

  bb.cli.register(
    defineCli({
      name: "wkng-ting",
      summary: "Turn afk GitHub issues into reviewed PRs with agent threads",
      commands: {
        ...shared.commands,
        run: cliCommand({
          summary: "Queue a markdown ticket from its spec thread or eligible afk GitHub issues",
          options: {
            project: { type: "string", description: "Only this bb project (proj_…), with the repo and gh account saved on the Ting page" },
            ticket: { type: "string", description: "Markdown ticket number in the current spec thread (e.g. 02)" },
            issue: { type: "integer", min: 1, max: 1_000_000, description: "Only this issue number, if it is eligible; needs --project" },
          },
          async run(input, ctx) {
            const { project, issue, ticket } = input.options;
            if (ticket !== undefined) {
              if (issue !== undefined) throw new PluginCliError("Choose either --ticket or --issue", { code: "invalid_value" });
              const draft = ctx.threadId && await readDraft(ctx.threadId);
              if (!draft || !draft.markdown || (project && project !== draft.project) || (ctx.projectId && ctx.projectId !== draft.project)) {
                throw new PluginCliError("Run --ticket in the markdown spec thread for this project.", { code: "invalid_value" });
              }
              await implement({ project: draft.project, spec: draft.markdown.slug, tickets: [ticket] });
              return { exitCode: 0, stdout: `Queued ${draft.markdown.slug}/${ticket}. Ting will report here.` };
            }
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
              lines.push(`${p.name} (${p.tracker.repository} as ${p.tracker.githubUser}${p.tracker.nightly ? ", nightly" : ""}${p.tracker.pullRequests === "spec" ? ", one PR per spec" : ""}):`);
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
              `Queued: ${queued().map(runLabel).join(", ") || "none"}`,
            ];
            return { exitCode: 0, stdout: [...head, ...logLines.slice(-100)].join("\n") };
          },
        }),
        stop: cliCommand({
          summary: "Stop every run and clear the queue: stops their threads and removes GitHub issues' in-progress labels",
          async run(_, ctx) {
            shared.requireNoOtherBoss(ctx.threadId);
            shared.stopRuns();
            if (!active.size && !queued().length) return { exitCode: 0, stdout: "No run in progress." };
            await stopAll();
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

  bb.background.schedule("ticket-sync", "*/5 * * * *", () => shared.reconcile());
  bb.background.schedule("ticket-stats", "*/5 * * * *", () => shared.stats.sync());
  // A run that waits for tokens goes on within a minute of the reset.
  bb.background.schedule("tokens", "* * * * *", () => shared.wakeForTokens());
  bb.background.schedule("spec-cleanup", "*/5 * * * *", plans.reconcile);

  // bb runs a missed schedule within seconds of starting. Once everything is settled, this process leaves no interrupted runs.
  let recovered = false, resumed = false;
  bb.background.schedule("recover-runs", "* * * * *", async () => {
    if (resumed) return;
    recovered ||= await recoverRuns({
      records: allRuns,
      isBusy: (r) => isBusy(r.project, r),
      stopWorker,
      async releaseIssue(r) {
        const tracker = await savedTracker(r.project);
        if (tracker?.kind !== "github") return;
        await createGitHub(tracker.repository, await ghToken(tracker.githubUser), AbortSignal.timeout(30_000)).removeLabel(Number(r.ticket), "in-progress");
      },
      async save(r) {
        await saveRecord(r);
        bb.rpc.experimental_invalidate([...boardTag(r), "backlog"]);
      },
      log,
    });
    if (!recovered) return;
    resumed = true; // a slow one must not overlap the next tick
    resumed = await shared.resume();
  });

  bb.background.schedule("nightly", "0 2 * * *", async () => {
    for (const p of (await githubProjects()).filter((p) => p.tracker.nightly)) {
      // One project's failure (say, a gh login gone) is logged and doesn't stop the others.
      await queueProject(p).catch((error: Error) => log(`${p.name}: nightly run failed: ${error.message}`));
    }
  });

  bb.onDispose(() => {
    shared.dispose();
    clearInterval(refresh);
    return dispose();
  });

  bb.log.info("loaded");
}
