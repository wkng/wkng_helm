import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { PlanningSkill } from "./skill-thread.ts";
import type { Draft } from "./drafts.ts";
import { createGit, fastForwardSpec, planningCommit, ensurePlanningTip } from "./git.ts";
import { closeDraft, createGitHub } from "./github.ts";
import { dropPlan, publishPlan } from "./planning.ts";
import type { TrackerConfig } from "./rpc.ts";
import { createCodeReader } from "./code.ts";
import { specAction } from "./spec-rules.ts";
import { createSpecStore, type SpecState } from "./spec-store.ts";
import { ghToken } from "./trackers.ts";

const instructions = "Work only in this spec worktree. Commit your planning files here, including ignored tracker files if necessary. Never push or open a PR. Ting handles publication. When asked to implement a ticket, run `bb wkng-ting run --ticket NN` here and wait for Ting to report the result.";

export function createSpecThreads(bb: BbPluginApi, ops: {
  /** The skill's command in Claude Code. Throws when the project lacks the skill. */
  skillCommand(project: string, skill: PlanningSkill): Promise<string>;
  stopSpec(id: string): Promise<void>;
  log(message: string): void;
  requireTracker(project: string): Promise<TrackerConfig>;
  readDraft(id: string): Promise<Draft | null>;
  saveDraft(d: Draft): Promise<void>;
  forgetDraft(d: Draft): Promise<void>;
}) {
  const store = createSpecStore(bb.storage.kv);
  const { environments, threads } = bb.sdk;

  async function trackerFor(project: string) {
    const tracker = await ops.requireTracker(project);
    if (tracker.kind !== "local" || !tracker.code) throw new Error("Configure a GitHub repository and account for this markdown tracker first.");
    return { ...tracker.code, directory: tracker.directory };
  }

  // Keep idle notifications, retries and Drop in order for each thread.
  const pending = new Map<string, Promise<void>>();
  function schedule(id: string, action: () => Promise<void>) {
    const task = (pending.get(id) ?? Promise.resolve()).catch(() => {}).then(action);
    pending.set(id, task);
    return task.finally(() => {
      if (pending.get(id) === task) pending.delete(id);
    });
  }

  async function state(d: Draft) {
    const spec = await store.read({ project: d.project, spec: d.markdown!.slug });
    if (!spec || spec.specThreadId !== d.threadId) throw new Error("Spec thread registration missing");
    return spec;
  }

  async function tokenFor(project: string, repository: string) {
    const tracker = await trackerFor(project);
    if (tracker.repository !== repository) throw new Error(`Restore the tracker repository to ${repository} first.`);
    return ghToken(tracker.githubUser);
  }

  async function worktreePath(environmentId: string) {
    const env = await environments.get({ environmentId });
    if (!env.isWorktree || !env.path || env.status !== "ready") throw new Error("Spec worktree unavailable");
    return env.path;
  }

  function publish(id: string) {
    return schedule(id, async () => {
      const d = await ops.readDraft(id);
      if (!d?.markdown) return;
      const plan = d.markdown;
      try {
        const spec = await state(d);
        const path = await worktreePath(spec.environmentId);
        const change = await planningCommit(path, spec.branch, plan.baseCommit);
        if (!change || change.commit === plan.published || change.commit === spec.expectedTip) {
          if (d.running || plan.error) await ops.saveDraft({ ...d, running: false, markdown: { ...plan, error: null } });
          return;
        }
        const token = await tokenFor(d.project, spec.repository);
        const signal = AbortSignal.timeout(60_000);
        const git = createGit(`https://github.com/${spec.repository}.git`, async () => token, signal);
        const result = await publishPlan(d, spec, change, async (commit, branch) => {
          await git.push(path, commit, branch);
          if (spec.prNumber === null) await store.save({ ...spec, openingPr: true });
        }, createGitHub(spec.repository, token, signal));
        await store.save(result.spec);
        await ops.saveDraft(result.draft);
      } catch (error) {
        await ops.saveDraft({ ...d, running: false, markdown: { ...plan, error: String(error) } });
      }
    });
  }

  async function landed(id: string, commit: string) {
    let notice: string | null = null;
    await schedule(id, async () => {
      const d = await ops.readDraft(id);
      if (!d?.markdown) throw new Error("Missing markdown draft");
      const spec = await state(d);
      await store.save({ ...spec, expectedTip: commit, lastTicketCommit: commit });
      notice = await fastForwardSpec(await worktreePath(spec.environmentId), spec.branch, commit);
      if (!notice) await ops.saveDraft({ ...d, markdown: { ...d.markdown, published: commit } });
    });
    return notice;
  }

  async function reconcile() {
    for (const spec of await store.list()) {
      if (spec.prNumber === null) continue;
      try {
        const token = await tokenFor(spec.project, spec.repository);
        const reader = createCodeReader(spec.repository, token, AbortSignal.timeout(30_000));
        const { pr } = await reader.pullState(spec.prNumber);
        if (pr.number === spec.prNumber && specAction(pr.state) === "archive-and-delete-worktree") {
          await drop(spec.specThreadId, spec);
        }
      } catch (error) {
        ops.log(`Could not reconcile ${spec.repository}#${spec.prNumber}: ${error}`);
      }
    }
  }

  function drop(id: string, merged?: SpecState) {
    return schedule(id, async () => {
      const d = await ops.readDraft(id);
      // A previous cleanup may have deleted the draft before its final store write failed.
      if (merged && !d) {
        const current = await store.read(merged);
        if (current?.specThreadId === id && current.prNumber === merged.prNumber) await store.remove(current);
        return;
      }
      if (!d?.markdown) throw new Error("No markdown spec for this thread");
      const spec = await state(d);
      if (merged && spec.prNumber !== merged.prNumber) return;
      await ops.stopSpec(id);
      await dropPlan(spec, {
        async findDraft(branch) {
          const token = await tokenFor(d.project, spec.repository);
          const github = createGitHub(spec.repository, token, AbortSignal.timeout(30_000));
          return (await github.findOpenPullRequest(branch))?.number ?? null;
        },
        close: async n => closeDraft(spec.repository, await tokenFor(d.project, spec.repository), n, spec.branch),
        async archive(threadId) { await threads.archive({ threadId }); },
        async remove(environmentId) { await environments.delete({ environmentId }); },
      }, merged ? "merged" : "drop");
      await ops.forgetDraft(d);
      await store.remove(spec);
    });
  }

  async function sendPlanningCommand(draft: Draft, command: string) {
    const id = draft.threadId;
    const spec = await state(draft);
    const thread = await threads.get({ threadId: id });
    if (thread.environmentId !== spec.environmentId) throw new Error("The spec thread has moved out of its worktree.");
    await ensurePlanningTip(await worktreePath(spec.environmentId), spec.branch, spec.expectedTip ?? spec.lastTicketCommit ?? draft.markdown?.published);
    const text = `${command} Follow the skill's checks with me. ${instructions}`;
    await threads.send({ threadId: id, mode: "auto", input: [{ type: "text", text, mentions: [] }] });
  }

  async function message(project: string, slug: string, id: string, command: string) {
    await schedule(id, async () => {
      const draft = await ops.readDraft(id);
      if (draft?.project !== project || draft.markdown?.slug !== slug) throw new Error("Spec thread registration missing");
      await sendPlanningCommand(draft, command);
    });
    return { threadId: id };
  }

  function advance(id: string) {
    return schedule(id, async () => {
      const d = await ops.readDraft(id);
      if (!d?.markdown || d.running || d.stage === "build") throw new Error("No pending planning step");
      const path = `${d.markdown.directory}/${d.markdown.slug}`;
      const command = d.stage === "grilling" ? `${await ops.skillCommand(d.project, "to-spec")} Write ${path}/spec.md` : `${await ops.skillCommand(d.project, "to-tickets")} Split ${path}/spec.md into ${path}/issues/NN-title.md files`;
      await sendPlanningCommand(d, `${command}.`);
      await ops.saveDraft({ ...d, running: true });
    });
  }

  return {
    publish, reconcile, drop, advance, landed, message,
    isPending: (id: string) => pending.has(id),
  };
}
