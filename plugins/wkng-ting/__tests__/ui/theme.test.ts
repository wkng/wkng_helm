import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { tingThemeVars } from "../../ui/theme.ts";

// Each --ting-* variable a view reads falls back to bb's light look when unset,
// so a variable dark mode forgets silently shows the light look in dark mode.
test("dark mode sets every Ting variable the views read", () => {
  const dir = new URL("../../ui/", import.meta.url);
  const used = new Set(
    readdirSync(dir)
      .filter((f) => /\.tsx?$/.test(f))
      .flatMap((f) => [...readFileSync(new URL(f, dir), "utf8").matchAll(/var\((--ting-[a-z-]+)/g)].map((m) => m[1]!)),
  );
  assert.ok(used.size > 0);
  const vars = tingThemeVars("dark")!;
  assert.deepEqual([...used].filter((v) => !(v in vars)), []);
});

test("in light mode the root sets no variables", () => {
  assert.equal(tingThemeVars("light"), undefined);
});
