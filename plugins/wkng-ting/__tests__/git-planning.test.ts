import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { ensurePlanningTip, fastForwardSpec, planningCommit } from "../git.ts";
import { git, repo, sh, cloneWithBranch } from "./git-repo.ts";

test("planning reads only committed work on the assigned branch, leaving the checkout alone", async () => {
  const dir = repo();
  const base = sh(dir, "rev-parse", "HEAD");
  const path = join(dir, "linked");
  sh(dir, "worktree", "add", "-qb", "bb/idea", path);
  const read = () => planningCommit(path, "bb/idea", base);
  writeFileSync(join(path, "spec.md"), "# Idea");
  assert.equal(await read(), null);
  sh(path, "add", "spec.md");
  sh(path, "commit", "-qm", "plan");
  assert.deepEqual(await read(), { commit: sh(path, "rev-parse", "HEAD"), files: ["spec.md"] });
  assert.equal(sh(dir, "rev-parse", "HEAD"), base);
  sh(path, "switch", "-qc", "another");
  await assert.rejects(read, /bb\/idea/);
});

test("the held spec worktree fast-forwards only when clean and never overwrites local commits", async () => {
  const dir = repo();
  const ticket = join(tmpdir(), "ticket-" + dir.split("/").pop());
  sh(dir, "worktree", "add", "-qb", "ticket", ticket);
  writeFileSync(join(ticket, "a.txt"), "reviewed");
  sh(ticket, "commit", "-qam", "reviewed");
  const commit = sh(ticket, "rev-parse", "HEAD");
  const start = sh(dir, "rev-parse", "HEAD");
  writeFileSync(join(dir, "a.txt"), "editing");
  assert.match(await fastForwardSpec(dir, "main", commit) ?? "", /uncommitted/);
  assert.equal(sh(dir, "rev-parse", "HEAD"), start);
  assert.match(sh(dir, "diff"), /editing/);
  sh(dir, "restore", "a.txt");
  assert.equal(await fastForwardSpec(dir, "main", commit), null);
  assert.equal(sh(dir, "rev-parse", "HEAD"), commit);
  assert.equal(sh(dir, "status", "--porcelain"), "");
  sh(dir, "commit", "--allow-empty", "-qm", "planning");
  const local = sh(dir, "rev-parse", "HEAD");
  sh(ticket, "commit", "--allow-empty", "-qm", "another ticket");
  await assert.rejects(fastForwardSpec(dir, "main", sh(ticket, "rev-parse", "HEAD")));
  assert.equal(sh(dir, "rev-parse", "HEAD"), local);
});

test("planning catches up after a skipped landing without disturbing edits on a current branch", async () => {
  const { dir } = cloneWithBranch(1);
  const tip = sh(dir, "rev-parse", "HEAD");
  sh(dir, "switch", "-qc", "bb/spec", "HEAD~1");
  const before = sh(dir, "rev-parse", "HEAD");
  writeFileSync(join(dir, "a.txt"), "editing");
  await assert.rejects(ensurePlanningTip(dir, "bb/spec", tip), /uncommitted/);
  assert.equal(sh(dir, "rev-parse", "HEAD"), before);
  assert.match(sh(dir, "diff"), /editing/);
  sh(dir, "restore", "a.txt");
  await ensurePlanningTip(dir, "bb/spec", tip);
  assert.equal(sh(dir, "rev-parse", "HEAD"), tip);
  writeFileSync(join(dir, "a.txt"), "editing");
  await ensurePlanningTip(dir, "bb/spec", tip);
  assert.match(sh(dir, "diff"), /editing/);
});

test("worker and markdown planning checks catch state removed before the final diff", async () => {
  const dir = repo();
  const base = sh(dir, "rev-parse", "HEAD");
  sh(dir, "switch", "-qc", "bb/state");
  mkdirSync(join(dir, "infra"));
  writeFileSync(join(dir, "infra/main.tf"), "variable \"region\" {}");
  sh(dir, "add", ".");
  sh(dir, "commit", "-qm", "declare input");
  assert.deepEqual((await planningCommit(dir, "bb/state", base))?.files, ["infra/main.tf"]);
  const state = "infra/local.TFSTATE.backup";
  writeFileSync(join(dir, state), "fixture");
  sh(dir, "add", state);
  sh(dir, "commit", "-qm", "accidental state");
  sh(dir, "rm", "-q", state);
  sh(dir, "commit", "-qm", "remove state");
  await assert.rejects(git().changedFiles(dir, base), /Terraform state/);
  await assert.rejects(planningCommit(dir, "bb/state", base), /Terraform state/);
});
