import test from "node:test";
import assert from "node:assert/strict";
import { summarize } from "../breakdown.ts";

test("one skill read can be estimated but combined command output stays separate", () => {
  const { groups } = summarize([
    { type: "commandExecution", command: "cat /skills/git/SKILL.md", aggregatedOutput: "12345678" },
    { type: "commandExecution", command: "cat /skills/git/SKILL.md; head /skills/pr/SKILL.md", aggregatedOutput: "abcdefghijk" },
    { type: "fileRead", path: "/skills/pr/SKILL.md" },
  ]);
  assert.deepEqual(groups[0].sources, [
    { label: "git", calls: 2, tokens: 2, missing: 1 },
    { label: "pr", calls: 2, tokens: 0, missing: 2 },
  ]);
  assert.equal(groups[1].sources[0].tokens, 3);
});

test("MCP names include the server and exclude arguments, binary data and absent results", () => {
  const { groups } = summarize([
    { type: "toolCall", server: "design_app", tool: "read", arguments: { secret: "private" },
      result: { content: [{ text: "12345" }, { type: "image", data: "base64" }] } },
    { type: "toolCall", tool: "mcp__design_app__read" },
    { type: "toolCall", server: "docs", tool: "read", result: [{ type: "image", data: "base64" }] },
  ]);
  assert.deepEqual(groups[0].sources, [
    { label: "design_app · read", calls: 2, tokens: 2, missing: 1 },
    { label: "docs · read", calls: 1, tokens: 0, missing: 1 },
  ]);
});

test("provider skill calls and reads share a name and retain the history limit", () => {
  const result = summarize([
    { type: "toolCall", tool: "Skill", arguments: { skill: "review" }, result: "test" },
    { type: "toolCall", tool: "Read", arguments: { file_path: "/skills/review/SKILL.md" } },
  ], true);
  assert.equal(result.partial, true);
  assert.deepEqual(result.groups[0].sources, [{ label: "review", calls: 2, tokens: 1, missing: 1 }]);
});
