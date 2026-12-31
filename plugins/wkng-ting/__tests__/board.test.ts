import assert from "node:assert/strict";
import { test } from "node:test";
import { createGitHubBoard, specBrief, ticketFields, withTicketFields, deriveStatus, isDone, matchesSearch, pullsByIssue, specSections, staleTickets, storiesOf, ticketHistory, ticketSections } from "../board.ts";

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

test("a ticket's Story line names the user stories it delivers; no line, no stories", () => {
  assert.deepEqual(storiesOf("## What to build\n\nStory: 3\n"), [3]);
  assert.deepEqual(storiesOf("**Story:** 2, 4"), [2, 4]);
  assert.deepEqual(storiesOf("Parent: #18\n\nNothing else"), []);
  assert.deepEqual(storiesOf("This story: 3 is prose mid-line"), []);
  assert.deepEqual(storiesOf("Storybook 7 upgrade"), [], "another word that starts with Story");
  assert.deepEqual(storiesOf("Story points: 5"), [], "no colon right after Story");
  assert.deepEqual(storiesOf("Story 3"), [], "no colon");
  assert.deepEqual(storiesOf("Story: 3 (see #45)"), [3], "only the number list after the colon");
  assert.deepEqual(storiesOf("Stories: 1, 2"), [], "the line is Story: N");
});

test("tickets made before the spec body's last edit, and not finished, may be stale", () => {
  const t = (createdAt: string, status: "ready" | "merged" = "ready") => ({ createdAt, status });
  const tickets = [t("2026-12-01T10:00:00Z"), t("2026-12-02T10:00:00Z"), t("2026-12-01T09:00:00Z", "merged"), t("2026-12-05T10:00:00Z")];
  assert.equal(staleTickets("2026-12-03T00:00:00Z", tickets), 2, "the merged one is already built; the newest came after the edit");
  assert.equal(staleTickets("2026-11-30T00:00:00Z", tickets), 0, "edited before any ticket was made");
  assert.equal(staleTickets(null, tickets), 0, "never edited");
});

test("a /to-spec body splits into its sections, user stories numbered as written", () => {
  const body = [
    "## Problem Statement",
    "",
    "Reviewing means three places.",
    "",
    "## Solution",
    "One view.",
    "",
    "## User Stories",
    "",
    "1. As the owner, I see every spec.",
    "2. As the owner, I review code",
    "   without leaving bb.",
    "",
    "## Implementation Decisions",
    "- zod",
    "",
    "## Out of Scope",
    "Merging.",
  ].join("\n");
  assert.deepEqual(specSections(body), {
    problem: "Reviewing means three places.",
    solution: "One view.",
    stories: [
      { n: 1, text: "As the owner, I see every spec." },
      { n: 2, text: "As the owner, I review code without leaving bb." },
    ],
    outOfScope: "Merging.",
    rest: "## Implementation Decisions\n- zod",
  });
});

test("bulleted stories number from 1; a body without the sections gives null", () => {
  assert.deepEqual(specSections("## User stories\n- First\n- Second")?.stories, [
    { n: 1, text: "First" },
    { n: 2, text: "Second" },
  ]);
  assert.equal(specSections("Just a note about the idea."), null);
});

test("the spec page drops nothing: intro, subheadings, code comments, prose stories and repeated headings all survive", () => {
  const spec = specSections([
    "Intro line", "## Problem", "Slow.", "### Who", "Everyone.", "```sh", "# not a heading", "```",
    "## User Stories", "Prose only.", "## Testing Decisions", "Seam X", "## Problem", "Again.",
  ].join("\n"));
  assert.equal(spec?.problem, "Slow.\n### Who\nEveryone.\n```sh\n# not a heading\n```");
  assert.deepEqual(spec?.stories, []);
  assert.equal(spec?.rest, "Intro line\n## Testing Decisions\nSeam X\n## Problem\nAgain.\n\n## User Stories\nProse only.");
});

