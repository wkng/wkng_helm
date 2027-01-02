import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { backlogService } from "../backlog-service.ts";
import type { RunRecord } from "../run-record.ts";
import type { SpecStats } from "../stats.ts";

const SECRET = "text of the conversation";
/** A time on the day of the tests, as minutes after noon. */
const at = (minute: number) => new Date(Date.UTC(2026, 11, 30, 12, minute)).toISOString();
type Tokens = [input: number, cacheWrite: number, cacheRead: number, output: number];
/** One line of Claude's log. A message has one per block, all with the same ID. */
const line = (id: string, minute: number, [input, cacheWrite, cacheRead, output]: Tokens, model = "claude-opus-5-6") => JSON.stringify({
  type: "assistant", timestamp: at(minute), effort: "ignored",
  message: { id, model, role: "assistant", content: [{ type: "text", text: `${SECRET}\u2028\u2029` }], usage: { input_tokens: input, cache_creation_input_tokens: cacheWrite, cache_read_input_tokens: cacheRead, output_tokens: output, service_tier: SECRET } },
}) + "\n";
const round = (n: number, thread: string, minute: number, more: Partial<RunRecord["rounds"][number]> = {}): RunRecord["rounds"][number] =>
  ({ round: n, threadId: thread, startedAt: at(minute), finishedAt: at(minute + 5), files: 1, pass: false, findings: "", look: [], summary: null, confirmed: null, bugs: 1, ...more });

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "ting-stats-"));
  t.after(() => rmSync(root, { recursive: true }));
  const logs = join(root, "projects"), codex = join(root, "codex"), checkout = join(root, "checkout");
  mkdirSync(logs);
  const git = (...args: string[]) => execFileSync("git", ["-C", checkout, "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();
  execFileSync("git", ["init", "-q", checkout]);
  /** A commit whose only file has this many new lines. */
  const commit = (name: string, lines: number) => {
    writeFileSync(join(checkout, name), "x\n".repeat(lines));
    git("add", "."); git("commit", "-q", "-m", name);
    return git("rev-parse", "HEAD");
  };
  const db = new DatabaseSync(":memory:");
  type Event = { seq: number; type: string; createdAt: number; data: object };
  const threads = new Map<string, { title: string; parentThreadId: string | null; archived: boolean; createdAt: number; status: string; events: Event[] }>();
  /** The provider of each thread that is not on Claude Code. */
  const providers = new Map<string, string>();
  const records = new Map<string, RunRecord>();
  const logged: string[] = [];
  let migrated = 0, busy: string | null = null;
  const unexpected = async () => { throw Error("unexpected call"); };
  const bb = {
    log: { warn(text: string) { logged.push(text); } },
    http: { route() {} },
    storage: { database: () => db, migrate(_: unknown, sql: string[]) { sql.slice(migrated).forEach(s => db.exec(s)); migrated = sql.length; } },
    rpc: { experimental_invalidate() {} },
    sdk: {
      projects: { get: async () => ({ sources: [{ isDefault: true, hostId: "host", path: checkout }] }) },
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({ status: threads.get(threadId)!.status, providerId: providers.get(threadId) ?? "claude-code" }),
        list: async (o: { archived: boolean; limit: number; offset: number }) => [...threads].filter(([, x]) => x.archived === o.archived).map(([id, x]) => ({ id, ...x })).slice(o.offset, o.offset + o.limit),
        events: { list: async (o: { threadId: string; afterSeq: string; limit: string; types: string[] }) =>
          threads.get(o.threadId)!.events.filter(e => e.seq > Number(o.afterSeq) && o.types.includes(e.type)).slice(0, Number(o.limit)) },
      },
    },
  };
  const start = () => backlogService(bb as unknown as BbPluginApi, {
    specialists: async () => ({ mode: "suggest", skills: [] }), planningCommands: async () => [], workerSkills: async () => ({ skill: "implement", specialists: [], interfaceSkill: "better-interface" }), modelSettings: async () => ({ builder: { providerId: "claude-code", model: "model", reasoningLevel: "medium" }, reviewer: { providerId: "claude-code", model: "model", reasoningLevel: "high" } }), evidence: { unpublished: async () => false, inspect: async () => { throw Error("unused"); }, publish: async () => {}, setAutoPublish: async () => {} }, capacity: () => true,
    stopManaged: unexpected, stopJob: unexpected, enqueue: unexpected, requireTracker: unexpected, fetchBase: unexpected, logs: { claude: logs, codex }, tokens: { known: () => [], read: async () => [] },
    finalReviewer: { fetch: unexpected, untouched: unexpected },
    isBusy: (_, x) => x.ticket === busy, inLine: () => false, async startWaiting() {}, readRecord: async (_, x) => records.get(x.ticket) ?? null,
  });
  let service = start();
  const context = { signal: AbortSignal.timeout(60_000) } as never;
  const run = async (command: "stats" | "escaped-bug", options: object) =>
    (await (service.commands[command].run as (input: object, ctx: never) => Promise<{ stdout?: string }>)({ options, args: [], positionals: {} }, context)).stdout!;
  return {
    db, logs, codex, providers, logged, commit, threads, records,
    get handlers() { return service.handlers; },
    /** A thread's own log, or that of one of its sub-agents. */
    log(thread: string, text: string, agent?: string) {
      const folder = agent ? join(logs, `-worktrees-${thread}`, `session-${thread}`, "subagents") : join(logs, `-worktrees-${thread}`);
      mkdirSync(folder, { recursive: true });
      appendFileSync(join(folder, `${agent ?? `session-${thread}`}.jsonl`), text);
    },
    /** The log of a Codex session. One of a sub-agent names the session that started it. */
    codexLog(thread: string, agent: string | null, model: string | null, usage: { input: number; cached: number; output: number }[], more: object[] = []) {
      const own = agent ?? `session-${thread}`, session = `session-${thread}`, folder = join(codex, "sessions", "2026", "12", "30");
      mkdirSync(folder, { recursive: true });
      const lines = [{ type: "session_meta", payload: { id: own, session_id: session } }, ...(model ? [{ type: "turn_context", payload: { model, turn_id: "turn 1" } }] : []),
        { type: "response_item", payload: { text: `${SECRET}\u2028\u2029` } }, ...more,
        ...usage.map((u, i) => ({ type: "token_usage_record", timestamp: at(12), payload: { session_id: session, response_id: `${own}-${i}`, usage: { input_tokens: u.input, cached_input_tokens: u.cached, output_tokens: u.output } } }))];
      writeFileSync(join(folder, `rollout-2026-12-30T12-1${agent ? 1 : 0}-00-${own}.jsonl`), lines.map(x => JSON.stringify(x) + "\n").join(""));
    },
    loseLogs(thread: string) { rmSync(join(logs, `-worktrees-${thread}`), { recursive: true }); },
    /** bb's own record of one turn. */
    turn(thread: string, from: number, to: number, effort = "high", title = "", parentThreadId: string | null = null) {
      const x = threads.get(thread) ?? { title, parentThreadId, archived: false, createdAt: Date.parse(at(from)), status: "idle", events: [] };
      threads.set(thread, x);
      const add = (type: string, minute: number, data: object) => x.events.push({ seq: x.events.length + 1, type, createdAt: Date.parse(at(minute)), data });
      add("client/turn/requested", from, { execution: { reasoningLevel: effort } });
      if (x.events.length === 1) add("thread/identity", from, { providerThreadId: `session-${thread}` });
      add("turn/started", from, {});
      add("turn/completed", to, {});
    },
    /** What the server does when a thread stops working. */
    async ended(thread: string) { service.stats.turnEnded(thread); await service.stats.drained(); },
    /** What the server does after each step of a run. */
    save(id: number, record: Partial<RunRecord>) {
      const full = { implementer: null, rounds: [], outcome: null, baseCommit: null, queuedAt: at(0), ...record } as unknown as RunRecord;
      records.set(`T-${id}`, full);
      service.stats.track(id, full);
    },
    async finished(id: number) { service.stats.finished(id); await service.stats.drained(); },
    sync: () => service.stats.sync(),
    row: (thread: string) => service.workerRow(thread),
    busy(id: number) { busy = `T-${id}`; },
    restart() { service.dispose(); service = start(); },
    async spec(...titles: string[]) {
      const { id } = await service.handlers.saveSpec({ title: "Checkout", body: "" });
      const ids: number[] = [];
      for (const title of titles) ids.push((await service.handlers.saveTicket({ spec: id, title, body: "", project: "proj_web", status: "ready" })).id);
      return ids;
    },
    async done(id: number) {
      const { revision, spec, title, body, project } = (await service.handlers.backlog())[0]!.tickets.find(x => x.id === id)!;
      await service.handlers.saveTicket({ id, revision, spec, title, body, project, status: "done" });
    },
    ticket: async (id: number) => (await service.handlers.backlog())[0]!.tickets.find(x => x.id === id)!,
    approve: async () => (await service.handlers.backlog())[0]!,
    escaped: (options: object) => run("escaped-bug", options),
    stats: async () => JSON.parse(await run("stats", { spec: 1, json: true })) as SpecStats,
    text: () => run("stats", { spec: 1 }),
  };
}
/** How Codex ends a turn that the usage limit refused. `used`: whether it had answered something in it before. */
const refusedTurn = (turn: number, used = false) => [{ type: "turn_context", payload: { model: "gpt-big", turn_id: `turn ${turn}` } },
  { type: "event_msg", payload: { type: "token_count", info: used ? { total_token_usage: {} } : null } },
  { type: "event_msg", payload: { type: "task_complete", turn_id: `turn ${turn}`, error: { message: SECRET, codex_error_info: "usage_limit_exceeded" } } }];
