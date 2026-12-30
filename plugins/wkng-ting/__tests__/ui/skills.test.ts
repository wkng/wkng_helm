import assert from "node:assert/strict";
import { test } from "node:test";
import type { SkillRow } from "../../rpc.ts";
import { inOrder, skillList, skillOrder } from "../../ui/skills.ts";

const row = (name: string, on = false, note: string | null = null): SkillRow =>
  ({ name, description: null, missing: false, note, implement: { on, locked: null }, review: { on: false, locked: null } });

test("skills go by their short name, unless two share it", () => {
  assert.deepEqual(skillList([row("team:tdd"), row("a:polish"), row("b:polish")]).map(s => s.label), ["tdd", "a:polish", "b:polish"]);
});

test("what is in use comes first and new skills next, and a flipped switch does not move its row", () => {
  const skills = skillList([row("audit"), row("how", false, "New"), row("tdd", true)]);
  const order = skillOrder(skills);
  assert.deepEqual(order, ["tdd", "how", "audit"]);
  const flipped = skillList([row("added"), row("audit", true), row("how", false, "New"), row("tdd")]);
  assert.deepEqual(inOrder(flipped, order).map(s => s.name), ["tdd", "how", "audit", "added"]);
});
