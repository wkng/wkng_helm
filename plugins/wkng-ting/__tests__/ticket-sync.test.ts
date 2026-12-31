import { test } from "node:test";
import assert from "node:assert/strict";
import { reviewStatus } from "../ticket-sync.ts";

const pr = { number: 104, state: "open", merged: false, user: { id: 1 }, base: { ref: "main" },
  head: { ref: "worker", sha: "new", repo: { full_name: "team/web" } } };
const run = { rounds: [], outcome: { kind: "changes" as const, updated: true } };
const approve = { user: { id: 2 }, state: "APPROVED", commit_id: "new", author_association: "MEMBER" };

test("only current independent reviews count, with latest decision per reviewer", () => {
  assert.equal(reviewStatus(pr, [], run), "In review");
  assert.equal(reviewStatus(pr, [{ ...approve, commit_id: "old" }, { ...approve, user: pr.user }], run), "In review");
  assert.equal(reviewStatus(pr, [approve, { ...approve, state: "DISMISSED" }], run), "In review");
  assert.equal(reviewStatus(pr, [{ ...approve, author_association: "NONE" }], run), "In review");
  const changes = { ...approve, state: "CHANGES_REQUESTED" };
  assert.equal(reviewStatus(pr, [changes, approve], run), "Approved");
  assert.equal(reviewStatus(pr, [approve, { ...changes, user: { id: 3 } }], run), "Changes requested");
  assert.equal(reviewStatus(pr, [{ ...changes, author_association: "NONE" }], run), "In review");
  const outsider = { author_association: "NONE", user: { id: 4 } };
  assert.equal(reviewStatus(pr, [{ ...changes, ...outsider }, { ...approve, ...outsider }], run), "In review");
});

test("read-only re-review is pinned to HEAD and only merge finishes a ticket", () => {
  const approved = { rounds: [], outcome: { kind: "approved" as const, commit: "new" } };
  assert.equal(reviewStatus(pr, [], approved), "Approved");
  assert.equal(reviewStatus({ ...pr, head: { ...pr.head, sha: "next" } }, [], approved), "In review");
  assert.equal(reviewStatus({ ...pr, state: "closed" }, [], approved), "Closed without merge");
  assert.equal(reviewStatus({ ...pr, state: "closed", merged: true }, [], run), "Merged");
});
