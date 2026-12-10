import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveStatus, pullsByIssue } from "./board.ts";

const open = { state: "open" as const, labels: [] as string[], blockedBy: 0, pr: null };
const pr = (state: "open" | "merged" | "closed") => ({ number: 9, state, url: "u" });

test("closed tickets are merged only when their PR merged", () => {
  assert.equal(deriveStatus({ ...open, state: "closed", pr: pr("merged") }), "merged");
  assert.equal(deriveStatus({ ...open, state: "closed", pr: null }), "closed");
});

test("an open PR means the ticket waits for your review, whatever its labels", () => {
  assert.equal(deriveStatus({ ...open, labels: ["in-progress", "needs-human"], pr: pr("open") }), "review");
});

test("labels decide failed, running and ready; open blockers mean waiting", () => {
  assert.equal(deriveStatus({ ...open, labels: ["needs-human"] }), "failed");
  assert.equal(deriveStatus({ ...open, labels: ["in-progress"] }), "running");
  assert.equal(deriveStatus({ ...open, labels: ["afk"], blockedBy: 1 }), "waiting");
  assert.equal(deriveStatus({ ...open, labels: ["afk"] }), "ready");
  assert.equal(deriveStatus(open), "todo");
});

test("pullsByIssue reads closing keywords and prefers the open PR", () => {
  const map = pullsByIssue([
    { number: 1, state: "closed", merged_at: "2026-01-01", html_url: "a", body: "Fixes #5" },
    { number: 2, state: "open", merged_at: null, html_url: "b", body: "Closes #5 and resolves #6" },
    { number: 3, state: "closed", merged_at: null, html_url: "c", body: "mentions #7 only" },
  ]);
  assert.deepEqual(map.get(5), { number: 2, state: "open", url: "b" });
  assert.deepEqual(map.get(6), { number: 2, state: "open", url: "b" });
  assert.equal(map.has(7), false);
});