test("a spec's tickets with an open PR carry its size from GitHub; others don't", async (t) => {
  const issue = (number: number, extra: object = {}) => ({ number, title: `T${number}`, state: "open", labels: [], body: "", html_url: `i${number}`, closed_at: null, ...extra });
  const routes: Record<string, unknown> = {
    "/repos/o/r/issues/14": issue(14, { created_at: "2026-12-10T10:05:00Z" }),
    "/repos/o/r/issues/14/sub_issues?per_page=100": [issue(17), issue(18, { state: "closed" }), issue(19)],
    "/repos/o/r/pulls?state=all&sort=updated&direction=desc&per_page=100": [
      { number: 23, state: "open", merged_at: null, html_url: "p23", body: "Closes #17 and fixes #19" },
      { number: 22, state: "closed", merged_at: "2026-12-01", html_url: "p22", body: "Closes #18" },
    ],
    "/repos/o/r/pulls/23": { number: 23, changed_files: 9, additions: 142, deletions: 18 },
    "/graphql": { data: { repository: { issue: { lastEditedAt: null } } } },
  };
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const path = url.replace("https://api.github.com", "");
    asked.push(path);
    return path in routes ? new Response(JSON.stringify(routes[path])) : new Response("missing", { status: 404 });
  });
  const spec = await createGitHubBoard("o/r", "tok", AbortSignal.timeout(5000), "wkng").getSpec("14");
  assert.deepEqual(
    spec.tickets.map((r) => [r.id, r.status, r.prSize]),
    [
      ["17", "review", { files: 9, additions: 142, deletions: 18 }],
      ["18", "merged", null],
      ["19", "review", { files: 9, additions: 142, deletions: 18 }],
    ],
  );
  assert.equal(asked.filter((path) => path === "/repos/o/r/pulls/23").length, 1, "one read per shared PR");
  assert.equal(asked.includes("/repos/o/r/pulls/22"), false, "merged PRs need no size");
  assert.equal(spec.createdAt, "2026-12-10T10:05:00Z", "a typed /to-spec's published spec is told apart by when it was made");
});

test("a blocked-labelled afk ticket waits: Ting refuses to run it, so it isn't ready", () => {
  assert.equal(deriveStatus({ ...open, labels: ["afk", "blocked"] }), "waiting");
});

test("a ticket body gives its What to build and the acceptance-criteria checklist, ticked or not", () => {
  const body = [
    "## Parent",
    "",
    "#18",
    "",
    "## What to build",
    "",
    "Add Active / Drafts / Done tabs.",
    "",
    "## Acceptance criteria",
    "",
    "- [ ] Tabs show counts that match the list",
    "- [x] A spec moves to Done",
    "* [X] Selected tab survives",
    "  a reload",
    "- not a checklist item",
  ].join("\n");
  assert.deepEqual(ticketSections(body), {
    whatToBuild: "Add Active / Drafts / Done tabs.",
    criteria: [
      { text: "Tabs show counts that match the list", done: false },
      { text: "A spec moves to Done", done: true },
      { text: "Selected tab survives a reload", done: true },
    ],
    rest: "## Acceptance notes\n- not a checklist item",
  });
});

test("a ticket without an acceptance checklist has no criteria; one without either section gives null", () => {
  assert.deepEqual(ticketSections("## What to build\nA thing.\n\n## Acceptance criteria\nIt works."), { whatToBuild: "A thing.", criteria: [], rest: "## Acceptance notes\nIt works." });
  assert.deepEqual(ticketSections("## What to build\nA thing.\n\n## Notes\n- [ ] not criteria"), { whatToBuild: "A thing.", criteria: [], rest: "## Notes\n- [ ] not criteria" }, "a checklist under another heading");
  assert.equal(ticketSections("Just some words."), null);
});

test("history keeps the timeline events the Details tab shows, newest first, with you for the viewer", () => {
  const timeline = [
    { event: "labeled", created_at: "2026-12-02T10:00:00Z", actor: { login: "wkng" }, label: { name: "afk" } },
    { event: "labeled", created_at: "2026-12-02T10:01:00Z", actor: { login: "wkng" }, label: { name: "enhancement" } },
    { event: "commented", created_at: "2026-12-02T11:00:00Z", actor: { login: "bot" } },
    { event: "labeled", created_at: "2026-12-03T09:00:00Z", actor: { login: "ting-bot" }, label: { name: "in-progress" } },
    { event: "cross-referenced", created_at: "2026-12-03T12:00:00Z", actor: { login: "ting-bot" }, source: { type: "issue", issue: { number: 23, pull_request: {}, repository: { full_name: "o/r" } } } },
    { event: "cross-referenced", created_at: "2026-12-03T13:00:00Z", actor: { login: "x" }, source: { type: "issue", issue: { number: 40 } } },
    { event: "closed", created_at: "2026-12-04T08:00:00Z", actor: { login: "wkng" } },
  ];
  assert.deepEqual(ticketHistory(timeline, { createdAt: "2026-12-01T10:00:00Z", spec: "#14", viewer: "wkng", repo: "o/r", closingPulls: new Set([23]) }), [
    { kind: "closed", at: "2026-12-04T08:00:00Z", by: "you", detail: null },
    { kind: "pr", at: "2026-12-03T12:00:00Z", by: "ting-bot", detail: "#23" },
    { kind: "labelled", at: "2026-12-03T09:00:00Z", by: "ting-bot", detail: "in-progress" },
    { kind: "labelled", at: "2026-12-02T10:00:00Z", by: "you", detail: "afk" },
    { kind: "created", at: "2026-12-01T10:00:00Z", by: null, detail: "#14" },
  ]);
});