const implementer = (threadId: string, minute = 0) => ({ threadId, startedAt: at(minute) });

/** A ticket that was built in two turns, failed a review with two sub-agents, was fixed and passed. */
async function measured(t: TestContext) {
  const f = setup(t);
  const [id] = await f.spec("Total") as [number];
  const baseCommit = f.commit("base.txt", 3);
  f.save(id, { implementer: implementer("thr_i") });
  f.turn("thr_i", 0, 5);
  // The first entry of a message has numbers that are not final yet.
  f.log("thr_i", line("m1", 1, [10, 1000, 0, 1]) + line("m1", 1, [10, 1000, 0, 200]) + JSON.stringify({ type: "user", message: { content: SECRET } }) + "\n");
  await f.ended("thr_i");
  f.turn("thr_i", 6, 9);
  f.log("thr_i", line("m2", 7, [20, 400, 1000, 300]));
  await f.ended("thr_i");
  const built = f.commit("total.ts", 40);
  f.save(id, { implementer: implementer("thr_i"), baseCommit, rounds: [round(1, "thr_r1", 10, { finishedAt: null, pass: null, bugs: null })] });
  f.turn("thr_r1", 10, 15, "max");
  f.log("thr_r1", line("r1", 11, [5, 200, 100, 50]));
  f.log("thr_r1", line("a1", 12, [1, 0, 0, 500], "claude-haiku-5-5"), "agent-a");
  f.log("thr_r1", line("b1", 12, [2, 40, 10, 600], "claude-haiku-5-5"), "agent-b");
  await f.ended("thr_r1");
  const first = round(1, "thr_r1", 10, { commit: built });
  f.save(id, { implementer: implementer("thr_i"), baseCommit, rounds: [first] });
  f.turn("thr_i", 16, 20, "medium");
  f.log("thr_i", line("m3", 17, [30, 0, 3000, 100]));
  await f.ended("thr_i");
  const fixed = f.commit("fix.ts", 10);
  f.turn("thr_r2", 21, 25, "max");
  f.log("thr_r2", line("r2", 22, [3, 80, 0, 20]));
  f.save(id, { implementer: implementer("thr_i"), baseCommit, outcome: { kind: "pass", pr: 1 },
    rounds: [{ ...first, answers: [{ bug: 1, wrong: false, reason: "Rounds once.", agreed: null }] }, round(2, "thr_r2", 21, { pass: true, bugs: 0, commit: fixed })] });
  await f.ended("thr_r2");
  await f.done(id);
  await f.finished(id);
  return { ...f, id, f };
}
const parts = [
  { part: "build", model: "claude-opus-5-6", effort: "high", input: 30, cacheWrite: 1400, cacheRead: 1000, output: 500, weighted: 4380 },
  { part: "fixes", model: "claude-opus-5-6", effort: "medium", input: 30, cacheWrite: 0, cacheRead: 3000, output: 100, weighted: 830 },
  { part: "review 1", model: "claude-opus-5-6", effort: "max", input: 5, cacheWrite: 200, cacheRead: 100, output: 50, weighted: 515 },
  { part: "review 1", model: "claude-haiku-5-5", effort: "max", input: 3, cacheWrite: 40, cacheRead: 10, output: 1100, weighted: 5554 },
  { part: "review 2", model: "claude-opus-5-6", effort: "max", input: 3, cacheWrite: 80, cacheRead: 0, output: 20, weighted: 203 },
];
const tokens = { input: 71, cacheWrite: 1720, cacheRead: 4110, output: 1770, weighted: 11482 };

