import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { backlogService } from "../backlog-service.ts";
import { createGitHub } from "../github.ts";
import type { Job } from "../run-queue.ts";
import type { RunRecord } from "../run-record.ts";
import type { TrackerConfig } from "../rpc.ts";

type Pull = { number: number; state: string; merged: boolean; draft: boolean; title: string; body: string; user: { id: number };
  base: { ref: string }; head: { ref: string; sha: string; repo: { full_name: string } } };

/** The few GitHub endpoints the flow uses. Commits are numbered, and each one contains its parents. */
function fakeGitHub(repository = "team/web", first = 100) {
  let commits = 0;
  const sha = () => String(++commits).padStart(40, "0");
  const history = new Map<string, Set<string>>();
  const commit = (...parents: string[]) => {
    const id = sha();
    history.set(id, new Set([id, ...parents.flatMap(p => [...history.get(p)!])]));
    return id;
  };
  const refs = new Map([["main", commit()]]);
  const pulls: Pull[] = [];
  const reviews: { number: number; user: { id: number }; state: string; commit_id: string; submitted_at: string; author_association?: string }[] = [];
  let failNext = "";
  const view = (p: Pull) => ({ ...p, head: { ...p.head, sha: p.state === "open" ? refs.get(p.head.ref)! : p.head.sha } });
  async function fetch(url: string, init: RequestInit = {}) {
    const method = init.method ?? "GET";
    const path = decodeURIComponent(url.split("/repos/" + repository)[1]!);
    const body = init.body ? JSON.parse(String(init.body)) : null;
    const route = `${method} ${path}`;
    if (failNext && route.startsWith(failNext)) { failNext = ""; return new Response("busy", { status: 502 }); }
    let m;
    if ((m = /^GET \/git\/ref\/heads\/(.+)$/.exec(route))) return Response.json({ object: { sha: refs.get(m[1]!) } });
    if ((m = /^GET \/branches\/(.+)$/.exec(route))) return refs.has(m[1]!) ? Response.json({}) : new Response("", { status: 404 });
    if (route.startsWith("GET /git/commits/")) return Response.json({ tree: { sha: "tree" } });
    if (route === "POST /git/commits") return Response.json({ sha: commit(...body.parents) });
    if (route === "POST /git/refs") { refs.set(body.ref.replace("refs/heads/", ""), body.sha); return Response.json({}); }
    if ((m = /^GET \/compare\/(.+)\.\.\.([^?]+)/.exec(route))) {
      const [a, b] = [m[1]!, m[2]!].map(r => refs.get(r) ?? r);
      return Response.json({ status: history.get(b!)!.has(a!) ? "ahead" : "diverged", files: [], ahead_by: 1 });
    }
    if ((m = /^GET \/pulls\?state=open&head=team:(.+)&per_page=1$/.exec(route)))
      return Response.json(pulls.filter(p => p.state === "open" && p.head.ref === m![1]).map(view));
    if (route === "POST /pulls") {
      const pull = { number: first + pulls.length, state: "open", merged: false, draft: body.draft, title: body.title, body: body.body, user: { id: 1 },
        base: { ref: body.base }, head: { ref: body.head, sha: refs.get(body.head)!, repo: { full_name: repository } } };
      pulls.push(pull);
      return Response.json(pull);
    }
    if ((m = /^GET \/pulls\/(\d+)$/.exec(route))) return Response.json(view(pulls.find(p => p.number === Number(m![1]))!));
    if ((m = /^GET \/pulls\/(\d+)\/reviews/.exec(route))) return Response.json(reviews.filter(r => r.number === Number(m![1])));
    throw Error("Unexpected " + route);
  }
  return {
    fetch, pulls, refs, commit, fail(route: string) { failNext = route; },
    /** A person approves the PR's current commit. */
    approve(number: number, author_association = "MEMBER", id = 2) {
      const p = view(pulls.find(p => p.number === number)!);
      reviews.push({ number, user: { id }, state: "APPROVED", commit_id: p.head.sha, submitted_at: new Date().toISOString(), author_association });
    },
    /** A person asks for changes on the PR's current commit. */
    requestChanges(number: number, author_association = "MEMBER") {
      const p = view(pulls.find(p => p.number === number)!);
      reviews.push({ number, user: { id: 2 }, state: "CHANGES_REQUESTED", commit_id: p.head.sha, submitted_at: new Date().toISOString(), author_association });
    },
    /** A reviewed commit reaches the spec branch, and its PR if there is none yet. */
    land(branch: string, title: string) {
      const tip = commit(refs.get(branch) ?? refs.get("main")!);
      refs.set(branch, tip);
      const pr = pulls.find(p => p.head.ref === branch) ?? { number: first + pulls.length, state: "open", merged: false, draft: false, title, body: "",
        user: { id: 1 }, base: { ref: "main" }, head: { ref: branch, sha: tip, repo: { full_name: repository } } };
      if (!pulls.includes(pr)) pulls.push(pr);
      return { tip, number: pr.number };
    },
    squash(number: number) {
      const p = pulls.find(p => p.number === number)!;
      Object.assign(p, { state: "closed", merged: true, head: { ...p.head, sha: refs.get(p.head.ref)! } });
      refs.set(p.base.ref, commit(refs.get(p.base.ref)!));
      refs.delete(p.head.ref);
    },
  };
}

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "ting-flow-"));
  t.after(() => rmSync(root, { recursive: true }));
  const checkout = (repository: string) => {
    const path = join(root, repository.replace("/", "-"));
    execFileSync("git", ["init", "-q", path]);
    execFileSync("git", ["-C", path, "remote", "add", "origin", `https://github.com/${repository}.git`]);
    return path;
  };
  const hub = fakeGitHub();
  const api = fakeGitHub("team/api", 200);
  const paths = { proj_web: checkout("team/web"), proj_api: checkout("team/api"), proj_web2: "" };
  paths.proj_web2 = paths.proj_web;
  t.mock.method(globalThis, "fetch", (url: string, init?: RequestInit) => (url.includes("/repos/team/api") ? api : hub).fetch(url, init));
  const db = new DatabaseSync(":memory:");
  const records = new Map<string, RunRecord>();
  const jobs: Job[] = [];
  let busy: string | null = null;
  const sent: string[] = [];
  const pushes: { title: string; body: string }[] = [];
  const bb = {
    log: { warn() {} },
    storage: { database: () => db, migrate: (_: unknown, sql: string[]) => sql.forEach(s => db.exec(s)) },
    rpc: { experimental_invalidate() {} },
    sdk: { plugins: { callRpc: async (o: { input: typeof pushes[number] }) => { pushes.push(o.input); throw Error("offline"); } }, threads: { send: async (o: { input: { text: string }[] }) => void sent.push(o.input[0]!.text), get: async () => ({ projectId: "proj_web", status: "idle", archivedAt: null }) }, projects: { get: async (o: { projectId: keyof typeof paths }) => ({ sources: [{ isDefault: true, hostId: "host", path: paths[o.projectId] }] }) } },
  };
  const service = backlogService(bb as unknown as BbPluginApi, {
    specialists: async () => ({ mode: "suggest", skills: [] }), capacity: () => true, stopManaged: async () => {}, stopJob: async () => {},
    isBusy: (_, t) => t.ticket === busy,
    token: async () => "token",
    requireTracker: async project => ({ kind: "local", code: { repository: project === "proj_api" ? "team/api" : "team/web", githubUser: "me", baseBranch: "main" } }) as unknown as TrackerConfig,
    readRecord: async (_, t) => records.get(t.ticket) ?? null,
    enqueue: async job => { jobs.push(job); busy = job.ticket; },
  });
  /** What a worker does after its review passes: commit on the parent, push and open the PR. */
  async function work() {
    const job = jobs.at(-1)!;
    const target = job.resolveTarget!();
    const signal = new AbortController().signal;
    const parent = await target.stack!.parent(signal);
    const tip = hub.commit(parent.parentTip!);
    hub.refs.set(target.branch, tip);
    const saved = { base: parent.base, parentTip: parent.parentTip, tip, body: "Reviewed" };
    target.stack!.remember(saved);
    const pr = await target.stack!.publish(createGitHub("team/web", "token", signal), target.title, saved, signal);
    service.passed(Number(job.ticket.slice(2)), "team/web", pr);
    records.set(job.ticket, { implementer: { threadId: "thr_w" }, branch: target.branch, baseCommit: parent.parentTip, queuedAt: 1,
      outcome: { kind: "pass", pr }, rounds: [{ pass: true, commit: tip, startedAt: "2026-12-01T00:00:00Z" }] } as unknown as RunRecord);
    busy = null;
    return pr;
  }
  /** The same for a spec whose tickets share one PR per repository. */
  function pass() {
    const job = jobs.at(-1)!;
    const target = job.resolveTarget!();
    const { tip, number } = (job.repository === "team/api" ? api : hub).land(target.branch, target.title);
    service.passed(Number(job.ticket.slice(2)), job.repository, number);
    records.set(job.ticket, { implementer: { threadId: "thr_w" }, branch: target.branch, baseCommit: "1", queuedAt: 1, phase: "done",
      outcome: { kind: "pass", pr: number }, rounds: [{ pass: true, commit: tip, startedAt: "2026-12-01T00:00:00Z" }] } as unknown as RunRecord);
    busy = null;
    return number;
  }
  const { handlers } = service;
  const board = async () => (await handlers.backlog())[0]!;
  const ticket = async (id: number) => (await board()).tickets.find(t => t.id === id)!;
  return { hub, api, db, records, pass, handlers, commands: service.commands, reviewed: service.reviewed, sent, pushes, jobs, work, board, ticket, reconcile: service.reconcile,
    /** The current run ends with findings and leaves its commits in the worktree. */
    changesRequested() {
      const job = jobs.at(-1)!;
      records.set(job.ticket, { implementer: { threadId: "thr_w" }, branch: "bb/work", baseCommit: "1", queuedAt: 1,
        outcome: { kind: "changes", updated: true }, rounds: [{ pass: false }] } as unknown as RunRecord);
      busy = null;
    },
    reReview(id: number, spec: number) { return handlers.reReview({ project: "proj_web", spec: `S-${spec}`, ticket: `T-${id}` }); },
    async plan() {
      const spec = await handlers.saveSpec({ title: "Checkout", body: "", strategy: "stacked" });
      const add = (title: string) => handlers.saveTicket({ spec: spec.id, title, body: "", project: "proj_web", status: "ready" });
      return [await add("First"), await add("Second")] as const;
    },
    async shared() {
      const spec = await handlers.saveSpec({ title: "Checkout", body: "" });
      return (title: string, project: "proj_web" | "proj_web2" | "proj_api", after: number | null = null) =>
        handlers.saveTicket({ spec: spec.id, title, body: "", project, status: "ready", after });
    },
    async run(id: number) { await handlers.runTicket({ id, revision: (await ticket(id)).revision }); },
    async set(id: number, status: "todo" | "done") { const { running: _, result: __, ...t } = await ticket(id); return handlers.saveTicket({ ...t, status }); },
    async done(id: number) { return this.set(id, "done"); },
  };
}

