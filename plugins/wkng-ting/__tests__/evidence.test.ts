import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { current, evidenceService } from "../evidence.ts";
import { capturePrompt, evidenceBody, evidenceProblem, readPreview } from "../evidence-files.ts";
import { publicationQueue } from "../publication.ts";
import { applyEvent, passedChange, queuedRecord, type RunRecord } from "../run-record.ts";

const snapshot = { repo: "team/app", pr: 12, base: "a".repeat(40), head: "b".repeat(40), label: "S-1-T-1" };
const report = { summary: "Count open only", before: "12 total", after: "3 open", verified: "mock", unverified: "production", mockOnly: true as const };
const ref = (sha: string) => ({ sha, ref: "branch", repo: { full_name: "team/app" } });
const pull = { state: "open", base: ref(snapshot.base), head: ref(snapshot.head), body: "## Summary\nIntro" };
const project = "proj_one";
const key = { project, spec: "S-1", ticket: "T-1" };

test("the capture prompt pins both commits and forbids publishing", () => {
  const prompt = capturePrompt(snapshot, "Inbox");
  for (const word of ["pr-evidence", snapshot.head, snapshot.base, "Inbox", "mock", "unverified", "Do not push"]) assert.ok(prompt.includes(word));
});

test("shared PR edits preserve other ticket sections and escape worker markdown", () => {
  const preview = { report: { ...report, before: "![file](./secret) @team" }, digest: "x", files: [] };
  const url = "https://github.com/team/app/pull/12/artifacts/3";
  const first = evidenceBody(pull.body, snapshot, preview, url);
  const both = evidenceBody(first, { ...snapshot, label: "S-1-T-2" }, preview, url);
  assert.equal(evidenceBody(both, snapshot, preview, url), both);
  assert.match(both, /Intro/);
  assert.match(both, /S-1-T-2/);
  assert.doesNotMatch(both, /!\[file\]|@team/);
  assert.equal(both.match(/^## Evidence$/gm)?.length, 1);
});

test("real output reaches the pull request as it was printed, and can't break out of its block", () => {
  const printed = "run 1   41 ms\n\n<!-- /ting-evidence:S-1-T-1 --></pre> @team";
  const preview = { report: { ...report, beforeOutput: "run 1   2,104 ms", afterOutput: printed }, digest: "x", files: [] };
  const url = "https://github.com/team/app/pull/12/artifacts/3";
  const body = evidenceBody(pull.body, snapshot, preview, url);
  assert.match(body, /<pre>run 1   2,104 ms<\/pre>/);
  assert.match(body, /run 1   41 ms\n\n/);
  assert.doesNotMatch(body, /@team/);
  assert.equal(evidenceBody(body, snapshot, preview, url), body);
});

test("moved bases and heads, forks and closed PRs invalidate approval", () => {
  assert.ok(current(pull, snapshot));
  for (const delta of [{ state: "closed" }, { head: ref(snapshot.base) }, { base: ref(snapshot.head) }, { head: { ...pull.head, repo: null } }])
    assert.ok(!current({ ...pull, ...delta }, snapshot));
});

test("the approved report is bound to the exact media, PR and base and excludes symlinks", async t => {
  const root = await mkdtemp(join(tmpdir(), "ting-preview-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "evidence.json");
  assert.match((await evidenceProblem(root))!, /no evidence\.json/);
  await writeFile(path, JSON.stringify({ ...report, mockOnly: false }));
  await assert.rejects(readPreview(root, snapshot), /mock/);
  assert.match((await evidenceProblem(root))!, /mockOnly: must be true/);
  await writeFile(path, JSON.stringify(report));
  assert.equal(await evidenceProblem(root), null);
  const first = await readPreview(root, snapshot);
  assert.notEqual(first.digest, (await readPreview(root, { ...snapshot, pr: 13 })).digest);
  await writeFile(join(root, "demo.html"), "<p>Example</p>");
  assert.notEqual(first.digest, (await readPreview(root, snapshot)).digest);
  await symlink(path, join(root, "before.png"));
  await assert.rejects(readPreview(root, snapshot));
});

test("live worktree preview and simulated publication require the same approved bytes", async t => {
  const root = await mkdtemp(join(tmpdir(), "ting-evidence-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const worktree = join(root, "app");
  const git = promisify(execFile);
  await git("git", ["init", "-q", worktree]);
  await git("git", ["-C", worktree, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "mock"]);
  const head = (await git("git", ["-C", worktree, "rev-parse", "HEAD"])).stdout.trim();
  const path = join(root, "evidence.json");
  await writeFile(path, JSON.stringify(report));
  let saved = { ...snapshot, head, thread: "thr_test" };
  let uploads = 0, edits = 0;
  const bb = { storage: { kv: { get: async () => saved, set: async (_: string, c: typeof saved) => { saved = c; } } },
    rpc: { experimental_invalidate() {} }, sdk: { threads: { get: async () => ({ status: "idle", projectId: project, environmentId: "env" }),
      storageLocation: async () => ({ storageRootPath: root }) }, environments: { get: async () => ({ path: worktree }) } } };
  const service = evidenceService(bb as unknown as BbPluginApi, {
    tracker: async () => ({ kind: "ting", code: { repository: snapshot.repo, githubUser: "test", baseBranch: null }, evidence: "manual", pullRequests: "spec" }),
    token: async () => "fixture", acquire: publicationQueue(), title: async () => "Test", pull: async () => 12,
    change: async () => null,
    upload: async () => { uploads++; return { url: "https://github.com/team/app/pull/12/artifacts/1", demo: null }; },
  });
  t.mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
    if (init.method === "PATCH") { edits++; assert.match(String(init.body), /Not verified/); }
    return Response.json({ ...pull, head: ref(head) });
  });
  const result = await service.inspect(key);
  assert.equal(result.status, "ready", result.message);
  await writeFile(path, JSON.stringify({ ...report, after: "changed" }));
  await assert.rejects(service.publish(key, result.preview!.digest), /changed/);
  assert.deepEqual([uploads, edits], [0, 0]);
  const fresh = await service.inspect(key);
  await service.publish(key, fresh.preview!.digest);
  assert.equal((await service.inspect(key)).status, "published");
  await service.publish(key, fresh.preview!.digest);
  assert.deepEqual([uploads, edits], [1, 1]);
});

/** T-1 passed at commit `head` on PR #12. Its implementer thread is archived and its worktree is gone. */
function passedRun(head: string): RunRecord {
  const now = "2026-01-01T00:00:00.000Z";
  const events: Parameters<typeof applyEvent>[1][] = [
    { type: "started" }, { type: "implementer", threadId: "thr_impl" }, { type: "base", commit: snapshot.base },
    { type: "review-started", round: 1, threadId: "thr_rev", commit: head, files: 1 },
    { type: "review", round: 1, pass: true, findings: "", look: [] }, { type: "done", outcome: { kind: "pass", pr: 12 } },
  ];
  return events.reduce((r, e) => applyEvent(r, e, now), queuedRecord(project, { spec: key.spec, ticket: key.ticket }, null, now));
}

async function implementerEvidence(t: TestContext, evidence: "manual" | "automatic") {
  const root = await mkdtemp(join(tmpdir(), "ting-own-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "evidence.json"), JSON.stringify(report));
  // A later ticket moved the PR to another tip. `onBranch` says whether T-1's commit is still in it.
  const state = { run: passedRun(snapshot.head), onBranch: true, open: true, uploaded: "", visibility: "public" };
  const captureRoot = await mkdtemp(join(tmpdir(), "ting-capture-"));
  t.after(() => rm(captureRoot, { recursive: true, force: true }));
  let saved: unknown, allowed: unknown;
  const bb = { log: { debug() {} }, storage: { kv: { get: async (k: string) => k.startsWith("evidence-auto:") ? allowed : saved,
    set: async (k: string, c: unknown) => { if (k.startsWith("evidence-auto:")) allowed = c; else saved = c; } } },
    rpc: { experimental_invalidate() {} }, sdk: { threads: {
      get: async ({ threadId }: { threadId: string }) => ({ status: "idle", projectId: project, environmentId: threadId === "thr_capture" ? "env" : null, archivedAt: 1 }),
      spawn: async () => assert.fail("no capture thread"),
      storageLocation: async ({ threadId }: { threadId: string }) => ({ storageRootPath: threadId === "thr_capture" ? captureRoot : (assert.equal(threadId, "thr_impl"), root) }) }, environments: { get: async () => ({ path: join(captureRoot, "app") }) } } };
  t.mock.method(globalThis, "fetch", async (url: string) => url.endsWith("/repos/team/app")
    ? state.visibility ? Response.json({ visibility: state.visibility }) : new Response("", { status: 502 })
    : Response.json(url.includes("/compare/")
    ? { status: state.onBranch ? "ahead" : "diverged" }
    : { ...pull, state: state.open ? "open" : "closed", head: ref("c".repeat(40)), base: ref("d".repeat(40)) }));
  const service = evidenceService(bb as unknown as BbPluginApi, {
    tracker: async () => ({ kind: "ting", code: { repository: snapshot.repo, githubUser: "test", baseBranch: null }, evidence, pullRequests: "spec" }),
    token: async () => "fixture", acquire: publicationQueue(), title: async () => "Test", pull: async () => 12, change: async () => passedChange(state.run),
    upload: async s => { state.uploaded = s.head; return { url: "https://github.com/team/app/pull/12/artifacts/1", demo: null }; },
  });
  return { root, state, service, save: (c: unknown) => { saved = c; }, captureRoot };
}

test("an implementer's own report is published for its commit without a capture thread, and outlives later tickets", async t => {
  const { service, state } = await implementerEvidence(t, "automatic");
  const view = await service.inspect(key);
  assert.equal(view.status, "ready", view.message);
  assert.equal(await service.unpublished(key), true);
  assert.deepEqual([view.base, view.head], [snapshot.base, snapshot.head]);
  await service.publish(key, view.preview!.digest);
  assert.equal(state.uploaded, snapshot.head);
  assert.equal((await service.inspect(key)).status, "published");
  assert.equal(await service.unpublished(key), false);
  // New commits for this ticket ask for approval again.
  state.run = passedRun("e".repeat(40));
  assert.equal((await service.inspect(key)).status, "ready");
});

test("without a click, only an implementer's valid report is published, in the private repository the user allowed", async t => {
  const { service, state, root, save, captureRoot } = await implementerEvidence(t, "automatic");
  state.visibility = "private";
  for (const repository of [undefined, null, "team/other"]) {
    if (repository !== undefined) await service.setAutoPublish({ project, repository });
    await service.publishIfPrivate(key);
  }
  assert.equal(state.uploaded, "");
  await service.setAutoPublish({ project, repository: snapshot.repo });
  for (const visibility of ["public", "internal"]) {
    state.visibility = visibility;
    await service.publishIfPrivate(key);
  }
  state.visibility = "";
  await assert.rejects(service.publishIfPrivate(key), /502/);
  state.visibility = "private";
  await writeFile(join(root, "evidence.json"), JSON.stringify({ ...report, mockOnly: false }));
  await service.publishIfPrivate(key);
  await writeFile(join(root, "evidence.json"), JSON.stringify(report));
  // A separate capture is newer than the implementer's report, and waits for the click.
  await writeFile(join(captureRoot, "evidence.json"), JSON.stringify(report));
  const git = (...args: string[]) => promisify(execFile)("git", ["-C", captureRoot, ...args]);
  await git("init", "-q", "app");
  await git("-C", "app", "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "mock");
  const head = (await git("-C", "app", "rev-parse", "HEAD")).stdout.trim();
  save({ ...snapshot, head, thread: "thr_capture", ticketHead: snapshot.head });
  assert.equal((await service.inspect(key)).status, "ready");
  await service.publishIfPrivate(key);
  assert.equal(state.uploaded, "");
  save(undefined);
  await service.publishIfPrivate(key);
  assert.equal(state.uploaded, snapshot.head);
  assert.equal((await service.inspect(key)).status, "published");
});

test("a capture that was stopped before it saved a report leaves the implementer's in place", async t => {
  const { service, save, captureRoot } = await implementerEvidence(t, "automatic");
  save({ ...snapshot, thread: "thr_capture", ticketHead: snapshot.head });
  const view = await service.inspect(key);
  assert.deepEqual([view.status, view.thread], ["ready", "thr_impl"]);
  assert.equal(await service.unpublished(key), true);
  // One that saved something is the newer evidence, also when it is wrong.
  await writeFile(join(captureRoot, "evidence.json"), JSON.stringify({ ...report, mockOnly: false }));
  assert.deepEqual([(await service.inspect(key)).status, (await service.inspect(key)).thread], ["error", "thr_capture"]);
});

test("an implementer's report cannot be published once its commit left the branch or the PR closed", async t => {
  const { service, state } = await implementerEvidence(t, "automatic");
  const { digest } = (await service.inspect(key)).preview!;
  for (const [change, status] of [[{ onBranch: false, open: true }, "stale"], [{ onBranch: true, open: false }, "closed"]] as const) {
    Object.assign(state, change);
    assert.equal((await service.inspect(key)).status, status);
    await assert.rejects(service.publish(key, digest));
  }
  assert.equal(state.uploaded, "");
});

test("a missing report, manual mode and an unfinished run offer nothing to publish", async t => {
  const own = await implementerEvidence(t, "automatic");
  await rm(join(own.root, "evidence.json"));
  assert.equal((await own.service.inspect(key)).status, "empty");
  assert.equal(await own.service.unpublished(key), false);
  assert.equal(passedChange({ ...own.state.run, outcome: { kind: "stopped" } }), null);
  assert.equal((await (await implementerEvidence(t, "manual")).service.inspect(key)).status, "empty");
});