test("a ticket's tokens match the logs of all its turns, reviews and sub-agents", async t => {
  const { stats } = await measured(t);
  const { tickets: [ticket], total } = await stats();
  assert.deepEqual(ticket!.parts, parts);
  assert.deepEqual(ticket!.tokens, tokens);
  assert.equal(ticket!.changedLines, 50);
  assert.equal(ticket!.tokensPer100Lines, 22964);
  assert.deepEqual([total.tokens, total.tokensPer100Lines, total.tokensLeaveOut], [tokens, 22964, []]);
});

test("reading the same logs again, also after a restart, counts nothing twice", async t => {
  const m = await measured(t);
  await m.ended("thr_i");
  await m.sync();
  m.f.restart();
  await m.sync();
  await m.finished(m.id);
  const { tickets: [ticket] } = await m.stats();
  assert.deepEqual([ticket!.parts, ticket!.tokens, ticket!.changedLines], [parts, tokens, 50]);
});

test("a message that reached the log late is counted at the next round", async t => {
  const m = await measured(t);
  m.log("thr_r2", line("r3", 24, [0, 0, 0, 10]));
  await m.sync();
  assert.equal((await m.stats()).tickets[0]!.tokens!.output, 1780);
});

test("saved numbers outlive the logs, but a turn that can't be read makes the ticket unknown", async t => {
  const m = await measured(t);
  m.loseLogs("thr_i");
  m.f.restart();
  await m.sync();
  assert.deepEqual((await m.stats()).tickets[0]!.tokens, tokens);
  m.turn("thr_i", 30, 35);
  await m.ended("thr_i");
  const { tickets: [ticket] } = await m.stats();
  assert.deepEqual([ticket!.tokens, ticket!.tokensPer100Lines, ticket!.parts], [null, null, []]);
});

