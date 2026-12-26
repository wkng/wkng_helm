import { openPlanningDraft } from "../shared-pr.ts";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { approvedDocs, requirePlanningDocs, fetchBranch } from "../git.ts";
import { git, repo, sh } from "./git-repo.ts";

test("only one clean planning commit can seed a draft, even if an earlier change was reverted", async () => {
  const dir = repo();
  const base = sh(dir, "rev-parse", "HEAD");
  const commit = () => {
    sh(dir, "add", ".");
    sh(dir, "commit", "-qm", "plan");
    return sh(dir, "rev-parse", "HEAD");
  };
  mkdirSync(join(dir, "docs/adr"), { recursive: true });
  writeFileSync(join(dir, "GLOSSARY.md"), "Terms");
  writeFileSync(join(dir, "docs/adr/001.md"), "Decision");
  const tip = commit();
  assert.deepEqual(await approvedDocs(dir, tip, base), ["GLOSSARY.md", "docs/adr/001.md"]);
  writeFileSync(join(dir, "a.txt"), "code");
  await assert.rejects(approvedDocs(dir, tip, base), /clean/);
  const mixed = commit();
  await assert.rejects(approvedDocs(dir, mixed, tip), /Only regular/);
  writeFileSync(join(dir, "a.txt"), "a\n");
  writeFileSync(join(dir, "GLOSSARY.md"), "New terms");
  await assert.rejects(approvedDocs(dir, commit(), base));
});

test("a draft recovers after a real push, and the worker fetches exactly the approved docs", async () => {
  const dir = repo();
  const base = sh(dir, "rev-parse", "HEAD");
  const remote = mkdtempSync(join(tmpdir(), "ting-docs-remote-"));
  sh(remote, "init", "--bare", "-q");
  sh(dir, "push", "-q", remote, "main");
  sh(dir, "checkout", "-qb", "bb/planning");
  writeFileSync(join(dir, "GLOSSARY.md"), "Approved terms");
  sh(dir, "add", "GLOSSARY.md");
  sh(dir, "commit", "-qm", "Domain language");
  const tip = sh(dir, "rev-parse", "HEAD");
  const spec = { id: 8, title: "Checkout", branch: "ting/spec-abcdef", base: "main" };
  let pushes = 0, attempts = 0;
  let open: { number: number; sha: string; base: string; body: string } | null = null;
  const publish = () => openPlanningDraft(spec, dir, tip, base, {
    findOpenPullRequest: async () => open,
    branchExists: async () => !!sh(remote, "branch", "--list", spec.branch),
    editPullRequestBody: async () => assert.fail("unexpected edit"),
    contains: async () => assert.fail("unexpected comparison"),
    openPullRequest: async input => {
      assert.equal(input.draft, true);
      assert.equal(input.base, "main");
      assert.equal(input.head, spec.branch);
      assert.match(input.body, /GLOSSARY.md/);
      if (++attempts === 1) throw new Error("interrupted");
      open = { number: 42, sha: tip, base: "main", body: input.body };
      return open.number;
    },
  }, async expected => {
    pushes++;
    await git(remote).push(dir, tip, spec.branch, expected);
  }, () => fetchBranch(dir, remote, "unused", spec.branch));
  await assert.rejects(publish(), /interrupted/);
  assert.equal(await publish(), 42);
  assert.equal(await publish(), 42);
  assert.equal(pushes, 1);
  assert.equal(attempts, 2);
  assert.equal(sh(remote, "rev-parse", "main"), base);
  const worker = repo();
  const fetched = await fetchBranch(worker, remote, "unused", spec.branch);
  await requirePlanningDocs(worker, tip, fetched);
  await assert.rejects(requirePlanningDocs(worker, tip, base));
  assert.equal(sh(worker, "show", fetched + ":GLOSSARY.md"), "Approved terms");
  open = { number: 42, sha: tip, base: "other", body: "" };
  await assert.rejects(publish(), /different base/);
});
