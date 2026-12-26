import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { sh, skillRepo } from "./git-repo.ts";

test("agent configuration is compared with the merged branch and followed through links", async () => {
  const { dir, remote, commit, trunk, client, link } = skillRepo();
  assert.deepEqual(await client.unmergedAgentConfig(dir, "main", trunk), []);

  sh(dir, "checkout", "-qb", "spec");
  writeFileSync(join(dir, ".agents/skills/audit/SKILL.md"), "two");
  commit("earlier ticket");
  writeFileSync(join(dir, "b.txt"), "b");
  assert.deepEqual(await client.unmergedAgentConfig(dir, "main", commit("this ticket")), [".agents/skills/audit/SKILL.md"]);

  const linked = link();
  const added = [".claude/skills/absolute", ".claude/skills/other"];
  assert.deepEqual(await client.unmergedAgentConfig(dir, "main", linked), added);
  sh(dir, "push", "-q", remote, "HEAD:refs/heads/main");
  assert.deepEqual(await client.unmergedAgentConfig(dir, "main", linked), [], "merged links are trusted");

  writeFileSync(join(dir, "docs/SKILL.md"), "edited behind the link");
  assert.deepEqual(await client.unmergedAgentConfig(dir, "main", commit("edit target")), [".claude/skills/other"]);
  sh(dir, "checkout", "-qb", "chained", linked);
  symlinkSync("../lib", join(dir, "docs/more"));
  assert.deepEqual(await client.unmergedAgentConfig(dir, "main", commit("chain")), [".claude/skills/other"]);

  sh(dir, "checkout", "-q", "linked");
  sh(dir, "replace", linked, trunk);
  assert.deepEqual(await client.changedFiles(dir, trunk, linked).then(files => files.includes("docs/SKILL.md")), true);
  await assert.rejects(client.unmergedAgentConfig(dir, "main", linked), /replace refs/);
});
