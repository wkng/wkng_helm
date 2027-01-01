import { test } from "node:test";
import assert from "node:assert/strict";
import { readSpecPull } from "../shared-pr.ts";

test("link only an open same-repository PR targeting the configured base", async t => {
  const repository = "team/web";
  const url = "https://github.com/team/web/pull/84";
  const read = (input = url) => readSpecPull(3, "proj_web", repository, "main", input, "token");
  const head = { ref: "bb/plan-s3", sha: "a".repeat(40), repo: { full_name: repository } };
  const pr = { state: "open", base: { ref: "main" }, head };
  t.mock.method(globalThis, "fetch", async () => Response.json(pr));
  assert.equal((await read()).anchor, head.sha);
  await assert.rejects(read(url.replace("web", "api")), /URL/);
  head.repo.full_name = "fork/web";
  await assert.rejects(read(), /within/);
  head.repo.full_name = repository;
  pr.base.ref = "other";
  await assert.rejects(read(), /targeting/);
  pr.base.ref = "main";
  for (const protectedBranch of ["main", "master"]) {
    head.ref = protectedBranch;
    await assert.rejects(read(), /non-protected/, protectedBranch);
  }
  head.ref = "bb/plan-s3";
  pr.state = "closed";
  await assert.rejects(read(), /open/);
});