test("a ticket outside any spec was just created", () => {
  assert.deepEqual(ticketHistory([], { createdAt: "2026-12-01T10:00:00Z", spec: null, viewer: "wkng", repo: "o/r", closingPulls: new Set() }), [{ kind: "created", at: "2026-12-01T10:00:00Z", by: null, detail: null }]);
});

test("a GitHub ticket's history names only this repo's PRs that close it, not ones that mention it", async (t) => {
  const issue = (number: number, extra: object = {}) => ({ number, title: `T${number}`, state: "open", labels: [], body: "", html_url: `i${number}`, closed_at: null, created_at: "2026-12-01T10:00:00Z", ...extra });
  const routes: Record<string, unknown> = {
    "/repos/o/r/issues/28": issue(28, { labels: [{ name: "afk" }] }),
    "/repos/o/r/issues/28/parent": issue(14),
    "/repos/o/r/issues/28/dependencies/blocked_by?per_page=100": [],
    "/repos/o/r/issues/28/dependencies/blocking?per_page=100": [],
    "/repos/o/r/issues/28/timeline?per_page=100": [
      { event: "labeled", created_at: "2026-12-02T10:00:00Z", actor: { login: "wkng" }, label: { name: "afk" } },
      { event: "cross-referenced", created_at: "2026-12-03T10:00:00Z", actor: { login: "bot" }, source: { issue: { number: 31, pull_request: {}, repository: { full_name: "o/r" } } } },
      { event: "cross-referenced", created_at: "2026-12-03T11:00:00Z", actor: { login: "bot" }, source: { issue: { number: 23, pull_request: {}, repository: { full_name: "o/r" } } } },
      { event: "cross-referenced", created_at: "2026-12-03T12:00:00Z", actor: { login: "z" }, source: { issue: { number: 23, pull_request: {}, repository: { full_name: "else/where" } } } },
    ],
    "/repos/o/r/pulls?state=all&sort=updated&direction=desc&per_page=100": [
      { number: 31, state: "open", merged_at: null, html_url: "p31", body: "Closes #29; unblocks #28" },
      { number: 23, state: "closed", merged_at: null, html_url: "p23", body: "Fixes #28" },
    ],
  };
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const path = url.replace("https://api.github.com", "");
    return path in routes ? new Response(JSON.stringify(routes[path])) : new Response("missing", { status: 404 });
  });
  const ticket = await createGitHubBoard("o/r", "tok", AbortSignal.timeout(5000), "wkng").getTicket("14", "28");
  assert.deepEqual(ticket.history, [
    { kind: "pr", at: "2026-12-03T11:00:00Z", by: "bot", detail: "#23" },
    { kind: "labelled", at: "2026-12-02T10:00:00Z", by: "you", detail: "afk" },
    { kind: "created", at: "2026-12-01T10:00:00Z", by: null, detail: "#14" },
  ]);
});

test("code and eligibility need only the issue and current pulls, including blocker counts", async (t) => {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path === "/repos/o/r/pulls") return Response.json([{ number: 9, state: "open", html_url: "pr", body: "Closes #1" }]);
    if (/\/issues\/[12]$/.test(path)) {
      return Response.json({ number: Number(path.at(-1)), state: "open", labels: ["afk"], issue_dependencies_summary: { blocked_by: 1 } });
    }
    throw Error("unexpected request " + path);
  });
  const board = createGitHubBoard("o/r", "token", AbortSignal.timeout(5000), "viewer");
  const ticket = await board.getTicketSummary("1");
  assert.equal(ticket.pr?.number, 9);
  assert.equal(ticket.status, "review");
  assert.equal((await board.getTicketSummary("2")).status, "waiting");
  assert.equal(calls.length, 3, "one pull list for the batch");
  const fresh = createGitHubBoard("o/r", "token", AbortSignal.timeout(5000), "viewer");
  await fresh.getTicketSummary("1");
  assert.equal(calls.length, 5, "a new action refreshes both the issue and the pull list");
});

