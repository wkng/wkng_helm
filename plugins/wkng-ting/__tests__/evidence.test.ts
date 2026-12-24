import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { current, evidenceService } from "../evidence.ts";
import { capturePrompt, evidenceBody, readPreview } from "../evidence-files.ts";
import { publicationQueue } from "../publication.ts";
import { trackerConfig } from "../rpc.ts";

const snapshot = { repo: "team/app", pr: 12, base: "a".repeat(40), head: "b".repeat(40), label: "S-1-T-1" };
const report = { summary: "Count open only", before: "12 total", after: "3 open", verified: "mock", unverified: "production", mockOnly: true as const };
const ref = (sha: string) => ({ sha, ref: "branch", repo: { full_name: "team/app" } });
const pull = { state: "open", base: ref(snapshot.base), head: ref(snapshot.head), body: "## Summary\nIntro" };
const project = "proj_one";
const key = { project, spec: "S-1", ticket: "T-1" };

test("automatic capture is opt-in and does not resolve a token or spawn when disabled", async () => {
  for (const evidence of [undefined, "off", "manual"]) {
    const tracker = trackerConfig.parse({ kind: "ting", code: null, pullRequests: "spec", evidence });
    const service = evidenceService({} as BbPluginApi, { tracker: async () => tracker, acquire: publicationQueue(),
      pull: async () => assert.fail(), title: async () => assert.fail(), token: async () => assert.fail() });
    assert.equal(await service.capture(key, true), null);
  }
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

test("moved bases and heads, forks and closed PRs invalidate approval", () => {
  assert.ok(current(pull, snapshot));
  for (const delta of [{ state: "closed" }, { head: ref(snapshot.base) }, { base: ref(snapshot.head) }, { head: { ...pull.head, repo: null } }])
    assert.ok(!current({ ...pull, ...delta }, snapshot));
});

test("the approved report is bound to the exact media, PR and base and excludes symlinks", async t => {
  const root = await mkdtemp(join(tmpdir(), "ting-preview-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "evidence.json");
  await writeFile(path, JSON.stringify({ ...report, mockOnly: false }));
  await assert.rejects(readPreview(root, snapshot), /mock/);
  await writeFile(path, JSON.stringify(report));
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
  await assert.rejects(service.publish(key, fresh.preview!.digest));
  assert.deepEqual([uploads, edits], [1, 1]);
});
