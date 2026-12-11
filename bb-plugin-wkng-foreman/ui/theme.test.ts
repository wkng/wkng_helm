import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { foremanThemeVars } from "./theme.ts";

// Each --foreman-* variable a view reads falls back to bb's light look when unset,
// so a variable dark mode forgets silently shows the light look in dark mode.
test("dark mode sets every Foreman variable the views read", () => {
  const dir = new URL(".", import.meta.url);
  const used = new Set(
    readdirSync(dir)
      .filter((f) => f.endsWith(".tsx") || (f.endsWith(".ts") && !f.endsWith(".test.ts")))
      .flatMap((f) => [...readFileSync(new URL(f, dir), "utf8").matchAll(/var\((--foreman-[a-z-]+)/g)].map((m) => m[1]!)),
  );
  assert.ok(used.size > 0);
  const vars = foremanThemeVars("dark")!;
  assert.deepEqual([...used].filter((v) => !(v in vars)), []);
});

test("in light mode the root sets no variables", () => {
  assert.equal(foremanThemeVars("light"), undefined);
});