test("older tickets are filled in from their threads, and the total says which ones it leaves out", async t => {
  const f = setup(t);
  const [known, lost, gone, untouched] = await f.spec("Known", "Lost", "Gone", "Not started") as [number, number, number, number];
  for (const [id, thread] of [[known, "thr_k"], [lost, "thr_l"]] as const) {
    f.turn(thread, 0, 5, "high", `Ting S-1/T-${id}: Work`);
    f.turn(`${thread}r`, 6, 9, "high", `Ting S-1/T-${id} review 1`, thread);
    f.log(thread, line(`${thread}1`, 1, [100, 0, 0, 0]));
  }
  f.log("thr_kr", line("kr1", 7, [7, 0, 0, 0]));
  f.threads.get("thr_k")!.archived = true;
  for (const id of [known, lost, gone]) await f.done(id);
  await f.sync();
  const { tickets, total } = await f.stats();
  assert.deepEqual(tickets.map(x => [x.ticket, x.tokens?.weighted ?? x.tokensUnknown]), [
    [`T-${known}`, 107], [`T-${lost}`, "logs can't be read"], [`T-${gone}`, "no threads known"], [`T-${untouched}`, "not started"]]);
  // Nobody kept count of these findings, and nobody knows the lines.
  assert.deepEqual([tickets[0]!.falseAlarms, tickets[0]!.changedLines], [null, null]);
  assert.equal(total.tokens!.weighted, 107);
  assert.deepEqual(total.tokensLeaveOut, [`T-${lost}`, `T-${gone}`]);
  assert.match(await f.text(), new RegExp(`107 weighted.*leaves out 2 tickets \\(T-${lost}, T-${gone}\\)`));
});

/** A ticket that Claude Code built and `provider` reviewed. */
async function reviewedBy(t: TestContext, provider: string) {
  const f = setup(t);
  const [id] = await f.spec("Mixed") as [number];
  f.providers.set("thr_r", provider);
  f.save(id, { implementer: implementer("thr_i"), rounds: [round(1, "thr_r", 10, { pass: true, bugs: 0 })] });
  f.turn("thr_i", 0, 5);
  f.log("thr_i", line("m1", 1, [10, 0, 0, 0]));
  f.turn("thr_r", 10, 15);
  return { ...f, id };
}

