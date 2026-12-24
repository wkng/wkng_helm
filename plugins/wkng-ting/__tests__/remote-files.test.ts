import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createLocalBoard } from "../local-board.ts";
import { createRemoteBoard, createRemoteFiles } from "../remote-files.ts";

// A fake api.github.com for one repository, `o/r`, whose branches point at commits holding these files.
type Commit = Record<string, string>;
const b64 = (s: string) => Buffer.from(s).toString("base64");
const blobSha = (s: string) => createHash("sha1").update(s).digest("hex");

function fakeGitHub(repo: { defaultBranch: string; branches: Record<string, string>; commits: Record<string, Commit>; pulls?: Record<string, unknown>; truncated?: boolean }) {
  const requests: string[] = [];
  const blobs = new Map(Object.values(repo.commits).flatMap((c) => Object.values(c).map((text) => [blobSha(text), text] as const)));
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  globalThis.fetch = (async (input: string | URL) => {
    const url = new URL(String(input));
    const path = decodeURIComponent(url.pathname).replace("/repos/o/r", "");
    requests.push(`${path}${url.search}`);
    if (path === "") return json({ default_branch: repo.defaultBranch });
    if (path.startsWith("/pulls/")) return json(repo.pulls?.[path.slice(7)] ?? {}, repo.pulls?.[path.slice(7)] ? 200 : 404);
    let m = path.match(/^\/branches\/(.+)$/);
    if (m) return repo.branches[m[1]] ? json({ commit: { sha: repo.branches[m[1]] } }) : json({ message: "Branch not found" }, 404);
    m = path.match(/^\/git\/trees\/([^:]+):(.+)$/);
    if (m && url.searchParams.get("recursive") === "1") {
      const files = Object.entries(repo.commits[m[1]] ?? {}).filter(([p]) => p.startsWith(`${m![2]}/`));
      if (!files.length) return json({ message: "Not Found" }, 404);
      const tree = files.map(([p, text]) => ({ path: p.slice(m![2].length + 1), type: "blob", sha: blobSha(text) }));
      return json({ tree: [{ path: "x", type: "tree", sha: "t" }, ...tree], truncated: repo.truncated ?? false });
    }
    m = path.match(/^\/git\/blobs\/(\w+)$/);
    if (m) return json({ content: b64(blobs.get(m[1])!), encoding: "base64" });
    m = path.match(/^\/contents\/(.+)$/);
    if (m) {
      const text = repo.commits[url.searchParams.get("ref")!]?.[m[1]];
      return text === undefined ? json({ message: "Not Found" }, 404) : json({ type: "file", content: b64(text), encoding: "base64" });
    }
    return json({ message: `unexpected ${path}` }, 500);
  }) as typeof fetch;
  return requests;
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const ticket = (status: string) => `# 02: Figure tiles\n\nStatus: ${status}\n`;

test("markdown tickets read as they are on the base branch on GitHub, not as the local checkout has them", async () => {
  fakeGitHub({
    defaultBranch: "main",
    branches: { main: "c-main", "feat/drop-agentcore": "c-feat" },
    commits: {
      "c-main": { ".scratch/answers/issues/02-figure-tiles.md": ticket("ready-for-agent") },
      "c-feat": { ".scratch/answers/spec.md": "# Answers\n", ".scratch/answers/issues/02-figure-tiles.md": ticket("resolved"), "docs/agents/triage-labels.md": "" },
    },
  });
  const files = await createRemoteFiles({ repository: "o/r", token: "t", baseBranch: "feat/drop-agentcore", signal: AbortSignal.timeout(5000), blobs: new Map() });
  assert.deepEqual((await files.list(".scratch")).sort(), ["answers/issues/02-figure-tiles.md", "answers/spec.md"]);
  assert.equal(await files.read(".scratch/answers/issues/02-figure-tiles.md"), ticket("resolved"));
  assert.equal(await files.read("docs/agents/triage-labels.md"), "", "a file outside the listed folder is read at the same commit");
  assert.equal(await files.read("docs/missing.md"), null);
  assert.deepEqual(files.locate("a.md"), { commit: "c-feat", url: "https://github.com/o/r/blob/c-feat/a.md" });
  const t = await createLocalBoard(files, ".scratch").getTicket("answers", "02");
  assert.equal(t.status, "done");
});

test("with no base branch set, tickets are read from the repository's default branch", async () => {
  fakeGitHub({ defaultBranch: "trunk", branches: { trunk: "c1" }, commits: { c1: { ".scratch/s/issues/01-a.md": ticket("ready-for-agent") } } });
  const files = await createRemoteFiles({ repository: "o/r", token: "t", baseBranch: null, signal: AbortSignal.timeout(5000), blobs: new Map() });
  assert.deepEqual(await files.list(".scratch"), ["s/issues/01-a.md"]);
});

test("an unchanged ticket file is fetched once across board reads: blobs are cached by their hash", async () => {
  const requests = fakeGitHub({ defaultBranch: "main", branches: { main: "c1" }, commits: { c1: { ".scratch/s/issues/01-a.md": ticket("ready-for-agent") } } });
  const blobs = new Map<string, string>();
  for (let i = 0; i < 2; i++) {
    const files = await createRemoteFiles({ repository: "o/r", token: "t", baseBranch: "main", signal: AbortSignal.timeout(5000), blobs });
    await files.list(".scratch");
    assert.equal(await files.read(".scratch/s/issues/01-a.md"), ticket("ready-for-agent"));
  }
  assert.equal(requests.filter((r) => r.startsWith("/git/blobs/")).length, 1);
});

test("a folder too big to read whole says so rather than showing part of it", async () => {
  const many = Object.fromEntries(Array.from({ length: 5001 }, (_, i) => [`.scratch/s/issues/${i}-a.md`, `# ${i}`]));
  fakeGitHub({ defaultBranch: "main", branches: { main: "c1" }, commits: { c1: many } });
  const files = await createRemoteFiles({ repository: "o/r", token: "t", baseBranch: "main", signal: AbortSignal.timeout(5000), blobs: new Map() });
  await assert.rejects(files.list(".scratch"), /more than 5000 files/);

  fakeGitHub({ defaultBranch: "main", branches: { main: "c1" }, commits: { c1: { ".scratch/s/spec.md": "# S" } }, truncated: true });
  const cut = await createRemoteFiles({ repository: "o/r", token: "t", baseBranch: "main", signal: AbortSignal.timeout(5000), blobs: new Map() });
  await assert.rejects(cut.list(".scratch"), /more than 5000 files/);
});

test("a base branch missing on GitHub is an error naming it", async () => {
  fakeGitHub({ defaultBranch: "main", branches: { main: "c1" }, commits: { c1: {} } });
  await assert.rejects(
    createRemoteFiles({ repository: "o/r", token: "t", baseBranch: "dialer", signal: AbortSignal.timeout(5000), blobs: new Map() }),
    /^Error: dialer is not on GitHub \(o\/r\)\. Push it, then retry\.$/,
  );
});

test("a repository the account can't see is not reported as a missing branch", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ message: "Not Found" }), { status: 404, headers: { "content-type": "application/json" } })) as typeof fetch;
  await assert.rejects(
    createRemoteFiles({ repository: "o/r", token: "t", baseBranch: "dialer", signal: AbortSignal.timeout(5000), blobs: new Map() }),
    /^Error: GitHub shows no repository o\/r to this account\./,
  );
});

