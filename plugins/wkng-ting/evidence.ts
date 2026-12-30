import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { capturePrompt, evidenceBody, publishArtifacts, readPreview, type Snapshot } from "./evidence-files.ts";
import type { Evidence } from "./evidence-model.ts";
import { createGit, fetchBranch, githubRepository, originUrl } from "./git.ts";
import { createGitHub, githubRest } from "./github.ts";
import { ghToken } from "./trackers.ts";
import type { TrackerConfig } from "./rpc.ts";
import { PROVIDER } from "./skill-thread.ts";
import { runKey, type RunRecord, type RunTicket } from "./run-record.ts";
import { publicationQueue } from "./publication.ts";

type Key = RunTicket & { project: string };
/** `source`: who made the files. `ticketHead`: the ticket's own commit then, when Ting ran it. */
type Capture = Snapshot & { thread: string; source?: "implementer"; ticketHead?: string; url?: string; demo?: string | null; published?: string };
type Ref = { ref: string; sha: string; repo: { full_name: string } | null };
type Pull = { state: string; base: Ref; head: Ref; body: string | null };
const sameRepo = (p: Pull, repo: string) =>
  p.state === "open" && [p.head, p.base].every(ref => ref.repo?.full_name.toLowerCase() === repo.toLowerCase());

export function current(p: Pull, s: Snapshot) {
  return sameRepo(p, s.repo) && p.head.sha === s.head && p.base.sha === s.base;
}

/** The commit range a passed run put on its PR, and the thread that made it. */
export function passedChange(run: RunRecord | null) {
  const last = run?.rounds.at(-1);
  if (run?.outcome?.kind !== "pass" || !run.implementer || !run.baseCommit || !last?.pass || !last.commit) return null;
  return { pr: run.outcome.pr, thread: run.implementer.threadId, base: run.baseCommit, head: last.commit };
}

