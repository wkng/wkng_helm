import assert from "node:assert/strict";
import { test } from "node:test";
import { trackerConfig } from "../rpc.ts";

test("a GitHub tracker saved before nightly existed reads as not nightly", () => {
  const saved = { kind: "github", repository: "wkng/wkng_helm", githubUser: "wkng" };
  assert.deepEqual(trackerConfig.parse(saved), { ...saved, nightly: false, pullRequests: "ticket" });
});

test("markdown trackers always use one PR per spec, including legacy ticket mode", () => {
  const saved = { kind: "local", directory: ".scratch", code: null };
  assert.equal(trackerConfig.parse(saved).pullRequests, "spec");
  assert.equal(trackerConfig.parse({ ...saved, pullRequests: "ticket" }).pullRequests, "spec");
});

test("a markdown tracker saved before the base branch setting has none, so it builds on the repo's default branch", () => {
  const saved = { kind: "local", directory: ".scratch", code: { repository: "wkng/cloud_ctrl", githubUser: "wkng" } };
  assert.deepEqual(trackerConfig.parse(saved), { ...saved, code: { ...saved.code, baseBranch: null }, pullRequests: "spec" });
  const set = { ...saved, code: { ...saved.code, baseBranch: "feat/drop-agentcore" }, pullRequests: "spec" };
  assert.deepEqual(trackerConfig.parse(set), set);
  assert.throws(() => trackerConfig.parse({ ...saved, code: { ...saved.code, baseBranch: "../x" } }));
});

test("Ting stores no folder and supports planning before a repository is connected", () => {
  const config = { kind: "ting", code: null, pullRequests: "spec" };
  assert.deepEqual(trackerConfig.parse(config), config);
  assert.throws(() => trackerConfig.parse({ ...config, directory: ".scratch" }));
});
