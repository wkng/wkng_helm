import assert from "node:assert/strict";
import { test } from "node:test";
import { trackerConfig } from "./rpc.ts";

test("a GitHub tracker saved before nightly existed reads as not nightly", () => {
  const saved = { kind: "github", repository: "wkng/wkng_helm", githubUser: "wkng" };
  assert.deepEqual(trackerConfig.parse(saved), { ...saved, nightly: false, pullRequests: "ticket" });
});

test("a tracker saved before the pull request setting existed opens one PR per ticket", () => {
  const saved = { kind: "local", directory: ".scratch", code: null };
  assert.equal(trackerConfig.parse(saved).pullRequests, "ticket");
});

test("a markdown tracker saved before the base branch setting has none, so it builds on the repo's default branch", () => {
  const saved = { kind: "local", directory: ".scratch", code: { repository: "wkng/cloud_ctrl", githubUser: "wkng" } };
  assert.deepEqual(trackerConfig.parse(saved), { ...saved, code: { ...saved.code, baseBranch: null }, pullRequests: "ticket" });
  const set = { ...saved, code: { ...saved.code, baseBranch: "feat/drop-agentcore" }, pullRequests: "ticket" };
  assert.deepEqual(trackerConfig.parse(set), set);
  assert.throws(() => trackerConfig.parse({ ...saved, code: { ...saved.code, baseBranch: "../x" } }));
});
