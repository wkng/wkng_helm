import assert from "node:assert/strict";
import test from "node:test";
import { dropPlan, publishPlan } from "../planning.ts";
import { createGitHub } from "../github.ts";
import { startDraft } from "../drafts.ts";

const spec = {
  project: "app", spec: "search", repository: "team/app", base: "dev", branch: "bb/search",
  environmentId: "env", specThreadId: "thr", prNumber: null, lastTicketCommit: null,
};
const idea = {
  ...startDraft({ project: "app", threadId: "thr", idea: "Search" }, "now"),
  markdown: { directory: ".scratch", slug: "search", baseCommit: "base", published: null, error: null },
};

test("the first planning push opens a draft on the chosen base, later commits share it", async (t) => {
  const events: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.ok(url.startsWith("https://api.github.com/repos/team/app/pulls"));
    if (init.method === "GET") return Response.json([]);
    const { head, base, draft } = JSON.parse(String(init.body));
    events.push({ head, base, draft });
    return Response.json({ number: 12 });
  });
  const github = createGitHub(spec.repository, "token", AbortSignal.timeout(1000));
  const push = async (commit: string, branch: string) => { events.push([commit, branch]); };
  const files = [".scratch/search/spec.md", ".scratch/search/issues/01-group/notes.md"];
  const first = await publishPlan(idea, spec, { commit: "a", files }, push, github);
  assert.equal(first.spec.prNumber, 12);
  assert.equal(first.draft.stage, "tickets");
  const second = await publishPlan(first.draft, first.spec, {
    commit: "b", files: [...files, ".scratch/search/issues/01-list.md"],
  }, push, github);
  assert.equal(second.draft.stage, "build");
  assert.equal(second.spec.lastTicketCommit, null);
  assert.deepEqual(events, [["a", "bb/search"], { head: "bb/search", base: "dev", draft: true }, ["b", "bb/search"]]);
});

test("Drop spec closes an existing draft and always retires the thread and worktree", async () => {
  for (const prNumber of [null, 12]) {
    const events: string[] = [];
    await dropPlan({ ...spec, prNumber }, {
      async findDraft() { throw new Error("No uncertain PR to recover"); },
      async close(n) { events.push(`close ${n}`); },
      async archive(id) { events.push(`archive ${id}`); },
      async remove(id) { events.push(`delete ${id}`); },
    });
    assert.deepEqual(events, [...(prNumber ? ["close 12"] : []), "archive thr", "delete env"]);
  }
});

test("Drop recovers a draft whose creation response was lost", async () => {
  const closed: number[] = [];
  await dropPlan({ ...spec, openingPr: true }, {
    async findDraft(branch) { assert.equal(branch, "bb/search"); return 17; },
    async close(n) { closed.push(n); },
    async archive() {},
    async remove() {},
  });
  assert.deepEqual(closed, [17]);
});

test("merged cleanup retires the held resources without trying to close the PR", async () => {
  const events: string[] = [];
  await dropPlan({ ...spec, prNumber: 12 }, {
    async findDraft() { assert.fail(); },
    async close() { assert.fail(); },
    async archive(id) { events.push(`archive ${id}`); },
    async remove(id) { events.push(`delete ${id}`); },
  }, "merged");
  assert.deepEqual(events, ["archive thr", "delete env"]);
});
