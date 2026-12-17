import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { trackerConfig } from "./rpc.ts";
import { markdownBase } from "./trackers.ts";

test("a GitHub tracker saved before nightly existed reads as not nightly", () => {
  const saved = { kind: "github", repository: "wkng/wkng_helm", githubUser: "wkng" };
  assert.deepEqual(trackerConfig.parse(saved), { ...saved, nightly: false, pullRequests: "ticket" });
});

test("a tracker saved before the pull request setting existed opens one PR per ticket", () => {
  const saved = { kind: "local", directory: ".scratch", code: null };
  assert.equal(trackerConfig.parse(saved).pullRequests, "ticket");
});

test("a markdown tracker saved before the base branch setting has none, so it builds on the checkout's branch", () => {
  const saved = { kind: "local", directory: ".scratch", code: { repository: "wkng/cloud_ctrl", githubUser: "wkng" } };
  assert.deepEqual(trackerConfig.parse(saved), { ...saved, code: { ...saved.code, baseBranch: null }, pullRequests: "ticket" });
  const set = { ...saved, code: { ...saved.code, baseBranch: "feat/drop-agentcore" }, pullRequests: "ticket" };
  assert.deepEqual(trackerConfig.parse(set), set);
  assert.throws(() => trackerConfig.parse({ ...saved, code: { ...saved.code, baseBranch: "../x" } }));
});

test("with no Base branch set, a markdown tracker uses the checkout's current branch; a set one wins", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ting-base-"));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  execFileSync("git", ["init", "-q", "-b", "dialer"], { cwd: dir, env });
  assert.equal(await markdownBase({ baseBranch: null }, dir), "dialer");
  assert.equal(await markdownBase({ baseBranch: "main" }, dir), "main");
});