const managed = {
  project: "app", spec: "answers", repository: "o/r", branch: "bb/answers", base: "trunk",
  environmentId: "env", specThreadId: "thr_answers", prNumber: 7, lastTicketCommit: null,
};
const options = () => ({
  repository: "o/r", token: "t", baseBranch: "trunk", signal: AbortSignal.timeout(5000), blobs: new Map(),
});
const open = { state: "open", head: { ref: "bb/answers", sha: "tip", repo: { full_name: "o/r" } } };

test("open spec PRs contribute only their own folder at the PR head alongside base specs", async () => {
  fakeGitHub({
    defaultBranch: "main", branches: { trunk: "base" }, pulls: { 7: open },
    commits: {
      base: { ".scratch/other/spec.md": "# Other", ".scratch/answers/spec.md": "# Stale" },
      tip: {
        ".scratch/answers/spec.md": "# Answers",
        ".scratch/answers/issues/02-tiles.md": ticket("ready-for-agent"),
        ".scratch/unrelated/spec.md": "# Unrelated",
      },
    },
  });
  const board = createRemoteBoard(options(), ".scratch", [managed]);
  assert.deepEqual((await board.listSpecs()).map(s => s.title).sort(), ["Answers", "Other"]);
  const spec = await board.getSpec("answers");
  assert.equal(spec.specThreadId, "thr_answers");
  assert.equal(spec.tickets[0].status, "ready");
  assert.equal((await board.getTicket("answers", "02")).title, "Figure tiles");
  assert.equal((await board.search("tiles"))[0].spec?.id, "answers");
  assert.equal((await board.getSpec("other")).specThreadId, undefined);
});

