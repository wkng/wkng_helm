import { cliCommand, type BbPluginApi } from "@get-bb/plugin-sdk";
import { createCodeReader, type TicketCode } from "./code.ts";
import { createBacklog, migrations, runId, type StoredTicket } from "./backlog.ts";
import { githubRepository, originUrl } from "./git.ts";
import { defaultBranch } from "./remote-files.ts";
import type { TrackerConfig } from "./rpc.ts";
import type { Job } from "./run-queue.ts";
import type { RunRecord, RunTicket } from "./run-record.ts";
import { importScratch } from "./scratch.ts";
import { scratchSource } from "./scratch-source.ts";
import { PROVIDER } from "./skill-thread.ts";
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
  function saveSpec(input: Parameters<typeof store.saveSpec>[0]) {
    const saved = store.saveSpec(input);
    changed();
    return saved;
  }
  function saveTicket(input: Parameters<typeof store.saveTicket>[0]) {
    const saved = store.saveTicket(input);
    changed();
    return saved;
  }

  async function backlog() {
    return Promise.all(store.list().map(async s => ({
      ...s, tickets: await Promise.all(s.tickets.map(async t => {
        const run = t.project && await ops.readRecord(t.project, runId(t));
        const running = busy(t);
        const result = !run ? null : running ? run.phase : run.outcome?.kind === "fail" ? run.outcome.reason
          : run.outcome?.kind === "pass" ? null : run.outcome?.kind ?? "Interrupted";
        return { ...t, running, result };
      })),
    })));
  }

  async function runTicket({ id, revision }: { id: number; revision: number }) {
    const { project } = store.prepareRun(id);
    if (store.ticket(id).revision !== revision) throw new Error("Ticket changed. Reload before running.");
    const config = await ops.requireTracker(project);
    const code = config.kind === "github" ? { ...config, baseBranch: null } : config.code;
    if (!code) throw new Error("Set a repository and GitHub account in the target project's settings.");
    const source = (await bb.sdk.projects.get({ projectId: project })).sources.find(s => s.isDefault);
    if (!source || githubRepository(await originUrl(source.path) ?? "")?.toLowerCase() !== code.repository.toLowerCase()) {
      throw new Error("The project checkout and configured repository must match.");
    }
    const githubToken = await ghToken(code.githubUser);
    const base = code.baseBranch ?? await defaultBranch(code.repository, githubToken, AbortSignal.timeout(30000));
    const { branch, title, ticket } = store.prepareRun(id);
    const current = store.ticket(id);
    if (current.revision !== revision) throw new Error("Ticket changed. Reload before running.");
    if (current.pr && !current.pr.toLowerCase().startsWith(`https://github.com/${code.repository.toLowerCase()}/pull/`)) {
      throw new Error("This ticket already has a PR in a different repository.");
    }
    await ops.enqueue({
      project, githubToken, repository: code.repository, tracker: { kind: "ting", item: ticket, id },
      pullRequests: "spec", specPr: { branch, title, base }, notes: null, spec: ticket.spec, ticket: ticket.ticket,
    });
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
  async function start(id: number, project: string, skill: "grill-me" | "grill-with-docs" = "grill-me") {
    const spec = store.spec(id);
    if (spec.thread) return spec.thread;
    const source = (await bb.sdk.projects.get({ projectId: project })).sources.find(s => s.isDefault);
    if (!source) throw new Error("Choose a planning project with a checkout.");
    const thread = await bb.sdk.threads.spawn({
      projectId: project, providerId: PROVIDER, permissionMode: "auto",
      environment: { type: "host", hostId: source.hostId, workspace: { type: "managed-worktree", baseBranch: { kind: "default" } } },
      title: `Plan S-${id} · ${spec.title.slice(0, 60)}`,
      prompt: `Help me refine this shared Ting spec and split it into tickets. Ask questions first.
Use /${skill}, /to-spec and /to-tickets when requested. This thread already owns S-${id}. The Ting CLI below is its tracker even when the repo uses GitHub or legacy markdown. If tracker setup is missing, offer /setup-matt-pocock-skills in a separate project thread.
Keep planning in bb only. Do not write files, commit, push or create issues. After agreement, use
bb wkng-ting save-plan --body 'full spec text'
bb wkng-ting add-ticket --title 'title' --body 'description and acceptance criteria'
Tickets start unassigned. Use bb wkng-ting show-plan to check existing work before adding anything.

${spec.title}
${spec.body}`,
    });
    const threadId = String(thread.id);
    store.attach(id, threadId);
    changed();
    return threadId;
  }
  function planSpec({ id, project }: { id: number; project: string }) {
    const existing = starting.get(id);
    if (existing) return existing;
    const task = start(id, project).finally(() => starting.delete(id));
    starting.set(id, task);
    return task;
  }

  const commands = {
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
      },
      async run(input, ctx) {
        if (!ctx.threadId) throw new Error("Run create-plan in a bb thread.");
        const spec = store.createPlan(ctx.threadId, input.options);
        changed();
        return { exitCode: 0, stdout: `Created S-${spec.id}` };
      },
    }),
    "show-plan": cliCommand({
      summary: "Show this planning thread's Ting spec and tickets",
      async run(_, ctx) {
        const spec = store.forThread(ctx.threadId ?? "");
        return { exitCode: 0, stdout: JSON.stringify(store.list().find(s => s.id === spec.id)) };
      },
    }),
    "save-plan": cliCommand({
      summary: "Replace this planning thread's Ting spec body",
      options: { body: { type: "string", required: true, description: "Full spec text" } },
      async run(input, ctx) {
        const spec = store.forThread(ctx.threadId ?? "");
        saveSpec({ ...spec, body: input.options.body });
        return { exitCode: 0, stdout: `Saved S-${spec.id}` };
      },
    }),
    "add-ticket": cliCommand({
      summary: "Add an unassigned ticket to this planning thread's Ting spec",
      options: {
        title: { type: "string", required: true, description: "Ticket title" },
        body: { type: "string", required: true, description: "Ticket text" },
        after: { type: "integer", min: 1, max: 1000000000, description: "Prerequisite ticket number in this spec" },
      },
      async run(input, ctx) {
        const spec = store.forThread(ctx.threadId ?? "");
        const saved = saveTicket({ ...input.options, spec: spec.id, project: null, status: "todo" });
        return { exitCode: 0, stdout: `Created T-${saved.id}` };
      },
    }),
  };
  return {
    handlers: {
      backlog, runTicket, stopTicket, planSpec,
      async saveSpec(input: Parameters<typeof saveSpec>[0]) { return saveSpec(input); },
      async saveTicket(input: Parameters<typeof saveTicket>[0]) { return saveTicket(input); },
    },
    commands, passed: store.passed,
    async newIdea(project: string, idea: string, skill: "grill-me" | "grill-with-docs") {
      const spec = saveSpec({ title: idea.split("\n")[0].slice(0, 200), body: idea });
      try {
        return { threadId: await start(spec.id, project, skill) };
      } catch (error) {
        throw new Error(`Saved S-${spec.id} in Drafts. Open it to resume planning. ${error instanceof Error ? error.message : String(error)}`);
      }
    },
    async code(key: { project: string; spec: string; ticket: string }, signal: AbortSignal): Promise<TicketCode> {
      const t = store.ticket(Number(key.ticket.slice(2)));
      const none = (reason: string) => ({ source: null, reason, alsoResolves: [], files: [], truncated: false });
      if (key.spec !== runId(t).spec || !t.pr) return none("No pull request linked yet.");
      if (t.project !== key.project) return none("The ticket assignment changed. Reopen this ticket.");
      const tracker = await ops.requireTracker(key.project);
      const code = tracker.kind === "github" ? tracker : tracker.code;
      if (!code || !t.pr.toLowerCase().startsWith(`https://github.com/${code.repository.toLowerCase()}/pull/`))
        return none("The linked pull request belongs to a different repository.");
      const reader = createCodeReader(code.repository, await ghToken(code.githubUser), signal);
      return { ...(await reader.pullRequest(Number(t.pr.split("/").pop()))), reason: null, alsoResolves: [] };
    },
  };
}
