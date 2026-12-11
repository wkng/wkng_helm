import assert from "node:assert/strict";
import { test } from "node:test";
import { createGitHubBoard, deriveStatus, isDone, matchesSearch, pullsByIssue } from "./board.ts";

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

test("a spec is Done once every ticket is merged or closed, and not before it has any", () => {
  assert.equal(isDone({ total: 3, completed: 2 }), false);
  assert.equal(isDone({ total: 3, completed: 3 }), true, "open spec whose last ticket just merged");
  assert.equal(isDone({ total: 0, completed: 0 }), false, "no tickets yet");
});

test("search matches a number exactly, with or without #, and title words in any order", () => {
  const t = { id: "20", title: "Sidebar: project picker, search" };
  assert.equal(matchesSearch(t, "20"), true);
  assert.equal(matchesSearch(t, "#20"), true);
  assert.equal(matchesSearch(t, "2"), false);
  assert.equal(matchesSearch(t, "PICKER sidebar"), true);
  assert.equal(matchesSearch(t, "picker drafts"), false);
  assert.equal(matchesSearch({ id: "02", title: "Second" }, "2"), true, "local ticket numbers are zero-padded");
  assert.equal(matchesSearch({ id: "feat", title: "Feature" }, "  "), false);
});

test("a spec's tickets with an open PR carry its size from GitHub; others don't", async (t) => {
  const issue = (number: number, extra: object = {}) => ({ number, title: `T${number}`, state: "open", labels: [], body: "", html_url: `i${number}`, closed_at: null, ...extra });
  const routes: Record<string, unknown> = {
    "/repos/o/r/issues/14": issue(14),
    "/repos/o/r/issues/14/sub_issues?per_page=100": [issue(17), issue(18, { state: "closed" })],
    "/repos/o/r/pulls?state=all&sort=updated&direction=desc&per_page=100": [
      { number: 23, state: "open", merged_at: null, html_url: "p23", body: "Closes #17" },
      { number: 22, state: "closed", merged_at: "2026-12-01", html_url: "p22", body: "Closes #18" },
    ],
    "/repos/o/r/pulls/23": { number: 23, changed_files: 9, additions: 142, deletions: 18 },
  };
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const path = url.replace("https://api.github.com", "");
    asked.push(path);
    return path in routes ? new Response(JSON.stringify(routes[path])) : new Response("missing", { status: 404 });
  });
  const spec = await createGitHubBoard("o/r", "tok", AbortSignal.timeout(5000)).getSpec("14");
  assert.deepEqual(
    spec.tickets.map((r) => [r.id, r.status, r.prSize]),
    [
      ["17", "review", { files: 9, additions: 142, deletions: 18 }],
      ["18", "merged", null],
    ],
  );
  assert.equal(asked.includes("/repos/o/r/pulls/22"), false, "merged PRs need no size");
});

test("a blocked-labelled afk ticket waits: the foreman refuses to run it, so it isn't ready", () => {
  assert.equal(deriveStatus({ ...open, labels: ["afk", "blocked"] }), "waiting");
});
