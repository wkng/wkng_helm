import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { capturePrompt, evidenceBody, publishArtifacts, readPreview, type Snapshot } from "./evidence-files.ts";
import type { Evidence } from "./evidence-model.ts";
import { createGit, fetchBranch, githubRepository, originUrl } from "./git.ts";
import { githubRest } from "./github.ts";
import { ghToken } from "./trackers.ts";
import type { TrackerConfig } from "./rpc.ts";
import { PROVIDER } from "./skill-thread.ts";
import { runKey, type RunTicket } from "./run-record.ts";
import { publicationQueue } from "./publication.ts";

type Key = RunTicket & { project: string };
type Capture = Snapshot & { thread: string; url?: string; demo?: string | null; published?: string };
type Ref = { ref: string; sha: string; repo: { full_name: string } | null };
type Pull = { state: string; base: Ref; head: Ref; body: string | null };
export function current(p: Pull, s: Snapshot) {
  return p.state === "open" && p.head.sha === s.head && p.base.sha === s.base &&
    [p.head, p.base].every(ref => ref.repo?.full_name.toLowerCase() === s.repo.toLowerCase());
}

export function evidenceService(bb: BbPluginApi, ops: {
  tracker(project: string): Promise<TrackerConfig>;
  pull(key: Key, repo: string): Promise<number | undefined>;
  title(key: Key): Promise<string>;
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
    return { mode, repo, pr, token, get };
  }

  async function exclusive(key: Key, fn: () => Promise<void>) {
    const id = storageKey(key);
    if (active.has(id)) throw Error("Evidence operation already running.");
    active.add(id);
    try { await fn(); } finally { active.delete(id); invalidate(key); }
    return null;
  }

  async function capture(key: Key, automatic = false) {
    if (automatic && (await ops.tracker(key.project)).evidence !== "automatic") return null;
    return exclusive(key, async () => {
      const t = await target(key);
      if (!t.pr || (automatic && t.mode !== "automatic")) throw Error("Enable evidence and link an open PR first.");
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
      await bb.storage.kv.set(storageKey(key), { ...s, thread: String(thread.id) });
    });
  }

  async function inspect(key: Key): Promise<Evidence> {
    const t = await target(key);
    const mode = t.mode;
    if (mode === "off") return { mode, status: "off", message: "Enable PR evidence in project settings." };
    if (!t.pr) return { mode, status: "empty", message: "Link a pull request to capture evidence." };
    const c = await bb.storage.kv.get<Capture>(storageKey(key));
    if (!c || c.repo !== t.repo || c.pr !== t.pr)
      return { mode, status: "empty", repo: t.repo, pr: t.pr, message: "Capture mock evidence in a separate bb thread." };
    const info = { mode, repo: c.repo, pr: c.pr, thread: c.thread, base: c.base, head: c.head };
    try {
      const worker = await bb.sdk.threads.get({ threadId: c.thread });
      if (worker.status === "error" || worker.projectId !== key.project) throw Error("Capture interrupted.");
      if (worker.status !== "idle") return { ...info, status: "capturing", message: "Capturing evidence…" };
      if (!current(await t.get(), c)) return { ...info, status: "stale", message: "PR changed or closed. Refresh before publishing." };
      if (!worker.environmentId) throw Error("Capture worktree unavailable.");
      const env = await bb.sdk.environments.get({ environmentId: worker.environmentId });
      const git = createGit("", async () => "");
      if (!env.path || await git.head(env.path) !== c.head || !(await git.isClean(env.path)))
        throw Error("The capture worktree differs from the PR head.");
      const location = await bb.sdk.threads.storageLocation({ threadId: c.thread });
      const preview = await readPreview(location.storageRootPath, c);
      if (c.url && c.published === preview.digest) return { ...info, preview, status: "published", message: "Published", url: c.url, ...(c.demo && { demo: c.demo }) };
      return { ...info, preview, status: "ready", message: "Ready to publish" };
    } catch (e) {
      return { ...info, status: "error", message: "Check the capture thread and refresh. " +
        (e instanceof SyntaxError ? "Invalid evidence.json." : e instanceof Error ? e.message.slice(0, 170) : "Capture unavailable.") };
    }
  }

  async function publish(key: Key, digest: string) {
    return exclusive(key, async () => {
      const c = await bb.storage.kv.get<Capture>(storageKey(key));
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
          if (t.repo !== c.repo || t.pr !== c.pr || !t.get || !current(await t.get(), c)) throw Error("PR changed. Refresh first.");
          const { url, demo } = await (ops.upload ?? publishArtifacts)(c, view.preview, t.token);
          const api = githubRest(t.token, AbortSignal.timeout(30000), "/repos/" + t.repo);
          const path = "/pulls/" + t.pr;
          const p = await api<Pull>("GET", path);
          if (!current(p, c)) throw Error("Artifact uploaded for the previous commit. PR changed, so its body was left alone.");
          await api("PATCH", path, { body: evidenceBody(p.body ?? "", c, view.preview, url, demo ?? undefined) });
          await bb.storage.kv.set(storageKey(key), { ...c, published: digest, url, demo });
        } finally { unlock(); }
      } finally { release(); }
    });
  }
  return { capture, inspect, publish };
}
