import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createLocalBoard } from "./local-board.ts";
import { createRemoteFiles } from "./remote-files.ts";

// A fake api.github.com for one repository, `o/r`, whose branches point at commits holding these files.
type Commit = Record<string, string>;
const b64 = (s: string) => Buffer.from(s).toString("base64");
const blobSha = (s: string) => Buffer.from(s).toString("hex").padEnd(40, "0").slice(0, 40);

function fakeGitHub(repo: { defaultBranch: string; branches: Record<string, string>; commits: Record<string, Commit>; truncated?: boolean }) {
  const requests: string[] = [];
  const blobs = new Map(Object.values(repo.commits).flatMap((c) => Object.values(c).map((text) => [blobSha(text), text] as const)));
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  globalThis.fetch = (async (input: string | URL) => {
    const url = new URL(String(input));
    const path = decodeURIComponent(url.pathname).replace("/repos/o/r", "");
    requests.push(`${path}${url.search}`);
    if (path === "") return json({ default_branch: repo.defaultBranch });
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

const locate = (path: string) => ({ hostId: "h", path: `/checkout/${path}` });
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
  const files = await createRemoteFiles({ repository: "o/r", token: "t", baseBranch: "feat/drop-agentcore", signal: AbortSignal.timeout(5000), locate, blobs: new Map() });
  assert.deepEqual((await files.list(".scratch")).sort(), ["answers/issues/02-figure-tiles.md", "answers/spec.md"]);
  assert.equal(await files.read(".scratch/answers/issues/02-figure-tiles.md"), ticket("resolved"));
  assert.equal(await files.read("docs/agents/triage-labels.md"), "", "a file outside the listed folder is read at the same commit");
  assert.equal(await files.read("docs/missing.md"), null);
  assert.deepEqual(files.locate("a.md"), { hostId: "h", path: "/checkout/a.md" }, "bb still opens the checkout's copy");
  const t = await createLocalBoard(files, ".scratch").getTicket("answers", "02");
  assert.equal(t.status, "done");
});

test("with no base branch set, tickets are read from the repository's default branch", async () => {
  fakeGitHub({ defaultBranch: "trunk", branches: { trunk: "c1" }, commits: { c1: { ".scratch/s/issues/01-a.md": ticket("ready-for-agent") } } });
  const files = await createRemoteFiles({ repository: "o/r", token: "t", baseBranch: null, signal: AbortSignal.timeout(5000), locate, blobs: new Map() });
  assert.deepEqual(await files.list(".scratch"), ["s/issues/01-a.md"]);
});

test("an unchanged ticket file is fetched once across board reads: blobs are cached by their hash", async () => {
  const requests = fakeGitHub({ defaultBranch: "main", branches: { main: "c1" }, commits: { c1: { ".scratch/s/issues/01-a.md": ticket("ready-for-agent") } } });
  const blobs = new Map<string, string>();
  for (let i = 0; i < 2; i++) {
    const files = await createRemoteFiles({ repository: "o/r", token: "t", baseBranch: "main", signal: AbortSignal.timeout(5000), locate, blobs });
    await files.list(".scratch");
    assert.equal(await files.read(".scratch/s/issues/01-a.md"), ticket("ready-for-agent"));
  }
  assert.equal(requests.filter((r) => r.startsWith("/git/blobs/")).length, 1);
});

test("a folder too big to read whole says so rather than showing part of it", async () => {
  const many = Object.fromEntries(Array.from({ length: 5001 }, (_, i) => [`.scratch/s/issues/${i}-a.md`, `# ${i}`]));
  fakeGitHub({ defaultBranch: "main", branches: { main: "c1" }, commits: { c1: many } });
  const files = await createRemoteFiles({ repository: "o/r", token: "t", baseBranch: "main", signal: AbortSignal.timeout(5000), locate, blobs: new Map() });
  await assert.rejects(files.list(".scratch"), /more than 5000 files/);

  fakeGitHub({ defaultBranch: "main", branches: { main: "c1" }, commits: { c1: { ".scratch/s/spec.md": "# S" } }, truncated: true });
  const cut = await createRemoteFiles({ repository: "o/r", token: "t", baseBranch: "main", signal: AbortSignal.timeout(5000), locate, blobs: new Map() });
  await assert.rejects(cut.list(".scratch"), /more than 5000 files/);
});

test("a base branch missing on GitHub is an error naming it", async () => {
  fakeGitHub({ defaultBranch: "main", branches: { main: "c1" }, commits: { c1: {} } });
  await assert.rejects(
    createRemoteFiles({ repository: "o/r", token: "t", baseBranch: "dialer", signal: AbortSignal.timeout(5000), locate, blobs: new Map() }),
    /^Error: dialer is not on GitHub \(o\/r\)\. Push it, then retry\.$/,
  );
});

test("a repository the account can't see is not reported as a missing branch", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ message: "Not Found" }), { status: 404, headers: { "content-type": "application/json" } })) as typeof fetch;
  await assert.rejects(
    createRemoteFiles({ repository: "o/r", token: "t", baseBranch: "dialer", signal: AbortSignal.timeout(5000), locate, blobs: new Map() }),
    /^Error: GitHub shows no repository o\/r to this account\./,
  );
});
