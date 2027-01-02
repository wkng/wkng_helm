import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { capturePrompt, evidenceBody, noReport, publishArtifacts, readPreview, type Snapshot } from "./evidence-files.ts";
import type { AutoPublish, Evidence } from "./evidence-model.ts";
import { createGit, fetchBranch, githubRepository, originUrl } from "./git.ts";
import { createGitHub, githubRest } from "./github.ts";
import { ghToken } from "./trackers.ts";
import { evidenceTag, type TrackerConfig } from "./rpc.ts";
import { PROVIDER } from "./skill-thread.ts";
import { runKey, type PassedChange, type RunTicket } from "./run-record.ts";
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

export function evidenceService(bb: BbPluginApi, ops: {
  tracker(project: string): Promise<TrackerConfig>;
  pull(key: Key, repo: string): Promise<number | undefined>;
  title(key: Key): Promise<string>;
  /** The passed change whose code is on the ticket's PR. Null while the ticket has none. */
  change(key: Key): Promise<PassedChange | null>;
  token?: typeof ghToken;
  upload?: typeof publishArtifacts;
  acquire: ReturnType<typeof publicationQueue>;
}) {
  const active = new Set<string>();
  const lock = publicationQueue();
  const storageKey = (k: Key) => `evidence:${k.project}:${runKey(k)}`;
  const autoKey = (project: string) => `evidence-auto:${project}`;
  const invalidate = (key: Key) => bb.rpc.experimental_invalidate(["evidence:" + key.project, evidenceTag]);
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
    /** GitHub's "internal" is open to a whole enterprise, so it does not count. */
    const isPrivate = async () => (await api<{ visibility: string }>("GET", "")).visibility === "private";
    return { mode, repo, pr, token, get, contains, isPrivate };
  }

  type Target = { repo: string; pr: number; get(): Promise<Pull>; contains(commit: string, branch: string): Promise<boolean> };
  type Change = PassedChange | null;

  /** Whether a separate capture ended, or was stopped, before it saved a report. */
  async function leftNothing(c: Capture) {
    if (c.source === "implementer" || c.published) return false;
    try {
      if ((await bb.sdk.threads.get({ threadId: c.thread })).status !== "idle") return false;
      await readPreview((await bb.sdk.threads.storageLocation({ threadId: c.thread })).storageRootPath, c);
      return false;
    } catch (error) {
      // `inspect` shows any other error about this capture.
      return noReport(error);
    }
  }

  /** The ticket's evidence: a capture of its present commit that saved something, else what its implementer left. `older`: a capture that its present commit replaced. */
  async function find(key: Key, t: { mode: string; repo: string; pr: number }): Promise<{ capture: Capture | null; older: Capture | null; change: Change }> {
    const saved = await bb.storage.kv.get<Capture>(storageKey(key));
    const change = await ops.change(key);
    const own = t.mode === "automatic" && change?.pr === t.pr;
    const capture = saved && saved.repo === t.repo && saved.pr === t.pr && !(own && await leftNothing(saved)) ? saved : null;
    if (capture && (!capture.ticketHead || !change || capture.ticketHead === change.head)) return { capture, older: null, change };
    if (!own) return { capture, older: null, change };
    return { older: capture, change, capture: { repo: t.repo, pr: t.pr, base: change.base, head: change.head, ticketHead: change.head,
      label: runKey(key).replaceAll("/", "-"), thread: change.thread, source: "implementer" } };
  }

  /** Whether the ticket got newer code since. Later tickets on a shared PR do not count. */
  async function replaced(c: Capture, change: Change, t: Target) {
    if (!change || c.ticketHead === change.head) return false;
    // Captured before Ting had passed the ticket: the capture may already show the code that then passed.
    return !!c.ticketHead || (c.head !== change.head && !await t.contains(change.head, c.head));
  }

  /** Whether the PR still has the commit that the evidence shows, and no later code that Ting did not pass. A rewritten branch does not have it. */
  async function holds(p: Pull, c: Capture, change: Change, t: Target) {
    if (p.head.sha === c.head) return true;
    if (!await t.contains(c.head, p.head.ref)) return false;
    for (const commit of change?.later ?? [])
      if (await t.contains(commit, p.head.ref) && !await t.contains(commit, c.head)) return false;
    return true;
  }

  async function publishable(key: Key, c: Capture, t: Target) {
    const p = await t.get(), change = await ops.change(key);
    return sameRepo(p, c.repo) && !await replaced(c, change, t) && await holds(p, c, change, t);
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
      const ticketHead = (await ops.change(key))?.head;
      await bb.storage.kv.set(storageKey(key), { ...s, thread: String(thread.id), ...(ticketHead && { ticketHead }) });
    });
  }

  async function inspect(key: Key): Promise<Evidence> {
    const t = await target(key);
    const mode = t.mode;
    if (mode === "off") return { mode, status: "off", message: "Enable PR evidence in project settings." };
    if (!t.pr) return { mode, status: "empty", message: "Link a pull request to capture evidence." };
    const { capture: c, older, change } = await find(key, t);
    if (!c)
      return { mode, status: "empty", repo: t.repo, pr: t.pr, message: "No evidence yet. Capture it in a separate bb thread." };
    const info = { mode, repo: c.repo, pr: c.pr, thread: c.thread, base: c.base, head: c.head };
    const stale = (made: Capture, preview?: Evidence["preview"]): Evidence => ({ ...info, thread: made.thread, base: made.base, head: made.head, preview, status: "stale",
      message: "This ticket's code changed after this was made. Capture again before publishing.", url: made.url ?? older?.url });
    try {
      const worker = await bb.sdk.threads.get({ threadId: c.thread });
      if (worker.status === "error" || worker.projectId !== key.project) throw Error("Capture interrupted.");
      if (worker.status !== "idle") return { ...info, status: "capturing", message: "Capturing evidence…" };
      const location = await bb.sdk.threads.storageLocation({ threadId: c.thread });
      // Evidence that is out of date is so with or without its files.
      const files = await readPreview(location.storageRootPath, c).then(({ madeAt, ...preview }) => ({ madeAt, preview }), (error: unknown) => ({ error }));
      const preview = "error" in files ? undefined : files.preview;
      if (await replaced(c, change, t)) return stale(c, preview);
      if ("error" in files) throw files.error;
      // Without a passed run the ticket is being fixed, or its fix did not pass. What the builder saved since then shows code nobody reviewed.
      if (c.source === "implementer" && (change ? files.madeAt < change.since : files.preview.digest !== c.published)) return stale(c, preview);
      const p = await t.get();
      const published = !!c.url && c.published === preview!.digest;
      const done = (): Evidence => ({ ...info, preview, status: "published", message: "Published", url: c.url, ...(c.demo && { demo: c.demo }) });
      if (!sameRepo(p, c.repo)) return published ? done() : { ...info, preview, status: "closed", message: `PR #${c.pr} is closed, so nothing can be published to it.` };
      if (!await holds(p, c, change, t)) return stale(c, preview);
      if (published) return done();
      // Ting checked the implementer's worktree before review, and bb removes it once the ticket passes.
      if (c.source !== "implementer") {
        if (!worker.environmentId) throw Error("Capture worktree unavailable.");
        const env = await bb.sdk.environments.get({ environmentId: worker.environmentId });
        const git = createGit("", async () => "");
        if (!env.path || await git.head(env.path) !== c.head || !(await git.isClean(env.path)))
          throw Error("The capture worktree differs from the captured commit.");
      }
      return { ...info, preview, status: "ready", message: "Ready to publish" };
    } catch (e) {
      if (c.source === "implementer" && noReport(e))
        return older ? stale(older) : { ...info, status: "empty", message: "The implementer left no evidence report. Capture it in a separate bb thread." };
      return { ...info, status: "error", message: "Check the capture thread and refresh. " +
        (e instanceof SyntaxError ? "Invalid evidence.json." : e instanceof Error ? e.message.slice(0, 170) : "Capture unavailable.") };
    }
  }

  async function publish(key: Key, digest: string) {
    return exclusive(key, async () => {
      const found = await target(key);
      const c = found.pr ? (await find(key, found)).capture : null;
      if (!c) throw Error("No capture.");
      const signal = AbortSignal.timeout(60000);
      const release = await lock(c.repo, String(c.pr), signal);
      try {
        const unlock = await ops.acquire(c.repo, key.spec ?? key.ticket, signal);
        try {
          const view = await inspect(key);
          if (view.status === "published" && view.preview?.digest === digest) return;
          if (view.status !== "ready" || !view.preview || view.preview.digest !== digest)
            throw Error("Evidence changed. Review the latest capture first.");
          const t = await target(key);
          if (t.repo !== c.repo || t.pr !== c.pr || !t.get || !await publishable(key, c, t)) throw Error("PR changed. Check the evidence first.");
          const { url, demo } = await (ops.upload ?? publishArtifacts)(c, view.preview, t.token);
          const api = githubRest(t.token, AbortSignal.timeout(30000), "/repos/" + t.repo);
          const path = "/pulls/" + t.pr;
          if (!await publishable(key, c, t)) throw Error("Artifact uploaded, but the ticket's commits changed or the PR closed, so its body was left alone.");
          const p = await api<Pull>("GET", path);
          await api("PATCH", path, { body: evidenceBody(p.body ?? "", c, view.preview, url, demo ?? undefined) });
          await bb.storage.kv.set(storageKey(key), { ...c, published: digest, url, demo });
        } finally { unlock(); }
      } finally { release(); }
    });
  }

  /** The repository the user allowed. Another one needs a new choice, since an agent can change the project's repository. */
  const autoPublishes = async (project: string) => await bb.storage.kv.get<string | null>(autoKey(project)) ?? null;
  const setAutoPublish = ({ project, repository }: AutoPublish) => bb.storage.kv.set(autoKey(project), repository);

  /** Publishes the implementer's own evidence without asking, when the user turned that on and the repository is private. Anything else waits for the user's click. */
  async function publishIfPrivate(key: Key) {
    const t = await target(key);
    if (t.mode !== "automatic" || !t.pr || (await autoPublishes(key.project))?.toLowerCase() !== t.repo.toLowerCase()) return;
    const { capture: c } = await find(key, t);
    if (c?.source !== "implementer") return;
    const view = await inspect(key);
    if (view.status !== "ready" || view.thread !== c.thread || !await t.isPrivate()) return;
    await publish(key, view.preview!.digest);
  }

  /** Whether the ticket has files that nobody published. It asks no other service, so it does not know whether they are out of date. */
  async function unpublished(key: Key) {
    const tracker = await ops.tracker(key.project);
    const mode = tracker.evidence ?? "off";
    const code = tracker.kind === "github" ? tracker : tracker.code;
    const pr = mode !== "off" && code ? await ops.pull(key, code.repository) : undefined;
    const c = pr ? (await find(key, { mode, repo: code!.repository, pr })).capture : null;
    if (!c) return false;
    try {
      const location = await bb.sdk.threads.storageLocation({ threadId: c.thread });
      return (await readPreview(location.storageRootPath, c)).digest !== c.published;
    } catch (error) {
      // Nothing here that could be published. The ticket's evidence view says why.
      bb.log.debug(`${key.ticket} has no evidence to publish: ${error instanceof Error ? error.message : "unknown error"}`);
      return false;
    }
  }
  return { capture, inspect, publish, publishIfPrivate, autoPublishes, setAutoPublish, unpublished };
}