test("a stacked spec keeps one PR into main, and every ticket PR merges into it", async t => {
  const f = setup(t);
  const [a, b] = await f.plan();
  await f.run(a.id);
  const { branch } = await f.board();
  assert.deepEqual(f.hub.pulls.map(p => [p.head.ref, p.base.ref, p.draft, p.title]), [[branch, "main", true, `S-${a.spec} · Checkout`]]);
  await assert.rejects(f.run(b.id), /T-\d+ is running/);
  assert.equal(await f.work(), 101);
  assert.equal(f.hub.pulls[1]!.base.ref, branch);

  await assert.rejects(f.run(b.id), /Merge the PR for T-1 into the spec PR/);
  await assert.rejects(f.done(a.id), /not merged yet/);
  f.hub.squash(101);
  const done = await f.done(a.id);
  assert.deepEqual([done.status, done.syncNote], ["done", "Merged"]);

  await f.run(b.id);
  assert.equal(await f.work(), 102);
  assert.equal(f.hub.pulls[2]!.base.ref, branch);
  f.hub.squash(102);
  await f.reconcile();
  assert.equal((await f.ticket(b.id)).status, "done");

  assert.deepEqual(f.hub.pulls.filter(p => p.base.ref === "main").map(p => [p.number, p.state]), [[100, "open"]]);
  assert.notEqual((await f.board()).state.state, "Merged");
  f.hub.squash(100);
  await f.reconcile();
  assert.equal((await f.board()).state.state, "Merged");
});

