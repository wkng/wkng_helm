// After a merge: at most one check to suggest, when reviews in the spec found the same kind of bug more than once.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { createBacklog, Suggestion } from "./backlog.ts";
import { suggestionPrompt } from "./prompts.ts";
import { liveParent, PROVIDER, workerParent } from "./skill-thread.ts";
import { isMergedSpec } from "./states.ts";
import { readWorker, waitIdle, WorkerEnded } from "./worker-status.ts";

const TIMEOUT_MS = 15 * 60_000;
const MAX_TRIES = 3;

/** A bug that a review in the spec found, in the reviewer's own words. */
export type FoundBug = { ticket: number | null; text: string };

/** What the comparison found, or null when no kind of bug came up twice, none of them is new or the answer is not valid. The first `own` bugs are the spec's. */
export function parseSuggestion(output: string, own: number, bugs: number): { bugs: number[]; what: string; title: string; body: string } | null {
  const line = (name: string) => new RegExp(`^${name}:[ \\t]*(.+)$`, "m").exec(output)?.[1]!.trim();
  const same = [...new Set([...(line("SAME") ?? "").matchAll(/\bB(\d+)\b/g)].map(m => Number(m[1])))];
  const what = line("WHAT"), title = line("TITLE"), body = /^TICKET:[ \t]*\n([\s\S]+)/m.exec(output)?.[1]!.trim();
  if (same.length < 2 || same.some(n => n < 1 || n > bugs) || !same.some(n => n <= own) || !what || !title || !body) return null;
  return { bugs: same, what: what.slice(0, 300), title: title.slice(0, 200), body: body.slice(0, 20_000) };
}

export function createSuggestions(bb: BbPluginApi, store: ReturnType<typeof createBacklog>, ops: {
  bugs(spec: number): FoundBug[];
  /** What reviews found in the project before they were done with this spec. */
  earlierBugs(spec: number, project: string): FoundBug[];
  settings(): Promise<{ model: string; reasoningLevel: string }>;
  planningProject(spec: { planningProject: string | null; thread: string | null }): Promise<string | null>;
  changed(): void;
}) {
  type Plan = ReturnType<typeof store.list>[number];
  const stopping = new AbortController();
  const { signal } = stopping;
  const tries = new Map<number, number>();
  let checking = false;

  function save(id: number, suggestion: Suggestion) {
    if (!store.list().some(s => s.id === id)) return; // deleted meanwhile
    store.saveSuggestion(id, suggestion);
    ops.changed();
  }

  /** Whether Ting has seen this spec merge and has not decided about a suggestion yet. */
  async function due(s: Plan) {
    const pulls = store.pullsOf(s);
    if (s.droppedAt || !pulls.length || !isMergedSpec({ tickets: s.tickets, pulls })) return false;
    const saved = store.suggestionOf(s.id);
    if (saved) return saved.status === "asking";
    const bugs = ops.bugs(s.id).length;
    return bugs > 1 || (bugs === 1 && (await earlier(s)).length > 0);
  }

  const projectOf = async (s: Plan) => s.tickets.find(t => t.project)?.project ?? await ops.planningProject(s);
  async function earlier(s: Plan) {
    const project = await projectOf(s);
    return project ? ops.earlierBugs(s.id, project) : [];
  }

  async function check() {
    if (checking) return;
    checking = true;
    try {
      for (const s of store.list()) if (!signal.aborted && await due(s)) await compare(s);
    } finally {
      checking = false;
    }
  }

  async function compare(s: Plan) {
    const bugs = ops.bugs(s.id), before = await earlier(s);
    const ticketProject = (n: number) => s.tickets.find(t => t.id === bugs[n - 1]?.ticket)?.project;
    let thread: string;
    try {
      // A restart may have cut off the wait, but never starts a second thread.
      const saved = store.suggestionOf(s.id);
      thread = saved?.status === "asking" ? saved.thread : await ask(s, bugs, before);
    } catch (error) {
      tries.set(s.id, (tries.get(s.id) ?? 0) + 1);
      bb.log.warn(`S-${s.id} suggestion not started: ${error instanceof Error ? error.message.split("\n")[0] : "unknown error"}`);
      if (tries.get(s.id)! >= MAX_TRIES) save(s.id, { status: "closed" });
      return;
    }
    const found = await answerOf(s, thread, bugs.length, bugs.length + before.length);
    if (signal.aborted) return; // the next start reads the answer
    if (!found) return save(s.id, { status: "closed" });
    const project = found.bugs.map(ticketProject).find(Boolean) ?? await ops.planningProject(s);
    save(s.id, { status: "open", times: found.bugs.length, what: found.what, title: found.title, body: found.body, project });
  }

  async function ask(s: Plan, bugs: FoundBug[], before: FoundBug[]) {
    const project = await projectOf(s);
    const source = project && (await bb.sdk.projects.get({ projectId: project })).sources.find(x => x.isDefault);
    if (!source) throw new Error("No project with a checkout.");
    const { model, reasoningLevel } = await ops.settings();
    const parent = await liveParent(bb, s.thread);
    signal.throwIfAborted();
    const thread = await bb.sdk.threads.spawn({
      projectId: project, providerId: PROVIDER, model, reasoningLevel, permissionMode: "auto",
      title: `Ting S-${s.id} repeated bugs`, prompt: suggestionPrompt(bugs, before), ...workerParent(parent),
      environment: { type: "host", hostId: source.hostId, workspace: { type: "managed-worktree", baseBranch: { kind: "default" } } },
    });
    save(s.id, { status: "asking", thread: String(thread.id) });
    return String(thread.id);
  }

  /** A suggestion is a bonus, so a thread that fails is not replaced: the spec then gets none. */
  async function answerOf(s: Plan, threadId: string, own: number, bugs: number) {
    const { threads } = bb.sdk;
    try {
      await waitIdle(threads, threadId, TIMEOUT_MS, signal);
      return parseSuggestion((await readWorker(() => threads.output({ threadId, signal }), signal)).output ?? "", own, bugs);
    } catch (error) {
      if (signal.aborted) return null;
      bb.log.warn(`S-${s.id} has no suggestion: ${error instanceof Error ? error.message.split("\n")[0] : "unknown error"}`);
      if (!(error instanceof WorkerEnded)) await threads.stop({ threadId }).catch(() => bb.log.warn(`Could not stop ${threadId}`));
      return null;
    } finally {
      if (!signal.aborted) await threads.archive({ threadId }).catch(() => bb.log.warn(`Could not archive ${threadId}`));
    }
  }

  return { check, dispose() { stopping.abort(); } };
}
