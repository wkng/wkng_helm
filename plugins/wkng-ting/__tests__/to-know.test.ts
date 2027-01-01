import assert from "node:assert/strict";
import { test } from "node:test";
import { toKnow } from "../to-know.ts";

const part = (text: string, title: string) => text.split("\n\n**").map(p => p.replace(/^\*\*/, "")).find(p => p.startsWith(title));

test("the first part of a pull request has the decisions, what was not tested, known gaps and changed check settings", () => {
  const summary = "Added the export.\n\n**Big decisions:**\n- 25 rows per page\n  because phones are slow\n- New library: papaparse\n\nNot tested: real mail, it was a fake\n\nSCREENSHOTS: saved";
  const text = toKnow(summary, "## Notes\n- Known gap: `a.ts:3` wrong label\n- A style note", ["src/a.ts", "apps/web/tsconfig.json", "lint.config.mts"]);
  assert.equal(part(text, "Decisions"), "Decisions made without you:**\n\n- 25 rows per page\n  because phones are slow\n- New library: papaparse");
  assert.equal(part(text, "Not tested"), "Not tested:** real mail, it was a fake");
  assert.equal(part(text, "Known gaps"), "Known gaps:**\n\n- `a.ts:3` wrong label");
  assert.equal(part(text, "Check settings"), "Check settings changed:**\n\n- `apps/web/tsconfig.json`\n- `lint.config.mts`");
});

test("what a summary leaves out is not reported, never none", () => {
  const text = toKnow("Done.", "", ["src/a.ts"]);
  assert.match(text, /without you:\*\* not reported\n\n\*\*Not tested:\*\* not reported\n\n\*\*Known gaps:\*\* none$/);
  assert.match(toKnow("## Big decisions\n\nI chose 25 rows.\n\nThat is all.", "", []), /without you:\*\* I chose 25 rows\.\n\n\*\*Not tested/);
  assert.match(toKnow("Big decisions: none\nNot tested: none", "", []), /without you:\*\* none\n\n\*\*Not tested:\*\* none/);
});