test("a failed spec PR is finished on the next start without a second branch or PR", async t => {
  const f = setup(t);
  const [a] = await f.plan();
  f.hub.fail("POST /pulls");
  await assert.rejects(f.run(a.id), /502/);
  assert.equal(f.jobs.length, 0);
  const { branch } = await f.board();
  const started = f.hub.refs.get(branch);
  await f.run(a.id);
  assert.equal(f.hub.refs.get(branch), started);
  assert.equal(f.hub.pulls.length, 1);
  assert.equal(f.jobs.length, 1);
});

test("two starts at once open one spec PR and one run", async t => {
  const f = setup(t);
  const [a, b] = await f.plan();
  const results = await Promise.allSettled([f.run(a.id), f.run(b.id)]);
  assert.deepEqual(results.map(r => r.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(f.hub.pulls.length, 1);
  assert.equal(f.jobs.length, 1);
});

test("the spec thread can start a re-review and always hears how it ended", async t => {
  const f = setup(t);
  const args = { positionals: {}, passthrough: [], help: "" };
  const ctx = { threadId: "thr_spec", projectId: "proj_web" };
  await f.commands["create-plan"].run({ ...args, options: { title: "Checkout", body: "", stacked: true } }, ctx);
  await f.commands["add-ticket"].run({ ...args, options: { title: "First", body: "", status: "ready" } }, ctx);
  const [a] = (await f.board()).tickets;
  await f.run(a!.id);
  f.changesRequested();
  const review = async (options: { ticket: number; revision: number }, threadId = "thr_spec") =>
    f.commands["review-ticket"].run({ ...args, options }, { ...ctx, threadId });
  const { revision } = await f.ticket(a!.id);
  await assert.rejects(review({ ticket: a!.id, revision }, "thr_w"), /planning thread/);
  await assert.rejects(review({ ticket: a!.id, revision: revision + 1 }), /changed/);
  assert.equal(f.jobs.length, 1);
  await review({ ticket: a!.id, revision });
  assert.ok(f.jobs.at(-1)!.reviewOnly);

  f.changesRequested();
  await f.reviewed(a!.id);
  assert.match(f.sent.at(-1)!, /Re-review of T-1 finished\.\nT-1 Changes requested/);
  assert.equal(f.pushes.length, 1);
  assert.match(f.pushes[0]!.title + f.pushes[0]!.body, /S-1 needs you.*T-1: Changes requested/);

  await review({ ticket: a!.id, revision: (await f.ticket(a!.id)).revision });
  await f.work();
  await f.reviewed(a!.id);
  assert.match(f.sent.at(-1)!, /T-1 .*pull\/101/);
  assert.equal(f.pushes.length, 1);
});

test("re-review publishes a ticket without a PR and only approves one that has a PR", async t => {
  const f = setup(t);
  const [a] = await f.plan();
  await f.run(a.id);
  f.changesRequested();
  await f.reReview(a.id, a.spec);
  const publishing = f.jobs.at(-1)!;
  assert.ok(publishing.reviewOnly && publishing.specPr?.stack && publishing.resolveTarget);
  assert.equal(await f.work(), 101);
  assert.equal(f.hub.pulls[1]!.base.ref, (await f.board()).branch);

  await f.reReview(a.id, a.spec);
  const approving = f.jobs.at(-1)!;
  assert.deepEqual([approving.specPr, approving.resolveTarget, approving.trunk], [null, undefined, "main"]);
  assert.equal(f.hub.pulls.length, 2);
});

test("starting a spec queues its first ticket without a turn in the spec thread", async t => {
  const f = setup(t);
  const ctx = { threadId: "thr_spec", projectId: "proj_web" } as never;
  const args = { positionals: {}, passthrough: [], help: "" };
  await f.commands["create-plan"].run({ ...args, options: { title: "Checkout", body: "Scope" } } as never, ctx);
  await f.commands["add-ticket"].run({ ...args, options: { title: "First", body: "Task", status: "ready" } } as never, ctx);
  const { id, revision, tickets: [first] } = await f.board();
  await f.handlers.manageSpec({ id, revision, action: "next", limit: 1, tickets: [{ id: first!.id, revision: first!.revision }] });
  for (let i = 0; i < 100 && !f.jobs.length; i++) await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(f.jobs.map(j => j.ticket), [`T-${first!.id}`]);
  assert.deepEqual(f.sent, []);
});

test("a passed ticket is Done before the merge and releases the next one on the same PR", async t => {
  const f = setup(t);
  const add = await f.shared();
  const a = await add("First", "proj_web"), b = await add("Second", "proj_web", a.id), c = await add("Third", "proj_web", a.id);
  assert.equal((await f.ticket(b.id)).state.line, "Waits for “First”");
  await assert.rejects(f.run(b.id), /Waiting for T-1/);
  await f.run(a.id);
  assert.equal(f.pass(), 100);
  assert.equal((await f.ticket(a.id)).state.column, "Done");
  await f.run(b.id);
  f.pass();
  await f.reconcile();
  // The second ticket moved the PR's head. That does not undo the first one's review.
  assert.deepEqual((await f.board()).tickets.map(t => t.state.column), ["Done", "Done", "Ready"]);
  await f.run(c.id);
  f.pass();
  await f.reconcile();
  assert.equal((await f.board()).state.state, "Final review");
  f.hub.squash(100);
  await f.reconcile();
  assert.deepEqual((await f.board()).state, { state: "Merged", line: "Merged" });
});

test("a ticket that depends on another repository starts only after that merge, and the spec is merged when both are", async t => {
  const f = setup(t);
  const add = await f.shared();
  const a = await add("API", "proj_api"), b = await add("Form", "proj_web", a.id);
  await f.run(a.id);
  assert.equal(f.pass(), 200);
  await f.reconcile();
  assert.deepEqual((await f.board()).state, { state: "Needs you", line: "Merge PR #200 to continue" });
  await assert.rejects(f.run(b.id), /Merge PR #200 to continue/);
  f.api.squash(200);
  await f.reconcile();
  assert.deepEqual((await f.board()).state, { state: "Ready to run", line: "Ready to run" });
  await f.run(b.id);
  assert.equal(f.pass(), 100);
  await f.reconcile();
  assert.notEqual((await f.board()).state.state, "Merged");
  f.hub.squash(100);
  await f.reconcile();
  assert.equal((await f.board()).state.state, "Merged");
});

test("changes requested on GitHub take Done back until the fix is approved", async t => {
  const f = setup(t);
  const add = await f.shared();
  const a = await add("First", "proj_web");
  await f.run(a.id);
  f.pass();
  f.hub.requestChanges(100);
  await f.reconcile();
  assert.equal((await f.ticket(a.id)).state.column, "Review");
  assert.deepEqual((await f.board()).state, { state: "Needs you", line: "“First”: Changes requested" });
  await assert.rejects(f.done(a.id), /not passed review/);
  f.hub.land((await f.board()).branch, "Fix");
  await f.reconcile();
  await f.reconcile();
  assert.equal((await f.ticket(a.id)).syncNote, "Awaiting re-review");
  assert.equal((await f.ticket(a.id)).state.column, "Review");
});

test("a change request stays open when the PR moves on, until a review passes a newer commit", async t => {
  const f = setup(t);
  const add = await f.shared();
  const a = await add("First", "proj_web"), b = await add("Second", "proj_web"), c = await add("Third", "proj_web", a.id);
  await f.run(a.id);
  f.pass();
  await f.reconcile();
  f.hub.requestChanges(100);
  const key = `T-${a.id}`, run = f.records.get(key)!;
  const approved = (commit: string) => f.records.set(key, { ...run, outcome: { kind: "approved", commit }, rounds: [{ ...run.rounds[0]!, commit, startedAt: "2100-01-01T00:00:00Z" }] });
  approved(run.rounds[0]!.commit!);
  await f.run(b.id);
  f.pass();
  await f.reconcile();
  assert.equal((await f.ticket(a.id)).syncNote, "Awaiting re-review");
  await assert.rejects(f.run(c.id), /Waiting for T-1/);
  const { branch } = await f.board();
  approved(f.hub.land(branch, "Fix").tip);
  f.hub.land(branch, "Later ticket");
  await f.reconcile();
  assert.equal((await f.ticket(a.id)).state.column, "Done");
});

test("an outsider can withdraw their change request by approving", async t => {
  const f = setup(t);
  const add = await f.shared();
  const a = await add("First", "proj_web");
  await f.run(a.id);
  f.pass();
  f.hub.requestChanges(100, "NONE");
  await f.reconcile();
  assert.equal((await f.ticket(a.id)).state.column, "Review");
  f.hub.approve(100, "NONE");
  await f.reconcile();
  assert.equal((await f.ticket(a.id)).state.column, "Done");
});

test("an approval from before a failed re-review does not overrule it", async t => {
  const f = setup(t);
  const add = await f.shared();
  const a = await add("First", "proj_web");
  await f.run(a.id);
  f.pass();
  f.hub.approve(100);
  await f.reconcile();
  f.records.set(`T-${a.id}`, { ...f.records.get(`T-${a.id}`)!, outcome: { kind: "changes", updated: false }, finishedAt: "2100-01-01T00:00:00Z" });
  await f.reconcile();
  assert.equal((await f.ticket(a.id)).state.column, "Review");
});

test("a re-review that ends without a verdict leaves the last one in place", async t => {
  const f = setup(t);
  const add = await f.shared();
  const a = await add("First", "proj_web");
  await f.run(a.id);
  f.pass();
  const run = f.records.get(`T-${a.id}`)!, passed = run.rounds[0]!;
  const failed = { ...passed, round: 2, pass: false, finishedAt: "2100-01-01T00:00:00Z" };
  const settle = async (kind: "stopped" | "fail", rounds: typeof run.rounds) => {
    const outcome = kind === "fail" ? { kind, reason: "GitHub timed out" } : { kind };
    f.records.set(`T-${a.id}`, { ...run, outcome, rounds, finishedAt: "2100-01-02T00:00:00Z" });
    await f.reconcile();
    return (await f.ticket(a.id)).state.column;
  };
  assert.equal(await settle("stopped", [passed]), "Done");
  const { tip } = f.hub.land((await f.board()).branch, "Unreviewed fix");
  assert.equal(await settle("stopped", [passed, { ...passed, round: 2, commit: tip, pass: null }]), "Review");
  assert.equal(await settle("fail", [passed]), "Review");
  f.hub.approve(100);
  assert.equal(await settle("fail", [passed]), "Done");
  assert.equal(await settle("stopped", [passed, failed]), "Review");
});

test("an approval of an older commit does not hide a valid one", async t => {
  const f = setup(t);
  const add = await f.shared();
  const a = await add("First", "proj_web"), b = await add("Second", "proj_web");
  await f.run(a.id);
  f.pass();
  await f.run(b.id);
  const { branch } = await f.board(), old = f.hub.refs.get(branch)!;
  f.pass();
  f.records.set(`T-${b.id}`, { ...f.records.get(`T-${b.id}`)!, outcome: { kind: "changes", updated: false }, finishedAt: "2026-12-02T00:00:00Z" });
  const head = f.hub.refs.get(branch)!;
  f.hub.refs.set(branch, old);
  f.hub.approve(100, "MEMBER", 2);
  f.hub.refs.set(branch, head);
  f.hub.approve(100, "MEMBER", 3);
  await f.reconcile();
  assert.equal((await f.ticket(b.id)).state.column, "Done");
});

test("a member's approval of the fix answers someone else's change request, also after the PR moves on", async t => {
  for (const [requester, fixed, column] of [["MEMBER", true, "Done"], ["NONE", true, "Done"], ["MEMBER", false, "Review"]] as const) {
    const f = setup(t);
    const add = await f.shared();
    const a = await add("First", "proj_web"), b = await add("Second", "proj_web"), c = await add("Third", "proj_web", a.id);
    await f.run(a.id);
    f.pass();
    f.hub.requestChanges(100, requester);
    if (fixed) f.hub.land((await f.board()).branch, "Fix");
    f.hub.approve(100, "MEMBER", 3);
    await f.reconcile();
    assert.equal((await f.ticket(a.id)).state.column, column);
    await f.run(b.id);
    f.pass();
    await f.reconcile();
    assert.equal((await f.ticket(a.id)).state.column, column);
    if (fixed) await f.run(c.id);
    else await assert.rejects(f.run(c.id), /Waiting for T-1/);
  }
});

test("approving an older commit does not answer a change request", async t => {
  const f = setup(t);
  const add = await f.shared();
  const a = await add("First", "proj_web");
  await f.run(a.id);
  f.pass();
  const { branch } = await f.board(), old = f.hub.refs.get(branch)!;
  const { tip } = f.hub.land(branch, "Later ticket");
  f.hub.requestChanges(100);
  f.hub.refs.set(branch, old);
  f.hub.approve(100, "MEMBER", 3);
  f.hub.refs.set(branch, tip);
  f.hub.land(branch, "Another ticket");
  await f.reconcile();
  assert.equal((await f.ticket(a.id)).state.column, "Review");
});

test("votes on a commit without a ticket's code say nothing about that ticket", async t => {
  for (const vote of ["requestChanges", "approve"] as const) {
    const f = setup(t);
    const add = await f.shared();
    const a = await add("First", "proj_web"), b = await add("Second", "proj_web"), c = await add("Third", "proj_web");
    const d = await add("Fourth", "proj_web", b.id);
    await f.run(a.id);
    const old = (f.pass(), f.hub.refs.get((await f.board()).branch)!);
    await f.run(b.id);
    f.hub[vote](100);
    f.pass();
    await f.run(c.id);
    f.pass();
    await f.reconcile();
    assert.equal((await f.ticket(b.id)).state.column, "Done");
    f.hub.refs.set((await f.board()).branch, f.hub.commit(old));
    await f.reconcile();
    assert.equal((await f.ticket(b.id)).state.column, "Review");
    await assert.rejects(f.run(d.id), /Waiting for T-2/);
  }
});

test("after the upgrade, a passed ticket whose PR moved on becomes Done at the next sync", async t => {
  const f = setup(t);
  const add = await f.shared();
  const a = await add("First", "proj_web");
  await f.run(a.id);
  f.pass();
  f.hub.land((await f.board()).branch, "Later ticket");
  f.db.exec("UPDATE tickets SET status='review', syncNote='In review', syncedHead='old'");
  await f.reconcile();
  assert.equal((await f.ticket(a.id)).state.column, "Done");
});

test("a failed re-review takes Done back after the PR moved on, until a person approves", async t => {
  for (const outcome of [{ kind: "changes", updated: false }, { kind: "fail", reason: "The token expired" }] as const) {
    const f = setup(t);
    const add = await f.shared();
    const a = await add("First", "proj_web"), b = await add("Second", "proj_web"), c = await add("Third", "proj_web", a.id);
    await f.run(a.id);
    f.pass();
    await f.run(b.id);
    f.pass();
    await f.reconcile();
    f.records.set(`T-${a.id}`, { ...f.records.get(`T-${a.id}`)!, outcome, finishedAt: "2026-12-02T00:00:00Z" });
    await f.reconcile();
    await f.reconcile();
    assert.deepEqual((await f.board()).tickets.map(t => t.state.column), ["Review", "Done", "Ready"]);
    await assert.rejects(f.run(c.id), /Waiting for T-1/);
    for (const [who, column] of [["NONE", "Review"], ["MEMBER", "Done"]] as const) {
      f.hub.approve(100, who);
      f.hub.land((await f.board()).branch, "Later ticket");
      await f.reconcile();
      assert.equal((await f.ticket(a.id)).state.column, column);
    }
  }
});

test("a ticket is not Done once its code is gone from the PR", async t => {
  const f = setup(t);
  const add = await f.shared();
  const a = await add("First", "proj_web"), b = await add("Second", "proj_web", a.id);
  await f.run(a.id);
  f.pass();
  await f.reconcile();
  f.hub.refs.set((await f.board()).branch, f.hub.commit(f.hub.refs.get("main")!));
  await f.reconcile();
  assert.equal((await f.ticket(a.id)).state.column, "Review");
  await assert.rejects(f.run(b.id), /Waiting for T-1/);
  // Approving the PR without that code says nothing about this ticket.
  f.hub.approve(100);
  await f.reconcile();
  assert.equal((await f.ticket(a.id)).state.column, "Review");
  await assert.rejects(f.run(b.id), /Waiting for T-1/);
  f.hub.land((await f.board()).branch, "Later ticket");
  await f.reconcile();
  assert.equal((await f.ticket(a.id)).state.column, "Review");
});

test("after the upgrade, a ticket approved by a re-review becomes Done although its PR moved on", async t => {
  const f = setup(t);
  const add = await f.shared();
  const a = await add("First", "proj_web");
  await f.run(a.id);
  f.pass();
  const run = f.records.get(`T-${a.id}`)!;
  f.records.set(`T-${a.id}`, { ...run, outcome: { kind: "approved", commit: run.rounds[0]!.commit! } });
  f.hub.land((await f.board()).branch, "Later ticket");
  f.db.exec("UPDATE tickets SET status='review', syncNote='In review', syncedHead='old'");
  await f.reconcile();
  assert.equal((await f.ticket(a.id)).state.column, "Done");
});

test("a merged ticket moved to To do can be set back to Done", async t => {
  const f = setup(t);
  const add = await f.shared();
  const a = await add("First", "proj_web");
  await f.run(a.id);
  f.pass();
  f.hub.squash(100);
  await f.reconcile();
  await f.set(a.id, "todo");
  const saved = await f.done(a.id);
  assert.deepEqual([saved.status, saved.syncNote], ["done", "Merged"]);
});

test("a ticket in another project on the same repository starts before the merge", async t => {
  const f = setup(t);
  const add = await f.shared();
  const a = await add("API", "proj_web"), b = await add("Form", "proj_web2", a.id);
  await f.run(a.id);
  f.pass();
  await f.reconcile();
  assert.equal((await f.board()).state.state, "Ready to run");
  await f.run(b.id);
  assert.equal(f.pass(), 100);
});

test("with a PR per ticket, another repository waits for the spec PR to merge", async t => {
  const f = setup(t);
  const [a] = await f.plan();
  const c = await f.handlers.saveTicket({ spec: a.spec, title: "Other repository", body: "", project: "proj_api", status: "ready", after: a.id });
  await f.run(a.id);
  await f.work();
  f.hub.squash(101);
  await f.reconcile();
  assert.equal((await f.ticket(a.id)).state.column, "Done");
  assert.equal((await f.ticket(c.id)).state.line, "Waits for PR #100 to merge");
  await assert.rejects(f.run(c.id), /Merge PR #100 to continue/);
  f.hub.squash(100);
  await f.reconcile();
  assert.equal((await f.ticket(c.id)).state.waitsFor, null);
  await f.run(c.id);
});

test("a run that waits for a merge needs you, also when a ticket outside the run could start", async t => {
  const f = setup(t);
  await f.commands["create-plan"].run({ positionals: {}, passthrough: [], help: "", options: { title: "Checkout", body: "" } } as never, { threadId: "thr_spec", projectId: "proj_web" } as never);
  const { id, revision } = await f.board();
  const add = (title: string, project: string, after: number | null = null) => f.handlers.saveTicket({ spec: id, title, body: "", project, status: "ready", after });
  const a = await add("API", "proj_api"), b = await add("Form", "proj_web", a.id);
  await f.handlers.manageSpec({ id, revision, action: "start", limit: 1, tickets: [a, b].map(t => ({ id: t.id, revision: t.revision })) });
  for (let i = 0; i < 100 && !f.jobs.length; i++) await new Promise(r => setTimeout(r, 10));
  await add("Added later", "proj_web");
  f.pass();
  await f.reconcile();
  assert.deepEqual((await f.board()).state, { state: "Needs you", line: "Merge PR #200 to continue" });
});
