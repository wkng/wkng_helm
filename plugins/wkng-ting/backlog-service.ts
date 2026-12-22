import { cliCommand, type BbPluginApi } from "@get-bb/plugin-sdk";
import { createCodeReader, type TicketCode } from "./code.ts";
import { createBacklog, migrations, runId, type StoredTicket } from "./backlog.ts";
import { readSpecPull, openPlanningDraft } from "./shared-pr.ts";
import { ticketStack } from "./stack.ts";
import { createGitHub } from "./github.ts";
import { createGit, fetchBranch, githubRepository, originUrl } from "./git.ts";
import { defaultBranch } from "./remote-files.ts";
import type { TrackerConfig } from "./rpc.ts";
import type { Job } from "./run-queue.ts";
import type { PublicationStore, SpecPr } from "./ting.ts";
import { requestedChanges, type RunRecord, type RunTicket } from "./run-record.ts";
import { importScratch } from "./scratch.ts";
import { scratchSource } from "./scratch-source.ts";
import { PROVIDER, planningGrill, planningStep, type GrillSkill } from "./skill-thread.ts";
import { ghToken } from "./trackers.ts";

export function backlogService(bb: BbPluginApi, ops: {
  requireTracker(project: string): Promise<TrackerConfig>;
  isBusy(project: string, ticket: RunTicket): boolean;
  readRecord(project: string, ticket: RunTicket): Promise<RunRecord | null>;
  enqueue(job: Job): Promise<void>;
  stopJob(project: string, ticket: RunTicket): Promise<void>;
}) {
  const db = bb.storage.database();
  bb.storage.migrate(db, migrations);
  const busy = (t: StoredTicket) => !!t.project && ops.isBusy(t.project, runId(t));
  const store = createBacklog(db, busy);
  const changed = () => bb.rpc.experimental_invalidate(["backlog"]);
  function saveSpec(input: Parameters<typeof store.saveSpec>[0], mode?: Parameters<typeof store.saveSpec>[1]) {
    const saved = store.saveSpec(input, mode);
    changed();
    return saved;
  }
  function saveTicket(input: Parameters<typeof store.saveTicket>[0]) {
    const saved = store.saveTicket(input);
    changed();
    return saved;
  }

  // Pre-migration specs only stored the thread ID. Resolve their original project
  // without rewriting existing assignments or making deleted threads fatal.
  const legacyProjects = new Map<string, string>();
  async function planningProject(spec: { planningProject: string | null; thread: string | null }) {
    if (spec.planningProject || !spec.thread) return spec.planningProject;
    const cached = legacyProjects.get(spec.thread);
    if (cached) return cached;
    try {
      const thread = await bb.sdk.threads.get({ threadId: spec.thread });
      legacyProjects.set(spec.thread, thread.projectId);
      return thread.projectId;
    } catch {
      return null;
    }
  }

  async function backlog() {
    return Promise.all(store.list().map(async s => ({
      ...s, planningProject: await planningProject(s), tickets: await Promise.all(s.tickets.map(async t => {
        const run = t.project && await ops.readRecord(t.project, runId(t));
        const running = busy(t);
        const result = !run ? null : running ? run.phase : t.status === "done" ? null
          : requestedChanges(run.outcome) ? "Changes requested" : run.outcome?.kind === "approved" ? "Approved"
          : run.outcome?.kind === "fail" ? run.outcome.reason
          : run.outcome?.kind === "pass" ? null : run.outcome?.kind ?? "Interrupted";
        return { ...t, running, result };
      })),
    })));
  }

  async function destination(project: string) {
    const config = await ops.requireTracker(project);
    const code = config.kind === "github" ? { ...config, baseBranch: null } : config.code;
    if (!code) throw new Error("Set a repository and GitHub account in the target project's settings.");
    const source = (await bb.sdk.projects.get({ projectId: project })).sources.find(s => s.isDefault);
    if (!source || githubRepository(await originUrl(source.path) ?? "")?.toLowerCase() !== code.repository.toLowerCase()) {
      throw new Error("The project checkout and configured repository must match.");
    }
    const githubToken = await ghToken(code.githubUser);
    const base = code.baseBranch ?? await defaultBranch(code.repository, githubToken, AbortSignal.timeout(30000));
    return { code, githubToken, base };
  }

  async function runTicket({ id, revision, retry }: { id: number; revision: number; retry?: { project: string; spec: number; notes: string } }) {
    const { project, specThread: planner } = store.prepareRun(id);
    if (store.ticket(id).revision !== revision) throw new Error("Ticket changed. Reload before running.");
    if (retry) {
      const t = store.ticket(id);
      if (project !== retry.project || t.spec !== retry.spec || !retry.notes.trim()) throw new Error("Check the project, spec and retry notes.");
      const previous = await ops.readRecord(project, runId(t));
      if (previous?.outcome?.kind !== "stopped" && previous?.outcome?.kind !== "fail" && previous?.outcome?.kind !== "changes")
        throw new Error("Only stopped or failed tickets can be retried.");
    }
    const { code, githubToken, base } = await destination(project);
    const parent = store.ticket(id).spec;
    const initial = store.runBranch(parent, project, code.repository, base);
    if (!initial.planningPr && planner) {
      const thread = await bb.sdk.threads.get({ threadId: planner }).catch(() => null);
      if (thread?.projectId === project && thread.environmentId) {
        const env = await bb.sdk.environments.get({ environmentId: thread.environmentId }).catch(() => null);
        const branch = env?.isWorktree && env.branchName;
        if (branch && branch !== base && branch !== initial.branch) {
          const open = await createGitHub(code.repository, githubToken, AbortSignal.timeout(30000)).findOpenPullRequest(branch);
          if (open) throw new Error(`The planning branch has PR #${open.number}. Use Read spec → Link PR before starting tickets.`);
        }
      }
    }
    const { ticket, specThread } = store.prepareRun(id);
    const current = store.ticket(id);
    if (current.revision !== revision) throw new Error("Ticket changed. Reload before running.");
    if (current.pr && !current.pr.toLowerCase().startsWith(`https://github.com/${code.repository.toLowerCase()}/pull/`)) {
      throw new Error("This ticket already has a PR in a different repository.");
    }
    const interrupted = store.pending(id);
    const resolveTarget = () => {
      const target = runTarget(id, code.repository, githubToken, base);
      if (retry && !target.stack && !target.planningPr && !interrupted) throw new Error("Link the spec PR before retrying.");
      return target;
    };
    const specPr = resolveTarget();
    const resume = interrupted ? await ops.readRecord(project, runId(current)) ?? undefined : undefined;
    await ops.enqueue({
      resume, project, githubToken, repository: code.repository, tracker: { kind: "ting", item: ticket, id, specThread },
      pullRequests: "spec", specPr, resolveTarget, notes: retry?.notes ?? null, spec: ticket.spec, ticket: ticket.ticket,
    });
    changed();
    return null;
  }

  /** Where a ticket's reviewed work goes, from the backlog as it is now: dependencies may change while queued or under review. */
  function runTarget(id: number, repository: string, githubToken: string, base: string): SpecPr {
    const { title, project, ticket } = store.prepareRun(id);
    const plan = store.stackPlan(id, repository, base);
    return plan ? {
      branch: plan.branch, base, title: `${ticket.spec}/${ticket.ticket} · ${ticket.title}`,
      stack: ticketStack(plan, repository, githubToken, p => store.remember(id, repository, p.base, p.parentTip, p.tip, p.body)),
    } : { ...store.runBranch(store.ticket(id).spec, project, repository, base), title, base };
  }

  /** A single-PR ticket's pending publication. `passed` clears it together with the ticket's move to Review. */
  function publication(id: number, repository: string, branch: string): PublicationStore {
    return {
      async load() {
        const p = store.pending(id);
        if (!p) return null;
        if (p.repository.toLowerCase() !== repository.toLowerCase()) throw new Error("Restore the pending ticket’s repository.");
        return { branch, base: p.base, expected: p.parentTip, tip: p.tip, body: p.body };
      },
      async save(p) {
        store.forget(id);
        store.remember(id, repository, p.base, p.expected, p.tip, p.body);
      },
      async discard() { store.forget(id); },
    };
  }

  async function reReview(key: { project: string; spec: string; ticket: string }) {
    const t = store.ticket(Number(key.ticket.slice(2)));
    const id = runId(t);
    if (t.project !== key.project || id.spec !== key.spec || id.ticket !== key.ticket)
      throw new Error("Ticket assignment changed. Reopen this ticket.");
    const previous = await ops.readRecord(t.project, id);
    if (!previous?.implementer || !previous.branch || !previous.baseCommit || !previous.rounds.length || busy(t))
      throw new Error("No completed implementation is available for re-review.");
    const thread = await bb.sdk.threads.get({ threadId: previous.implementer.threadId });
    if (thread.projectId !== t.project || thread.archivedAt != null || thread.status !== "idle")
      throw new Error("Re-review needs an idle implementation thread with its worktree.");
    if (store.pending(t.id)) throw new Error("This ticket passed review, but publishing it was interrupted. Use Retry to finish it.");
    const { code, githubToken, base } = await destination(t.project);
    const resolveTarget = () => runTarget(t.id, code.repository, githubToken, base);
    const specPr = resolveTarget();
    const plan = store.spec(t.spec);
    if (store.ticket(t.id).revision !== t.revision || (await ops.readRecord(t.project, id))?.queuedAt !== previous.queuedAt)
      throw new Error("The ticket or run changed. Reopen it before re-review.");
    await ops.enqueue({ ...id, project: t.project, githubToken, repository: code.repository,
      tracker: { kind: "ting", id: t.id, specThread: plan.thread, item: {
        ...id, kind: "ting", title: t.title, text: t.body, specText: plan.body,
      } },
      pullRequests: "spec", specPr, resolveTarget, notes: null, reviewOnly: previous });
    changed();
    return null;
  }

  async function stopTicket({ id }: { id: number }) {
    const t = store.ticket(id);
    if (t.project) await ops.stopJob(t.project, runId(t));
    changed();
    return null;
  }

  const starting = new Map<number, Promise<string>>();
  async function start(id: number, project: string, skill?: GrillSkill) {
    const spec = store.spec(id);
    if (spec.thread) return spec.thread;
    project = spec.planningProject ?? project;
    const source = (await bb.sdk.projects.get({ projectId: project })).sources.find(s => s.isDefault);
    if (!source) throw new Error("Choose a planning project with a checkout.");
    const thread = await bb.sdk.threads.spawn({
      projectId: project, providerId: PROVIDER, permissionMode: "auto",
      environment: { type: "host", hostId: source.hostId, workspace: { type: "managed-worktree", baseBranch: { kind: "default" } } },
      title: `Plan S-${id} · ${spec.title.slice(0, 60)}`,
      prompt: `${planningGrill(skill)}
This thread owns Ting S-${id}. Use bb wkng-ting show-plan to read it. Keep specs and tickets in Ting even if this repository uses another tracker. Do not commit during grilling. Never push or create issues directly. At spec approval Ting can publish an approved documentation commit.
${spec.strategy === "stacked" ? "Ting will publish one stacked PR per ticket in each repository. Keep tickets independently reviewable and identify sequential dependencies." : ""}

${spec.title}
${spec.body}`,
    });
    const threadId = String(thread.id);
    store.attach(id, threadId, project);
    changed();
    return threadId;
  }
  function planSpec({ id, project, skill }: { id: number; project: string; skill?: GrillSkill }) {
    const existing = starting.get(id);
    if (existing) return existing;
    const task = start(id, project, skill).finally(() => starting.delete(id));
    starting.set(id, task);
    return task;
  }

  const dispatching = new Set<string>();
  async function planStep({ threadId, id, revision, step }: {
    threadId: string; id: number; revision: number; step: "to-spec" | "to-tickets";
  }) {
    if (dispatching.has(threadId)) throw new Error("Already sending a planning command.");
    dispatching.add(threadId);
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      if (thread.status !== "idle") throw new Error("Wait for the planning thread to finish.");
      const link = store.linkedPlan(threadId);
      if (!link || link.id !== id || link.revision !== revision || link.next !== step)
        throw new Error("The shared plan changed. Reopen it in Ting.");
      await bb.sdk.threads.send({ threadId, mode: "auto",
        input: [{ type: "text", text: planningStep(step, id, thread.providerId), mentions: [] }] });
      return null;
    } finally {
      dispatching.delete(threadId);
    }
  }

  const readiness = { type: "enum", values: ["ready", "todo"], description: "Skill assessment of implementation readiness" } as const;
  const publishing = new Set<number>();
  async function publishDocs(threadId: string, revision: number, commit: string) {
    const spec = store.forThread(threadId);
    if (spec.revision !== revision) throw new Error("Spec changed. Review show-plan first.");
    if (spec.docsPr) throw new Error(`Planning docs already published at ${spec.docsPr}`);
    if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error("Provide the full planning commit SHA.");
    if (publishing.has(spec.id)) throw new Error("Already publishing planning docs.");
    publishing.add(spec.id);
    try {
      const pending = store.recordDocs(spec.id, revision, commit, null);
      changed();
      const thread = await bb.sdk.threads.get({ threadId });
      if (!thread.environmentId) throw new Error("Missing planning environment.");
      const env = await bb.sdk.environments.get({ environmentId: thread.environmentId });
      if (!env.isWorktree || !env.path || env.status !== "ready") throw new Error("Use a ready planning worktree.");
      const path = env.path;
      const { code, githubToken, base } = await destination(thread.projectId);
      if (githubRepository(await originUrl(path) ?? "")?.toLowerCase() !== code.repository.toLowerCase())
        throw new Error("The planning worktree and configured repository must match.");
      const remote = `https://github.com/${code.repository}.git`;
      const signal = AbortSignal.timeout(60000);
      const pulls = createGitHub(code.repository, githubToken, signal);
      const git = createGit(remote, async () => githubToken, signal);
      const fetchTip = (branch: string) => fetchBranch(path, remote, githubToken, branch, signal);
      const number = await openPlanningDraft({ ...spec, base }, path, commit, await fetchTip(base), pulls,
        expected => git.push(path, commit, spec.branch, expected), () => fetchTip(spec.branch));
      const url = `https://github.com/${code.repository}/pull/${number}`;
      store.recordDocs(spec.id, pending.revision, commit, url);
      changed();
      return url;
    } catch (error) {
      throw new Error(`S-${spec.id} planning publication incomplete. Check show-plan, then retry publish-docs with the current revision. ${error instanceof Error ? error.message : error}`);
    } finally {
      publishing.delete(spec.id);
    }
  }

  const docsCommit = { type: "string", description: "Full SHA of the approved glossary and ADR commit to publish as a draft PR" } as const;
  async function linkSpecPr({ id, revision, project, url }: { id: number; revision: number; project: string; url: string }) {
    const { code, githubToken, base } = await destination(project);
    const link = await readSpecPull(id, project, code.repository, base, url, githubToken);
    if (publishing.has(id)) throw new Error("Wait for planning publication before linking.");
    store.linkPull(link, revision);
    changed();
    return link;
  }

  const commands = {
    "retry-ticket": cliCommand({
      summary: "Restart a stopped or failed ready ticket on its spec PR with recovery notes, or finish its interrupted publication",
      options: {
        spec: { type: "integer", required: true, min: 1, max: 1000000000, description: "Spec number" },
        ticket: { type: "integer", required: true, min: 1, max: 1000000000, description: "Ticket number" },
        revision: { type: "integer", required: true, min: 1, max: 1000000000, description: "Current ticket revision" },
        project: { type: "string", required: true, description: "Implementation project ID" },
        notes: { type: "string", required: true, description: "Recovery instructions for the new worker" },
      },
      async run({ options }) {
        await runTicket({ id: options.ticket, revision: options.revision, retry: options });
        return { exitCode: 0, stdout: `Queued S-${options.spec}/T-${options.ticket}` };
      },
    }),
    "link-pr": cliCommand({
      summary: "Link an existing open GitHub PR to a shared spec in its implementation project",
      options: {
        spec: { type: "integer", required: true, min: 1, max: 1000000000, description: "Spec number" },
        revision: { type: "integer", required: true, min: 1, max: 1000000000, description: "Current spec revision" },
        project: { type: "string", required: true, description: "Implementation project ID" },
        url: { type: "string", required: true, description: "Full GitHub PR URL" },
      },
      async run({ options }) {
        const link = await linkSpecPr({ ...options, id: options.spec });
        return { exitCode: 0, stdout: `S-${link.spec} · ${link.repository}#${link.number} · ${link.branch} → ${link.base} · ${link.anchor}` };
      },
    }),
    "import-scratch": cliCommand({
      summary: "Preview this project's .scratch plans or apply a reviewed preview to the shared Ting backlog",
      options: { apply: { type: "string", description: "Exact digest from the preview" } },
      async run(input, ctx) {
        if (!ctx.projectId) throw new Error("Run import-scratch in a bb thread in the source project.");
        const { files, labels, skipped } = await scratchSource(bb, ctx.projectId, ctx.signal);
        const { apply } = input.options;
        const { digest, summary } = importScratch(db, ctx.projectId, files, apply, labels);
        if (apply) changed();
        const lines = [`${ctx.projectId} · default checkout · ${apply ? "Import" : "Preview only"}`, summary];
        if (skipped.length) lines.push("Skipped unrelated paths", ...skipped);
        if (!apply && Object.keys(files).length) lines.push("After approval, run", `bb wkng-ting import-scratch --apply ${digest}`);
        return { exitCode: 0, stdout: lines.join("\n") };
      },
    }),
    "create-plan": cliCommand({
      summary: "Create a shared Ting spec linked to this bb thread",
      options: {
        title: { type: "string", required: true, description: "Spec title" },
        body: { type: "string", required: true, description: "Full spec text" },
        stacked: { type: "boolean", description: "Publish one stacked PR per ticket" },
      },
      async run(input, ctx) {
        if (!ctx.threadId) throw new Error("Run create-plan in a bb thread.");
        const spec = store.createPlan(ctx.threadId, { ...input.options, strategy: input.options.stacked ? "stacked" : "single" }, ctx.projectId ?? null);
        changed();
        return { exitCode: 0, stdout: `Created S-${spec.id}` };
      },
    }),
    "show-plan": cliCommand({
      summary: "Show this planning thread's Ting spec and tickets",
      async run(_, ctx) {
        const spec = store.forThread(ctx.threadId ?? "");
        const plan = store.list().find(s => s.id === spec.id);
        return { exitCode: 0, stdout: JSON.stringify({ ...plan, planningProject: spec.planningProject ?? ctx.projectId ?? null }) };
      },
    }),
    "save-plan": cliCommand({
      summary: "Save this planning thread's spec and optional new title",
      options: {
        revision: { type: "integer", required: true, min: 1, max: 1000000000, description: "Revision reviewed with show-plan" },
        "docs-commit": docsCommit,
        title: { type: "string", description: "Concise spec title" },
        body: { type: "string", required: true, description: "Full spec text" },
      },
      async run(input, ctx) {
        if (!ctx.threadId) throw new Error("Run save-plan in the linked planning thread.");
        const spec = store.forThread(ctx.threadId);
        const saved = saveSpec({ id: spec.id, revision: input.options.revision, title: input.options.title ?? spec.title, body: input.options.body }, "publish");
        const commit = input.options["docs-commit"];
        const url = commit && await publishDocs(ctx.threadId, saved.revision, commit);
        return { exitCode: 0, stdout: `Saved S-${spec.id}${url ? " · " + url : ""}` };
      },
    }),
    "publish-docs": cliCommand({
      summary: "Publish approved planning docs to the linked spec branch and open a draft PR",
      options: {
        revision: { type: "integer", required: true, min: 1, max: 1000000000, description: "Spec revision from show-plan" },
        "docs-commit": { ...docsCommit, required: true },
      },
      async run({ options }, ctx) {
        if (!ctx.threadId) throw new Error("Run publish-docs in the linked planning thread.");
        return { exitCode: 0, stdout: await publishDocs(ctx.threadId, options.revision, options["docs-commit"]) };
      },
    }),
    "triage-ticket": cliCommand({
      summary: "Set readiness for an existing To do or Ready ticket in this planning thread",
      options: {
        ticket: { type: "integer", required: true, min: 1, max: 1000000000, description: "Ticket number" },
        revision: { type: "integer", required: true, min: 1, max: 1000000000, description: "Ticket revision from show-plan" },
        status: { ...readiness, required: true },
        "assign-default": { type: "boolean", description: "Assign the planning project if unassigned" },
      },
      async run({ options }, ctx) {
        const spec = store.forThread(ctx.threadId ?? "");
        const ticket = store.ticket(options.ticket);
        if (ticket.spec !== spec.id || ticket.pr || !["todo", "ready"].includes(ticket.status))
          throw new Error("Choose a To do or Ready ticket without a PR in this spec.");
        const project = ticket.project ?? (options["assign-default"] ? spec.planningProject ?? ctx.projectId ?? null : null);
        if (!project && options.status === "ready") throw new Error("Assign a project before marking Ready.");
        const saved = saveTicket({ ...ticket, revision: options.revision, project, status: options.status });
        return { exitCode: 0, stdout: `T-${saved.id} · ${saved.status}` };
      },
    }),
    "add-ticket": cliCommand({
      summary: "Add a skill-triaged ticket to this planning thread's Ting spec",
      options: {
        title: { type: "string", required: true, description: "Ticket title" },
        body: { type: "string", required: true, description: "Ticket text" },
        status: readiness,
        after: { type: "integer", min: 1, max: 1000000000, description: "Prerequisite ticket number in this spec" },
      },
      async run(input, ctx) {
        const spec = store.forThread(ctx.threadId ?? "");
        const project = spec.planningProject ?? ctx.projectId ?? null;
        const status = project && input.options.status === "ready" ? "ready" : "todo";
        const saved = saveTicket({ ...input.options, spec: spec.id, project, status });
        return { exitCode: 0, stdout: `Created T-${saved.id}` };
      },
    }),
  };
  return {
    handlers: {
      backlog, runTicket, reReview, stopTicket, planSpec, planStep, linkSpecPr,
      async deleteBacklogItem(target: Parameters<typeof store.remove>[0]) {
        const id = target.kind === "spec" ? target.id : target.spec;
        const thread = store.spec(id).thread;
        if (starting.has(id) || publishing.has(id) || (thread && dispatching.has(thread)))
          throw new Error("Wait for the planning operation to finish before deleting.");
        store.remove(target);
        if (thread && target.kind === "spec") legacyProjects.delete(thread);
        changed();
        return null;
      },
      async saveSpec(input: Parameters<typeof saveSpec>[0]) { return saveSpec(input); },
      async saveTicket(input: Parameters<typeof saveTicket>[0]) { return saveTicket(input); },
    },
    commands, passed: store.passed, publication, linkedPlan: store.linkedPlan,
    async newIdea(project: string, idea: string, skill: GrillSkill, stacked = false) {
      const spec = saveSpec({ strategy: stacked ? "stacked" : "single", title: idea.trim().split("\n")[0].slice(0, 200), body: idea, planningProject: project }, "idea");
      try {
        return { threadId: await start(spec.id, project, skill) };
      } catch (error) {
        throw new Error(`Saved S-${spec.id} in Drafts. Open it to resume planning. ${error instanceof Error ? error.message : String(error)}`);
      }
    },
    async code(key: { project: string; spec: string; ticket: string }, signal: AbortSignal): Promise<TicketCode> {
      const t = store.ticket(Number(key.ticket.slice(2)));
      const none = (reason: string) => ({ source: null, reason, alsoResolves: [], files: [], truncated: false });
      if (key.spec !== runId(t).spec) return none("The ticket belongs to a different spec.");
      if (t.project !== key.project) return none("The ticket assignment changed. Reopen this ticket.");
      const tracker = await ops.requireTracker(key.project);
      const code = tracker.kind === "github" ? tracker : tracker.code;
      if (!code) return none("Set a repository in the target project to view code.");
      const number = store.codePull(t, code.repository);
      if (!number) return none(t.pr ? "The linked pull request belongs to a different repository." : "No pull request linked yet.");
      const reader = createCodeReader(code.repository, await ghToken(code.githubUser), signal);
      const diff = await reader.pullRequest(number);
      return { ...diff, sharedSpec: store.spec(t.spec).strategy === "single" ? key.spec : undefined, reason: null, alsoResolves: [] };
    },
  };
}