test("a Codex review counts with its sub-agents", async t => {
  const f = await reviewedBy(t, "codex");
  f.codexLog("thr_r", null, "gpt-big", [{ input: 100, cached: 60, output: 5 }, { input: 200, cached: 200, output: 1 }]);
  f.codexLog("thr_r", "agent", "gpt-small", [{ input: 30, cached: 0, output: 2 }]);
  f.codexLog("thr_r", "idle", null, []); // it never got a turn, so it used nothing
  f.codexLog("thr_r", "refused", "gpt-big", [], [...refusedTurn(1), ...refusedTurn(2)]);
  await f.done(f.id);
  await f.sync();
  const { tickets: [ticket], total } = await f.stats();
  assert.deepEqual(ticket!.parts.map(p => [p.part, p.model, p.input, p.cacheRead, p.output]), [["build", "claude-opus-5-6", 10, 0, 0], ["review 1", "gpt-big", 40, 260, 6], ["review 1", "gpt-small", 30, 0, 2]]);
  assert.deepEqual(total.tokens, { input: 80, cacheWrite: 0, cacheRead: 260, output: 8, weighted: 146 });
  assert.ok(!JSON.stringify(f.db.prepare("SELECT * FROM thread_usage").all()).includes(SECRET));
});

test("a Codex log without token counts is unknown, not 0, and so is the total with it", async t => {
  for (const [model, agent, more] of [["gpt-big", null, []], [null, null, []], ["gpt-big", "agent", []],
    ["gpt-big", "agent", refusedTurn(2)], ["gpt-big", "agent", refusedTurn(1, true)]] as const) {
    const f = await reviewedBy(t, "codex");
    if (agent) f.codexLog("thr_r", null, "gpt-big", [{ input: 5, cached: 0, output: 1 }]);
    f.codexLog("thr_r", agent, model, [], [...more]);
    const other = (await f.handlers.saveTicket({ spec: 1, title: "On Claude Code", body: "", project: "proj_web", status: "ready" })).id;
    f.save(other, { implementer: implementer("thr_o") });
    f.turn("thr_o", 20, 25);
    f.log("thr_o", line("o1", 21, [7, 0, 0, 0]));
    for (const id of [f.id, other]) await f.done(id);
    await f.sync();
    const { tickets, total } = await f.stats();
    assert.deepEqual(tickets.map(x => x.tokens?.weighted ?? null), [null, 7]);
    assert.deepEqual([total.tokens, total.tokensUnknown], [null, [`T-${f.id}`]]);
  }
});

test("a Codex thread that the usage limit refused from the start used nothing", async t => {
  const f = await reviewedBy(t, "codex");
  f.codexLog("thr_r", null, "gpt-big", [], refusedTurn(1));
  await f.done(f.id);
  await f.sync();
  assert.equal((await f.stats()).total.tokens?.weighted, 10);
});

test("a provider that keeps no numbers for a whole thread makes its part and every total unknown", async t => {
  const f = await reviewedBy(t, "acp-opencode");
  await f.done(f.id);
  await f.sync();
  const { tickets: [ticket], total } = await f.stats();
  assert.deepEqual(ticket!.parts.map(p => [p.part, p.input]), [["build", 10]]);
  assert.deepEqual(ticket!.unknownParts, [{ part: "review 1", provider: "acp-opencode" }]);
  assert.deepEqual([ticket!.tokens, total.tokens, total.tokensPer100Lines, total.tokensUnknown], [null, null, null, [ticket!.ticket]]);
});

test("a running ticket and one with a deleted review have no total yet", async t => {
  const m = await measured(t);
  m.busy(m.id);
  assert.deepEqual((await m.stats()).total.tokensLeaveOut, [`T-${m.id}`]);
  const f = setup(t);
  const [id] = await f.spec("Total") as [number];
  f.turn("thr_i", 0, 5, "high", `Ting S-1/T-${id}: Total`);
  f.turn("thr_r2", 6, 9, "high", `Ting S-1/T-${id} review 2`, "thr_i");
  for (const thread of ["thr_i", "thr_r2"]) f.log(thread, line(thread, 1, [1, 1, 1, 1]));
  await f.sync();
  assert.equal((await f.stats()).tickets[0]!.tokens, null);
});

test("no text from a log reaches the database, the output or Ting's log", async t => {
  const m = await measured(t);
  // Cut off, of an unknown format, and with text where a name belongs.
  for (const bad of [`{"type":"assistant","message":{"text":"${SECRET}`, JSON.stringify({ type: "assistant", message: { content: SECRET } }), line("m9", 31, [1, 1, 1, 1], SECRET).trim()]) {
    const thread = `thr_bad${m.logged.length}`;
    m.turn(thread, 30, 31);
    m.log(thread, `${bad}\n`);
    m.save(m.id, { implementer: implementer(thread, 30) });
    await m.ended(thread);
  }
  assert.equal(m.logged.length, 3);
  const tables = m.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[];
  const stored = JSON.stringify(tables.map(({ name }) => m.db.prepare(`SELECT * FROM ${name}`).all()));
  assert.match(stored, /claude-haiku-5-5/);
  for (const seen of [stored, await m.text(), JSON.stringify(await m.stats()), m.logged.join("\n")]) assert.doesNotMatch(seen, /conversation/);
});

