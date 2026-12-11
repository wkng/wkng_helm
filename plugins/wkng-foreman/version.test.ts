import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { versionLine } from "./version.ts";

test("version line names the plugin and the version from package.json", () => {
  const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
  assert.equal(versionLine(), `wkng-foreman ${version}`);
});
