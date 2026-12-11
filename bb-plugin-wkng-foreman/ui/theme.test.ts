import assert from "node:assert/strict";
import { test } from "node:test";
import { foremanThemeVars } from "./theme.ts";

test("in dark mode the Foreman views take the Paper token colours", () => {
  const vars = foremanThemeVars("dark")!;
  assert.equal(vars["--background"], "#121212");
  assert.equal(vars["--card"], "#171717");
  assert.equal(vars["--sidebar"], "#151515");
  assert.equal(vars["--foreground"], "#EDEDED");
  assert.equal(vars["--border"], "#232323");
  assert.equal(vars["--warning"], "#F59A4D");
  assert.equal(vars["--destructive"], "#F0706A");
});

test("in dark mode running work gets the purple accent", () => {
  const vars = foremanThemeVars("dark")!;
  assert.equal(vars["--foreman-accent"], "#AB9FF2");
  assert.equal(vars["--foreman-accent-surface"], "#191622");
  assert.equal(vars["--foreman-accent-border"], "#2A2540");
  assert.equal(vars["--foreman-accent-divider"], "#25213A");
});

test("in light mode the root sets no variables", () => {
  assert.equal(foremanThemeVars("light"), undefined);
});