test("stats changes nothing", async t => {
  const m = await measured(t);
  const changes = () => (m.db.prepare("SELECT total_changes() AS n").get() as { n: number }).n;
  const before = changes();
  await m.stats();
  await m.text();
  assert.equal(changes(), before);
});

test("an escaped bug needs proof and a finished ticket, and leaves the ticket as it was", async t => {
  const f = setup(t);
  const [done, open] = await f.spec("Done", "Open") as [number, number];
  await f.done(done);
  const bug = { ticket: done, source: "ci", severity: "serious", proof: "npm test: the total is 0" };
  const before = await f.ticket(done);
  await assert.rejects(f.escaped({ ...bug, proof: "  " }), /proof/);
  await assert.rejects(f.escaped({ ...bug, source: "rumour" }), /source/);
  await assert.rejects(f.escaped({ ...bug, severity: "huge" }), /serious or normal/);
  await assert.rejects(f.escaped({ ...bug, ticket: open }), /never Done/);
  await f.escaped(bug);
  assert.deepEqual(await f.ticket(done), before);
  const { tickets, total } = await f.stats();
  assert.deepEqual(tickets.map(x => x.escapedBugs), [[{ source: "ci", severity: "serious", proof: "npm test: the total is 0" }], []]);
  assert.equal(total.escapedBugs, 1);
});

test("a finding is a false alarm only when the next review agrees that it is wrong", async t => {
  const f = setup(t);
  const [id] = await f.spec("Total") as [number];
  const answer = (bug: number, wrong: boolean, agreed: boolean | null) => ({ bug, wrong, reason: "Checked.", agreed });
  f.save(id, { implementer: implementer("thr_i"), rounds: [
    round(1, "thr_r1", 1, { bugs: 5, answers: [answer(1, true, true), answer(2, true, false), answer(3, true, null), answer(4, false, null)] }),
    round(2, "thr_r2", 9, { finishedAt: null, pass: null, bugs: null }),
  ] });
  // Bug 3 waits for a review that says so, and bug 5 never got an answer.
  assert.deepEqual((await f.stats()).tickets[0]!.falseAlarms, { wrong: 1, findings: 5, open: 2 });
  const { bugs: _, ...old } = round(1, "thr_old", 1);
  f.save(id, { implementer: implementer("thr_i2"), rounds: [old] });
  assert.equal((await f.stats()).tickets[0]!.falseAlarms, null);
});

test("bugs in reviews are counted by kind, without the ones that were no bugs", async t => {
  const f = setup(t);
  const [id] = await f.spec("Total") as [number];
  const findings = "## Bugs\n1. [missed-case] a.ts:1 empty list\n2. **[access-data]** b.ts:2 other company\n3. [missed-case] c.ts:3 no bug\n4. d.ts:4 no kind\n\n## Notes\nNone.";
  f.save(id, { implementer: implementer("thr_i"), rounds: [round(1, "thr_r1", 1, { pass: false, findings, bugs: 4, answers: [{ bug: 3, wrong: true, reason: "Checked.", agreed: true }] })] });
  assert.deepEqual((await f.stats()).total.bugKinds, { "missed-case": 1, "access-data": 1, unknown: 1 });
});

test("threads from before Ting kept track of them are found by their titles, final reviewers too", async t => {
  const f = setup(t);
  const [id] = await f.spec("Total") as [number];
  f.turn("thr_old", 0, 5, "high", `Ting S-1/T-${id}: Total`);
  f.turn("thr_final", 6, 9, "high", "Ting S-1 final review 2");
  f.turn("thr_gone", 6, 9, "high", "Ting S-9 final review 1");
  await f.sync();
  assert.deepEqual(await f.row("thr_old"), { spec: 1, ticket: id, line: "Earlier build", review: false });
  assert.deepEqual(await f.row("thr_final"), { spec: 1, ticket: null, line: "Final review", review: false });
  assert.equal(await f.row("thr_gone"), null);
});
