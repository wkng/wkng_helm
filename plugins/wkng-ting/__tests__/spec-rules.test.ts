import assert from "node:assert/strict";
import test from "node:test";
import * as rules from "../spec-rules.ts";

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
  for (const path of [".claude/settings.json", "packages/a/.bb/skills/x/SKILL.md", ".agents/x", ".mcp.json", "AGENTS.md", "docs/CLAUDE.md", "CLAUDE.local.md", "agents.override.md", "AGENT\u017f.md", ".mcp.j\u017fon",
    ".codex/config.toml", "packages/a/.opencode/plugins/x.ts", "opencode.json", "packages/a/opencode.jsonc", ".pi/skills/x/SKILL.md", ".gemini/settings.json", "GEMINI.md", ".cursorrules", ".hermes.md", "HERMES.md"])
    assert.equal(rules.isAgentConfig(path), true, path);
  for (const path of ["src/a.ts", "docs/agents/domain.md", "MY_AGENTS.md", "AGENTS.md.ts", "mcp.json", "src/opencode.json.ts", "docs/codex/a.md"])
    assert.equal(rules.isAgentConfig(path), false, path);
});

test("imports resolve from the instruction file and stay inside the repository", () => {
  const text = "See @docs/rules.md, and @../shared.md.\n- @my\\ notes.md\nmail a@b.md `@code.md` @~/x.md @/etc/x.md @../../out.md @docs/a.md#part";
  assert.deepEqual(new Set(rules.importedPaths("pkg/CLAUDE.md", text)),
    new Set(["pkg/docs/rules.md,", "pkg/docs/rules.md", "shared.md.", "shared.md", "pkg/my notes.md", "pkg/docs/a.md#part", "pkg/docs/a.md"]));
});

test("names that macOS treats as one file fold together", () => {
  for (const [a, b] of [["docs/cla\u00df.md", "docs/class.md"], ["\u03bf\u03c2.md", "\u039f\u03a3.md"], ["a\u200d.md", "A.md"]])
    assert.equal(rules.foldPath(a), rules.foldPath(b));
});