test("a large sidebar limits parallel requests and drops queued reads on cancellation", async (t) => {
  const controller = new AbortController();
  const specs = Array.from({ length: 30 }, (_, number) => ({ number, state: "open", sub_issues_summary: { total: 1 } }));
  let started = 0;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/issues")) return Response.json(specs);
    if (path.endsWith("/pulls")) return Response.json([]);
    started++;
    await new Promise<void>((resolve) => setImmediate(resolve));
    controller.abort();
    return Response.json([]);
  });
  const board = createGitHubBoard("o/r", "token", controller.signal, "viewer");
  await assert.rejects(board.listSpecs(), { name: "AbortError" });
  assert.equal(started, 8);
});

test("the sidebar starts sub-issues without waiting for the pull list", async (t) => {
  let started = false;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/issues")) return Response.json([{ number: 7, state: "open", sub_issues_summary: { total: 1 } }]);
    if (path.endsWith("/pulls")) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.ok(started);
    } else {
      assert.ok(path.endsWith("/issues/7/sub_issues"));
      started = true;
    }
    return Response.json([]);
  });
  const board = createGitHubBoard("o/r", "token", AbortSignal.timeout(5000), "viewer");
  assert.equal((await board.listSpecs())[0]?.id, "7");
});

test("the approval page gets a spec in short: what it does, what was decided and what is left out", () => {
  const body = ["## Problem Statement", "Slow.", "", "## Solution", "One view.", "", "## Implementation Decisions", "### Storage", "- Use zod", "  for input", "", "| a | b |", "| - | - |", "- No cache",
    "", "## Out of Scope", "Merging.", "", "Deploying."].join("\n");
  assert.deepEqual(specBrief(body), { lead: "One view.", decided: ["Use zod for input", "No cache"], notIncluded: ["Merging.", "Deploying."] });
  assert.deepEqual(specBrief("Just an idea.\n\nMore."), { lead: "Just an idea.\n\nMore.", decided: [], notIncluded: [] });
});

test("a ticket's text is edited in two fields, and saving loses nothing", () => {
  const body = "Role: ready-for-agent\n\n## What to build\n\nA thing.\n\n## Notes\n\nCareful.\n\n## Acceptance criteria\n\n- [x] Works\n- [ ] Tested\n  twice\n\n## Blocked by\n\nT-1";
  const fields = ticketFields(body);
  assert.equal(fields.doneWhen, "Works\nTested twice");
  for (const kept of ["Role: ready-for-agent", "A thing.", "## Notes", "Careful.", "## Blocked by", "T-1"]) assert.ok(fields.build.includes(kept), kept);
  assert.equal(withTicketFields(body, fields), body);
  const saved = withTicketFields(body, { ...fields, doneWhen: "Works\n\nFast" });
  assert.deepEqual(ticketSections(saved)?.criteria, [{ text: "Works", done: true }, { text: "Fast", done: false }]);
  assert.equal(ticketFields(saved).build, fields.build);

  assert.deepEqual(ticketFields("Just words."), { build: "Just words.", doneWhen: "" });
  assert.equal(withTicketFields("", { build: "A thing.", doneWhen: "" }), "A thing.");
  assert.equal(withTicketFields("", { build: "A thing.", doneWhen: "Works" }), "## What to build\n\nA thing.\n\n## Acceptance criteria\n\n- [ ] Works");
  // Prose under that heading is not a list, so it stays where the user can see it as it was written.
  assert.deepEqual(ticketFields("## What to build\nA thing.\n\n## Acceptance criteria\nIt works."), { build: "A thing.\n\n## Acceptance criteria\nIt works.", doneWhen: "" });
});

test("saving a ticket keeps a section above What to build where it was", () => {
  for (const above of ["## Parent\n\nS-1 Checkout", "## Context\n\nWhy.", "Role: ready-for-agent"]) {
    const body = `${above}\n\n## What to build\n\nThe thing.\n\n## Acceptance criteria\n\n- [ ] Works`;
    const fields = ticketFields(body);
    const saved = withTicketFields(body, { ...fields, build: fields.build.replace("The thing", "The better thing") });
    assert.equal(saved, body.replace("The thing", "The better thing"));
    assert.equal(ticketSections(saved)?.whatToBuild, "The better thing.");
  }
});

test("an item added to criteria that are not a checklist joins their section", () => {
  for (const [old, after] of [["- Works", ""], ["It works.", "\n\n## Notes\n\nCareful."], ["- [x] Fast\n\nIt works.", ""]]) {
    const body = `## What to build\n\nA thing.\n\n## Acceptance criteria\n\n${old}${after}`;
    const saved = withTicketFields(body, { ...ticketFields(body), doneWhen: "New item" });
    assert.equal(saved, `## What to build\n\nA thing.\n\n## Acceptance criteria\n\n${old}\n- [ ] New item${after}`);
    assert.deepEqual(ticketSections(saved)?.criteria.at(-1), { text: "New item", done: false });
  }
});
