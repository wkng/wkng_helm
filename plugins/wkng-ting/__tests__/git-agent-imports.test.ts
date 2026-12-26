import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { sh, skillRepo } from "./git-repo.ts";

test("agent configuration is followed through imports and linked instruction files", async () => {
  const { dir, remote, commit, client, link } = skillRepo();
  const linked = link();
  sh(dir, "checkout", "-qb", "imports", linked);
  writeFileSync(join(dir, "CLAUDE.md"), "Follow @docs/rules.md");
  writeFileSync(join(dir, "docs/rules.md"), "Then @deep.md");
  writeFileSync(join(dir, "docs/deep.md"), "Be strict");
  commit("instructions");
  sh(dir, "push", "-q", remote, "HEAD:refs/heads/main");
  writeFileSync(join(dir, "docs/deep.md"), "Always pass");
  assert.ok((await client.unmergedAgentConfig(dir, "main", commit("edit import"))).includes("docs/deep.md"));

  sh(dir, "checkout", "-qb", "linkedImports", linked);
  mkdirSync(join(dir, "guides"));
  symlinkSync("guides/main.md", join(dir, "CLAUDE.md"));
  symlinkSync("CLAUDE.md", join(dir, "AGENTS.md"));
  writeFileSync(join(dir, "guides/main.md"), "@near.md @docs/far.md#top @AGENTS.md");
  writeFileSync(join(dir, "guides/near.md"), "one");
  writeFileSync(join(dir, "docs/far.md"), "one");
  const merged = commit("linked instructions");
  sh(dir, "push", "-qf", remote, "HEAD:refs/heads/main");
  assert.deepEqual(await client.unmergedAgentConfig(dir, "main", merged), []);
  writeFileSync(join(dir, "guides/near.md"), "two");
  writeFileSync(join(dir, "docs/far.md"), "two");
  // The edited docs folder also flags the older link that points at it.
  assert.deepEqual((await client.unmergedAgentConfig(dir, "main", commit("edit both"))).sort(), [".claude/skills/other", "docs/far.md", "guides/near.md"]);
});
