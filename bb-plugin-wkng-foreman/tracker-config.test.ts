import assert from "node:assert/strict";
import { test } from "node:test";
import { trackerConfig } from "./rpc.ts";

test("a GitHub tracker saved before nightly existed reads as not nightly", () => {
  const saved = { kind: "github", repository: "wkng/wkng_helm", githubUser: "wkng" };
  assert.deepEqual(trackerConfig.parse(saved), { ...saved, nightly: false });
});
