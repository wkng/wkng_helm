import assert from "node:assert/strict";
import test from "node:test";
import * as rules from "./spec-rules.ts";

test("New idea chooses the base before the tracker and repository defaults", () => {
  assert.equal(rules.specBase("feature", "develop", "main"), "feature");
  assert.equal(rules.specBase(null, "develop", "main"), "develop");
  assert.equal(rules.specBase("  ", "", "main"), "main");
});

test("an active run blocks another ticket only for that project's spec", () => {
  const active = [{ project: "app", spec: "search" }];
  assert.equal(rules.canStartRun({ project: "app", spec: "search" }, active), false);
  assert.equal(rules.canStartRun({ project: "app", spec: "filters" }, active), true);
  assert.equal(rules.canStartRun({ project: "web", spec: "search" }, active), true);
});

test("merging requires a known expected commit and an unchanged remote tip", () => {
  assert.equal(rules.canMerge("abc", "abc"), true);
  assert.equal(rules.canMerge("abc", "def"), false);
  assert.equal(rules.canMerge("abc", null), false);
  assert.equal(rules.canMerge(null, null), false);
  assert.equal(rules.canMerge("", ""), false);
});

test("only a merged PR triggers automatic spec cleanup", () => {
  assert.equal(rules.specAction("open"), "continue");
  assert.equal(rules.specAction("merged"), "archive-and-delete-worktree");
  assert.equal(rules.specAction("closed"), "keep-until-drop");
});

test("agent configuration covers settings, skills, tools and instruction files at any depth", () => {
  for (const path of [".claude/settings.json", "packages/a/.bb/skills/x/SKILL.md", ".agents/x", ".mcp.json", "AGENTS.md", "docs/CLAUDE.md", "CLAUDE.local.md", "agents.override.md"])
    assert.equal(rules.isAgentConfig(path), true, path);
  for (const path of ["src/a.ts", "docs/agents/domain.md", "MY_AGENTS.md", "AGENTS.md.ts", "mcp.json"])
    assert.equal(rules.isAgentConfig(path), false, path);
});