export function evidenceService(bb: BbPluginApi, ops: {
  tracker(project: string): Promise<TrackerConfig>;
  pull(key: Key, repo: string): Promise<number | undefined>;
  title(key: Key): Promise<string>;
  run(key: Key): Promise<RunRecord | null>;
  token?: typeof ghToken;
  upload?: typeof publishArtifacts;
  acquire: ReturnType<typeof publicationQueue>;
}) {
  const active = new Set<string>();
  const lock = publicationQueue();
  const storageKey = (k: Key) => `evidence:${k.project}:${runKey(k)}`;
  const invalidate = (key: Key) => bb.rpc.experimental_invalidate(["evidence:" + key.project]);
  async function target(key: Key) {
    const tracker = await ops.tracker(key.project);
    const mode = tracker.evidence ?? "off";
    const code = tracker.kind === "github" ? tracker : tracker.code;
    if (mode === "off" || !code) return { mode };
    const repo = code.repository;
    const pr = await ops.pull(key, repo);
    if (!pr) return { mode };
    const token = await (ops.token ?? ghToken)(code.githubUser);
    const api = githubRest(token, AbortSignal.timeout(60000), "/repos/" + repo);
    const get = () => api<Pull>("GET", "/pulls/" + pr);
    const contains = (commit: string, branch: string) =>
      createGitHub(repo, token, AbortSignal.timeout(60000)).contains(branch, commit);
    return { mode, repo, pr, token, get, contains };
  }

  /** The ticket's evidence: a capture of its present commit, else what its implementer left. */
  async function find(key: Key, t: { mode: string; repo: string; pr: number }): Promise<Capture | null> {
    const saved = await bb.storage.kv.get<Capture>(storageKey(key));
    const capture = saved && saved.repo === t.repo && saved.pr === t.pr ? saved : null;
    const change = passedChange(await ops.run(key));
    if (capture && (!capture.ticketHead || !change || capture.ticketHead === change.head)) return capture;
    if (t.mode !== "automatic" || change?.pr !== t.pr) return capture;
    return { repo: t.repo, pr: t.pr, base: change.base, head: change.head, ticketHead: change.head,
      label: runKey(key).replaceAll("/", "-"), thread: change.thread, source: "implementer" };
  }

  /** Later tickets on a shared PR leave evidence valid. New commits for this ticket, or a rewritten branch, do not. */
  async function holds(key: Key, c: Capture, t: { get(): Promise<Pull>; contains(commit: string, branch: string): Promise<boolean> }) {
    const change = passedChange(await ops.run(key));
    if (c.ticketHead && change && c.ticketHead !== change.head) return false;
    const p = await t.get();
    return sameRepo(p, c.repo) && (p.head.sha === c.head || await t.contains(c.head, p.head.ref));
  }

  async function exclusive(key: Key, fn: () => Promise<void>) {
    const id = storageKey(key);
    if (active.has(id)) throw Error("Evidence operation already running.");
    active.add(id);
    try { await fn(); } finally { active.delete(id); invalidate(key); }
    return null;
  }

  async function capture(key: Key) {
    return exclusive(key, async () => {
      const t = await target(key);
      if (!t.pr) throw Error("Enable evidence and link an open PR first.");
      const prior = await bb.storage.kv.get<Capture>(storageKey(key));
      if (prior) {
        const previous = await bb.sdk.threads.get({ threadId: prior.thread }).catch(() => null);
        if (previous && !["idle", "error"].includes(previous.status)) throw Error("Capture already running.");
      }
      const p = await t.get();
      const s: Snapshot = { repo: t.repo, pr: t.pr, base: p.base.sha, head: p.head.sha,
        label: runKey(key).replaceAll("/", "-") };
      if (!current(p, s)) throw Error("Capture requires an open PR within the configured repository.");
      const source = (await bb.sdk.projects.get({ projectId: key.project })).sources.find(x => x.isDefault);
      if (!source || githubRepository(await originUrl(source.path) ?? "")?.toLowerCase() !== t.repo.toLowerCase())
        throw Error("Check the project checkout and repository.");
      for (const ref of [p.base, p.head]) {
        if (await fetchBranch(source.path, "https://github.com/" + t.repo + ".git", t.token, ref.ref, AbortSignal.timeout(60000)) !== ref.sha)
          throw Error("PR moved. Capture again.");
      }
      const thread = await bb.sdk.threads.spawn({
        projectId: key.project, providerId: PROVIDER, permissionMode: "auto",
        title: "Evidence · " + s.label + " · PR #" + t.pr, prompt: capturePrompt(s, await ops.title(key)),
        environment: { type: "host", hostId: source.hostId, workspace: { type: "managed-worktree",
          baseBranch: { kind: "named", name: "refs/remotes/origin/" + p.head.ref } } },
      });
      const ticketHead = passedChange(await ops.run(key))?.head;
      await bb.storage.kv.set(storageKey(key), { ...s, thread: String(thread.id), ...(ticketHead && { ticketHead }) });
    });
  }

  async function inspect(key: Key): Promise<Evidence> {
    const t = await target(key);
    const mode = t.mode;
    if (mode === "off") return { mode, status: "off", message: "Enable PR evidence in project settings." };
    if (!t.pr) return { mode, status: "empty", message: "Link a pull request to capture evidence." };
    const c = await find(key, t);
    if (!c)
      return { mode, status: "empty", repo: t.repo, pr: t.pr, message: "No evidence yet. Capture it in a separate bb thread." };
    const info = { mode, repo: c.repo, pr: c.pr, thread: c.thread, base: c.base, head: c.head };
    try {
      const worker = await bb.sdk.threads.get({ threadId: c.thread });
      if (worker.status === "error" || worker.projectId !== key.project) throw Error("Capture interrupted.");
      if (worker.status !== "idle") return { ...info, status: "capturing", message: "Capturing evidence…" };
      if (!await holds(key, c, t)) return { ...info, status: "stale", message: "This ticket's commits changed, or the PR closed. Capture again before publishing." };
      // Ting checked the implementer's worktree before review, and bb removes it once the ticket passes.
      if (c.source !== "implementer") {
        if (!worker.environmentId) throw Error("Capture worktree unavailable.");
        const env = await bb.sdk.environments.get({ environmentId: worker.environmentId });
        const git = createGit("", async () => "");
        if (!env.path || await git.head(env.path) !== c.head || !(await git.isClean(env.path)))
          throw Error("The capture worktree differs from the captured commit.");
      }
      const location = await bb.sdk.threads.storageLocation({ threadId: c.thread });
      const preview = await readPreview(location.storageRootPath, c);
      if (c.url && c.published === preview.digest) return { ...info, preview, status: "published", message: "Published", url: c.url, ...(c.demo && { demo: c.demo }) };
      return { ...info, preview, status: "ready", message: "Ready to publish" };
    } catch (e) {
      if (c.source === "implementer" && e instanceof Error && "code" in e && e.code === "ENOENT")
        return { ...info, status: "empty", message: "The implementer left no evidence report. Capture it in a separate bb thread." };
      return { ...info, status: "error", message: "Check the capture thread and refresh. " +
        (e instanceof SyntaxError ? "Invalid evidence.json." : e instanceof Error ? e.message.slice(0, 170) : "Capture unavailable.") };
    }
  }

  async function publish(key: Key, digest: string) {
    return exclusive(key, async () => {
      const found = await target(key);
      const c = found.pr ? await find(key, found) : null;
      if (!c) throw Error("No capture.");
      const signal = AbortSignal.timeout(60000);
      const release = await lock(c.repo, String(c.pr), signal);
      try {
        const unlock = await ops.acquire(c.repo, key.spec ?? key.ticket, signal);
        try {
          const view = await inspect(key);
          if (view.status !== "ready" || !view.preview || view.preview.digest !== digest)
            throw Error("Evidence changed. Review the latest capture first.");
          const t = await target(key);
          if (t.repo !== c.repo || t.pr !== c.pr || !t.get || !await holds(key, c, t)) throw Error("PR changed. Check the evidence first.");
          const { url, demo } = await (ops.upload ?? publishArtifacts)(c, view.preview, t.token);
          const api = githubRest(t.token, AbortSignal.timeout(30000), "/repos/" + t.repo);
          const path = "/pulls/" + t.pr;
          if (!await holds(key, c, t)) throw Error("Artifact uploaded, but the ticket's commits changed or the PR closed, so its body was left alone.");
          const p = await api<Pull>("GET", path);
          await api("PATCH", path, { body: evidenceBody(p.body ?? "", c, view.preview, url, demo ?? undefined) });
          await bb.storage.kv.set(storageKey(key), { ...c, published: digest, url, demo });
        } finally { unlock(); }
      } finally { release(); }
    });
  }
  /** Whether the ticket has files that nobody published. It asks no other service, so it does not know whether they are out of date. */
  async function unpublished(key: Key) {
    const tracker = await ops.tracker(key.project);
    const mode = tracker.evidence ?? "off";
    const code = tracker.kind === "github" ? tracker : tracker.code;
    const pr = mode !== "off" && code ? await ops.pull(key, code.repository) : undefined;
    const c = pr ? await find(key, { mode, repo: code!.repository, pr }) : null;
    if (!c) return false;
    try {
      const location = await bb.sdk.threads.storageLocation({ threadId: c.thread });
      return (await readPreview(location.storageRootPath, c)).digest !== c.published;
    } catch {
      return false; // nothing here that could be published. The ticket's evidence view says why
    }
  }
  return { capture, inspect, publish, unpublished };
}