test("the first managed spec can appear before the tracker directory exists on base", async () => {
  fakeGitHub({
    defaultBranch: "trunk", branches: { trunk: "empty" }, pulls: { 7: open },
    commits: { empty: {}, tip: { ".scratch/answers/spec.md": "# First" } },
  });
  const board = createRemoteBoard(options(), ".scratch", [managed]);
  assert.deepEqual((await board.listSpecs()).map(s => s.title), ["First"]);
});

test("closed, missing, unrelated and unpublished PRs never replace base specs", async () => {
  const requests = fakeGitHub({
    defaultBranch: "trunk", branches: { trunk: "base" },
    pulls: {
      7: { ...open, state: "closed" },
      8: open,
      9: { ...open, head: { ...open.head, ref: "fork", repo: { full_name: "fork/r" } } },
    },
    commits: { base: { ".scratch/answers/spec.md": "# Base" } },
  });
  const board = createRemoteBoard(options(), ".scratch", [
    managed,
    { ...managed, spec: "other", branch: "other", prNumber: 8 },
    { ...managed, spec: "fork", branch: "fork", prNumber: 9 },
    { ...managed, spec: "missing", prNumber: 10 },
    { ...managed, spec: "draft", prNumber: null },
    { ...managed, spec: "elsewhere", repository: "o/elsewhere", prNumber: 11 },
  ]);
  assert.deepEqual((await board.listSpecs()).map(s => s.title), ["Base"]);
  assert.equal((await board.getSpec("answers")).specThreadId, undefined);
  assert.ok(!requests.includes("/pulls/11"));
  assert.ok(!requests.some(r => r.includes("tip:")));
});

test("opening a managed ticket reads only its PR and links the displayed revision", async () => {
  const requests = fakeGitHub({
    defaultBranch: "trunk", branches: { trunk: "base" }, pulls: { 7: open },
    commits: { tip: { ".scratch/answers/issues/02-tiles.md": ticket("resolved") } },
  });
  const board = createRemoteBoard(options(), ".scratch", [managed, { ...managed, spec: "other", prNumber: 8 }]);
  const detail = await board.getTicket("answers", "02");
  assert.deepEqual(detail.location, {
    kind: "local", path: ".scratch/answers/issues/02-tiles.md",
    file: { commit: "tip", url: "https://github.com/o/r/blob/tip/.scratch/answers/issues/02-tiles.md" },
  });
  assert.deepEqual(requests.filter(r => r.startsWith("/pulls/") || r.startsWith("/branches/")), ["/pulls/7"]);
});

test("notes alone in a PR folder do not hide the base spec", async () => {
  fakeGitHub({
    defaultBranch: "trunk", branches: { trunk: "base" }, pulls: { 7: open },
    commits: { base: { ".scratch/answers/spec.md": "# Base" }, tip: { ".scratch/answers/notes.md": "Notes" } },
  });
  const board = createRemoteBoard(options(), ".scratch", [managed]);
  assert.deepEqual((await board.listSpecs()).map(s => s.title), ["Base"]);
  assert.equal((await board.getSpec("answers")).specThreadId, undefined);
});

test("only managed tickets needing triage or information offer Triage, including mapped labels", async () => {
  fakeGitHub({
    defaultBranch: "trunk", branches: { trunk: "base" }, pulls: { 7: open },
    commits: {
      base: { ".scratch/other/issues/01-old.md": ticket("needs-info") },
      tip: {
        "docs/agents/triage-labels.md": "| `needs-info` | `ask-owner` | |",
        ".scratch/answers/issues/01-new.md": ticket("needs-triage"),
        ".scratch/answers/issues/02-info.md": ticket("needs-info"),
        ".scratch/answers/issues/03-custom.md": ticket("ask-owner"),
        ".scratch/answers/issues/04-ready.md": ticket("ready-for-agent"),
        ".scratch/answers/issues/05-unknown.md": ticket("unknown"),
        ".scratch/answers/issues/06-missing.md": "# Missing",
      },
    },
  });
  const board = createRemoteBoard(options(), ".scratch", [managed]);
  for (const id of ["01", "02", "03", "04", "05", "06"]) {
    const detail = await board.getTicket("answers", id);
    assert.equal(detail.specThreadId, "thr_answers");
    assert.equal(detail.canTriage, Number(id) <= 3, id);
  }
  const old = await board.getTicket("other", "01");
  assert.equal(old.specThreadId, undefined);
  assert.ok(!old.canTriage);
});
