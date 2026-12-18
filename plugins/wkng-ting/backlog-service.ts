import { cliCommand, type BbPluginApi } from "@get-bb/plugin-sdk";
import { createBacklog, migrations, runId, type StoredTicket } from "./backlog.ts";
import { githubRepository, originUrl } from "./git.ts";
import { defaultBranch } from "./remote-files.ts";
import type { TrackerConfig } from "./rpc.ts";
import type { Job } from "./run-queue.ts";
import type { RunRecord, RunTicket } from "./run-record.ts";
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
  async function start(id: number, project: string) {
    const spec = store.spec(id);
    if (spec.thread) return spec.thread;
    const source = (await bb.sdk.projects.get({ projectId: project })).sources.find(s => s.isDefault);
    if (!source) throw new Error("Choose a planning project with a checkout.");
    const thread = await bb.sdk.threads.spawn({
      projectId: project, providerId: PROVIDER, permissionMode: "auto",
      environment: { type: "host", hostId: source.hostId, workspace: { type: "managed-worktree", baseBranch: { kind: "default" } } },
      title: `Plan S-${id} · ${spec.title.slice(0, 60)}`,
      prompt: `Help me refine this shared Ting spec and split it into tickets. Ask questions first.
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
  };
}
