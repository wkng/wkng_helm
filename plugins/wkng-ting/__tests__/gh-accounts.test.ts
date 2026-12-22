import assert from "node:assert/strict";
import { test } from "node:test";
import { parseGhAccounts } from "../gh-accounts.ts";

test("lists github.com accounts with the active one and a failing one", () => {
  const out = JSON.stringify({
    hosts: {
      "github.com": [
        { state: "success", active: true, host: "github.com", login: "wkng", tokenSource: "keyring" },
        { state: "error", active: false, host: "github.com", login: "k3robin", tokenSource: "keyring" },
      ],
      "ghe.example.com": [{ state: "success", active: true, host: "ghe.example.com", login: "other" }],
    },
  });
  assert.deepEqual(parseGhAccounts(out), [
    { login: "wkng", active: true, ok: true },
    { login: "k3robin", active: false, ok: false },
  ]);
});

test("no github.com login gives no accounts", () => {
  assert.deepEqual(parseGhAccounts(JSON.stringify({ hosts: {} })), []);
});
