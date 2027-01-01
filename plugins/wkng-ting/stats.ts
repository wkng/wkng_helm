// What each ticket cost and how good its reviews were: saved while Ting works, printed by `bb wkng-ting stats`.
import { z } from "zod";
import { experimental_BbHttpError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { runId, type createBacklog, type Database, type EscapedBug, type StoredTicket } from "./backlog.ts";
import { ownCommits } from "./git.ts";
import { bugKind, bugKinds, bugList, bugSection, type BugKind, type RunRecord } from "./run-record.ts";
import { draftTag } from "./rpc.ts";
import { serial } from "./serial.ts";
import { PROVIDER } from "./skill-thread.ts";
import type { FoundBug } from "./suggestion.ts";
import { isMeasured, readUsage, UnreadableLog, type SessionLogs, type Usage } from "./usage-log.ts";

/** What each kind of token counts for in the weighted total, in twentieths so that sums stay whole. */
const TWENTIETHS = { input: 20, cacheWrite: 25, cacheRead: 2, output: 100 };
const twentieths = (u: Usage) => u.input * TWENTIETHS.input + u.cacheWrite * TWENTIETHS.cacheWrite + u.cacheRead * TWENTIETHS.cacheRead + u.output * TWENTIETHS.output;
const weighted = (u: Usage) => Math.round(twentieths(u) / 20);
const none: Usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
const plus = (a: Usage, b: Usage): Usage => ({ input: a.input + b.input, cacheWrite: a.cacheWrite + b.cacheWrite, cacheRead: a.cacheRead + b.cacheRead, output: a.output + b.output });
const per100 = (u: Usage, lines: number) => Math.round(twentieths(u) * 5 / lines);

/** One part of a ticket's work with one model and effort. */
export type Part = Usage & { part: string; model: string; effort: string | null; weighted: number };
type Total = Usage & { weighted: number };
export type TicketStats = {
  ticket: string; title: string; status: string;
  /** Null when any part of it is unknown. `tokensUnknown` says why. */
  tokens: Total | null; tokensUnknown: string | null; parts: Part[];
  /** The parts whose provider keeps no numbers for a whole thread. */
  unknownParts: { part: string; provider: string }[];
  changedLines: number | null; tokensPer100Lines: number | null;
  escapedBugs: Omit<EscapedBug, "ticket">[];
  /** `open`: findings that nobody has settled yet. Null when nobody kept count. */
  falseAlarms: { wrong: number; findings: number; open: number } | null;
  /** How often the user sent it back. Null when it was finished before Ting counted that. */
  corrections: number | null;
};
export type SpecStats = {
  spec: string; title: string; tickets: TicketStats[];
  /** Each number leaves out the tickets listed with it, because theirs is unknown. */
  total: {
    /** `tokensUnknown`: the tickets with a part of another provider than Claude Code that is unknown, which makes the totals unknown too. */
    tokensUnknown: string[]; tokens: Total | null; tokensLeaveOut: string[]; tokensPer100Lines: number | null; tokensPer100LinesLeaveOut: string[];
    /** How many bugs reviews listed of each kind. One that a later review repeats counts again. */
    bugKinds: Partial<Record<BugKind | "unknown", number>>;
    escapedBugs: number; falseAlarms: { wrong: number; findings: number; open: number } | null; falseAlarmsLeaveOut: string[]; corrections: number | null; correctionsLeaveOut: string[];
  };
  /** Bugs from the final review that name no ticket. */
  ticketUnknown: Omit<EscapedBug, "ticket">[];
};

const threadRow = z.object({
  thread: z.string(), ticket: z.number(), implementer: z.string().nullable(), round: z.number().nullable(), startedAt: z.string(), endedAt: z.string().nullable(),
  found: z.number(), turn: z.number().nullable(), read: z.number().nullable(), review: z.enum(["old", "open", "done"]).nullable(), bugs: z.number().nullable(),
  provider: z.string().nullable(),
});
type Thread = z.infer<typeof threadRow>;
const usageRow = z.object({ thread: z.string(), at: z.string(), model: z.string(), effort: z.string().nullable(), input: z.number(), cacheWrite: z.number(), cacheRead: z.number(), output: z.number() });

const TURN_EVENTS = ["thread/identity", "client/turn/requested", "turn/started", "turn/completed"] as const;
const session = z.object({ providerThreadId: z.string() });
const request = z.object({ execution: z.object({ reasoningLevel: z.string().nullish() }) });
/** How many bugs from earlier work one comparison gets, so that its prompt stays short. */
const EARLIER_BUGS = 40;
const iso = (at: number) => new Date(at).toISOString();

export function createStats(bb: BbPluginApi, db: Database, store: ReturnType<typeof createBacklog>, ops: {
  logs: SessionLogs;
  busy(t: StoredTicket): boolean;
  readRecord(t: StoredTicket): Promise<RunRecord | null>;
}) {
  const warn = (what: string, error: unknown) => bb.log.warn(`${what} not measured: ${error instanceof Error ? error.message.split("\n")[0] : "unknown error"}`);
  /** One at a time: logs are large, and two reads of a thread must not cross. */
  const queue = serial(error => warn("A ticket", error));
  /** Threads read right after a turn. Claude can still have been writing, so the next round reads them again. */
  const again = new Set<string>();
  let looked = false;

  function atomic(change: () => void) {
    db.exec("SAVEPOINT stats");
    try {
      change();
      db.exec("RELEASE stats");
    } catch (error) {
      db.exec("ROLLBACK TO stats");
      db.exec("RELEASE stats");
      throw error;
    }
  }
  const threadsOf = (ticket: number) => z.array(threadRow).parse(db.prepare("SELECT * FROM ticket_threads WHERE ticket=? ORDER BY startedAt, thread").all(ticket));
  const allThreads = () => z.array(threadRow).parse(db.prepare("SELECT * FROM ticket_threads ORDER BY startedAt").all());

  function addThread(t: Pick<Thread, "thread" | "ticket" | "implementer" | "round" | "startedAt" | "found" | "review" | "bugs">, findings: string | null = null) {
    // What Ting followed itself is better than what it finds later.
    db.prepare(`INSERT INTO ticket_threads(thread,ticket,implementer,round,startedAt,found,review,bugs,findings) VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(thread) DO UPDATE SET found=0, review=excluded.review, bugs=excluded.bugs, findings=excluded.findings WHERE excluded.found=0`)
      .run(t.thread, t.ticket, t.implementer, t.round, t.startedAt, t.found, t.review, t.bugs, findings);
  }

  /** Save what a run says about its threads and findings. It can be saved again after every step. */
  function track(ticket: number, run: RunRecord) {
    const { implementer } = run;
    if (!implementer) return;
    const known = new Set(threadsOf(ticket).map(t => t.thread));
    atomic(() => {
      addThread({ thread: implementer.threadId, ticket, implementer: null, round: null, startedAt: implementer.startedAt, found: 0, review: null, bugs: null });
      for (const r of run.rounds) {
        addThread({ thread: r.threadId, ticket, implementer: implementer.threadId, round: r.round, startedAt: r.startedAt, found: 0,
          review: r.bugs === undefined ? "old" : r.finishedAt ? "done" : "open", bugs: r.bugs ?? null }, bugSection(r.findings) ?? null);
        for (const a of r.answers ?? [])
          db.prepare("INSERT INTO review_answers(thread,bug,wrong,reason,agreed) VALUES(?,?,?,?,?) ON CONFLICT DO UPDATE SET wrong=excluded.wrong, reason=excluded.reason, agreed=excluded.agreed")
            .run(r.threadId, a.bug, Number(a.wrong), a.reason, a.agreed === null ? null : Number(a.agreed));
      }
    });
    // Someone can have opened a thread before Ting knew what it is for.
    for (const threadId of [implementer.threadId, ...run.rounds.map(r => r.threadId)])
      if (!known.has(threadId)) bb.rpc.experimental_invalidate(draftTag({ threadId }));
  }

  function bugsInReviews(rows: unknown): FoundBug[] {
    const wrong = db.prepare("SELECT 1 FROM review_answers WHERE thread=? AND bug=? AND wrong=1 AND agreed=1");
    return z.array(z.object({ thread: z.string(), ticket: z.number(), findings: z.string() })).parse(rows)
      .flatMap(r => bugList(r.findings).filter(b => !wrong.get(r.thread, b.number)).map(b => ({ ticket: r.ticket, text: b.text })));
  }

  const ticketReviewBugs = (spec: number) =>
    bugsInReviews(db.prepare("SELECT thread, ticket, findings FROM ticket_threads WHERE findings IS NOT NULL AND ticket IN (SELECT id FROM tickets WHERE spec=?) ORDER BY startedAt, thread").all(spec));

  /** What reviews found in the project's other specs before the last review of this one, the newest first. Never from another project. */
  function earlierBugs(spec: number, project: string): FoundBug[] {
    return bugsInReviews(db.prepare(`SELECT thread, ticket, findings FROM ticket_threads WHERE findings IS NOT NULL
      AND ticket IN (SELECT id FROM tickets WHERE spec<>?1 AND project=?2)
      AND startedAt < (SELECT MAX(startedAt) FROM ticket_threads WHERE findings IS NOT NULL AND ticket IN (SELECT id FROM tickets WHERE spec=?1))
      ORDER BY startedAt DESC, thread LIMIT ${EARLIER_BUGS}`).all(spec, project)).slice(0, EARLIER_BUGS);
  }

  /** What reviews found in a spec, oldest first. A bug that a later review found wrong too was none. */
  function bugsOf(spec: number): FoundBug[] {
    return [...ticketReviewBugs(spec),
      ...store.escapedBugs(spec).filter(b => b.source === "final-review").map(b => ({ ticket: b.ticket, text: b.proof }))];
  }

  /** Count the lines of work that passed, once. */
  async function countLines(t: StoredTicket, run: RunRecord) {
    const last = run.rounds.at(-1);
    if (!t.project || !run.implementer || !run.baseCommit || !last?.pass || !last.commit || !["pass", "approved"].includes(run.outcome?.kind ?? "")) return;
    const { baseCommit: base, implementer: { threadId } } = run, tip = last.commit;
    if (db.prepare("SELECT 1 FROM ticket_work WHERE ticket=? AND base=? AND tip=?").get(t.id, base, tip)) return;
    const source = (await bb.sdk.projects.get({ projectId: t.project })).sources.find(s => s.isDefault);
    if (!source) return;
    const commits = await ownCommits(source.path, base, tip);
    atomic(() => {
      db.prepare("INSERT INTO ticket_work(ticket,implementer,base,tip) VALUES(?,?,?,?)").run(t.id, threadId, base, tip);
      for (const c of commits) db.prepare("INSERT INTO ticket_commits(ticket,[commit],lines) VALUES(?,?,?) ON CONFLICT DO NOTHING").run(t.id, c.commit, c.lines);
    });
  }

  /** The sessions of a thread, the effort of its turns and where its last turn ended, from bb's own events. */
  async function turnsOf(threadId: string) {
    const sessions = new Set<string>(), efforts: { at: string; effort: string | null }[] = [];
    let turn = 0, endedAt: string | null = null;
    for (let after = 0; ;) {
      const page = await bb.sdk.threads.events.list({ threadId, afterSeq: String(after), limit: "100", order: "asc", types: TURN_EVENTS });
      if (!page.length) return { sessions: [...sessions], efforts, turn, endedAt };
      for (const e of page) {
        after = e.seq;
        if (e.type === "thread/identity") sessions.add(session.parse(e.data).providerThreadId);
        else if (e.type === "client/turn/requested") efforts.push({ at: iso(e.createdAt), effort: request.safeParse(e.data).data?.execution.reasoningLevel ?? null });
        else [turn, endedAt] = [e.seq, iso(e.createdAt)];
      }
    }
  }

  /** Bring a thread's usage up to its last finished turn. What was saved stays when the logs are gone. */
  async function readThread(thread: string) {
    const row = db.prepare("SELECT * FROM ticket_threads WHERE thread=?").get(thread);
    if (row == null) return;
    const known = threadRow.parse(row);
    let state: string, provider: string;
    try {
      ({ status: state, providerId: provider } = await bb.sdk.threads.get({ threadId: thread }));
    } catch (error) {
      if (error instanceof experimental_BbHttpError && error.status === 404) return; // deleted
      throw error;
    }
    if (state !== "idle" && state !== "error") return; // its next end is announced
    const { sessions, efforts, turn, endedAt } = await turnsOf(thread);
    const reread = again.delete(thread);
    if (known.read === turn && !reread) return;
    if (!isMeasured(provider)) {
      db.prepare("UPDATE ticket_threads SET provider=?, turn=?, endedAt=? WHERE thread=?").run(provider, turn, endedAt, thread);
      return;
    }
    try {
      // A thread that never had a turn used nothing.
      const messages = turn ? await readUsage(ops.logs, provider, sessions.length ? sessions : ["unknown"]) : [];
      atomic(() => {
        for (const m of messages) {
          const effort = efforts.filter(e => e.at <= m.at).at(-1) ?? efforts[0];
          db.prepare(`INSERT INTO thread_usage(message,thread,at,model,effort,input,cacheWrite,cacheRead,output) VALUES(?,?,?,?,?,?,?,?,?)
            ON CONFLICT(message) DO UPDATE SET at=excluded.at, model=excluded.model, input=excluded.input, cacheWrite=excluded.cacheWrite, cacheRead=excluded.cacheRead, output=excluded.output
            WHERE thread=excluded.thread`).run(m.id, thread, m.at, m.model, effort?.effort ?? null, m.input, m.cacheWrite, m.cacheRead, m.output);
        }
        db.prepare("UPDATE ticket_threads SET provider=?, turn=?, read=?, endedAt=? WHERE thread=?").run(provider, turn, turn, endedAt, thread);
      });
    } catch (error) {
      if (!(error instanceof UnreadableLog)) throw error;
      db.prepare("UPDATE ticket_threads SET provider=?, turn=?, endedAt=? WHERE thread=?").run(provider, turn, endedAt, thread);
      warn(`Thread ${thread}`, error);
    }
  }

  /** The threads that worked on tickets before Ting kept track of them, by the titles Ting gives them. */
  async function findThreads() {
    const tickets = new Map(store.list().flatMap(s => s.tickets).map(t => [`${runId(t).spec}/${runId(t).ticket}`, t.id]));
    const specs = new Set(store.list().map(s => s.id));
    const LIMIT = 200;
    for (const archived of [false, true]) for (let offset = 0; ; offset += LIMIT) {
      const page = await bb.sdk.threads.list({ originPluginId: "wkng-ting", includeHidden: true, archived, limit: LIMIT, offset });
      for (const t of page) {
        const reviewed = Number(/^Ting S-(\d+) final review \d+$/.exec(t.title ?? "")?.[1]);
        if (specs.has(reviewed)) store.saveFinalReviewer(String(t.id), reviewed);
        const [, label, round] = /^Ting (S-\d+\/T-\d+)(?: review (\d+)$|:)/.exec(t.title ?? "") ?? [];
        const ticket = label && tickets.get(label);
        if (!ticket || (round && !t.parentThreadId)) continue;
        addThread({ thread: String(t.id), ticket, implementer: round ? String(t.parentThreadId) : null, round: round ? Number(round) : null, startedAt: iso(t.createdAt), found: 1, review: round ? "old" : null, bugs: null });
      }
      if (page.length < LIMIT) break;
    }
  }

  async function syncAll() {
    if (!looked) {
      await findThreads();
      for (const t of store.list().flatMap(s => s.tickets)) {
        const run = await ops.readRecord(t);
        if (!run) continue;
        track(t.id, run);
        if (!ops.busy(t)) await countLines(t, run).catch(error => warn(`The lines of T-${t.id}`, error));
      }
    }
    // Later on, only what changed or was never read. Logs that could not be read are tried again after a restart.
    for (const { thread } of allThreads().filter(t => !looked || again.has(t.thread) || t.turn === null))
      await readThread(thread).catch(error => {
        again.add(thread);
        warn(`Thread ${thread}`, error);
      });
    looked = true;
  }

  function why(t: StoredTicket, threads: Thread[]) {
    if (ops.busy(t)) return "running";
    if (!threads.length) return "no threads known";
    // A thread that was deleted leaves a gap in the rounds, or a review without its implementer.
    const gaps = threads.some(r => r.implementer && !threads.some(i => i.thread === r.implementer)) ||
      threads.filter(i => !i.implementer).some(i => {
        const rounds = new Set(threads.filter(r => r.implementer === i.thread).map(r => r.round));
        return Math.max(0, ...[...rounds].map(Number)) !== rounds.size;
      });
    if (gaps) return "a thread is missing";
    if (threads.some(r => r.turn === null)) return "not read yet";
    if (threads.some(r => r.read !== r.turn && !unmeasured(r))) return "logs can't be read";
    const without = [...new Set(threads.filter(unmeasured).map(r => r.provider))];
    return without.length ? `${without.join(" and ")} keeps no numbers for a whole thread` : null;
  }
  /** Nothing can tell what this thread used. One that never had a turn used nothing. */
  const unmeasured = (t: Thread) => !!t.provider && !isMeasured(t.provider) && t.turn !== 0;
  const reviewNames = (threads: Thread[]) => [...new Set(threads.filter(t => t.implementer).map(r => `${r.implementer} ${r.round}`))];
  const unknownPartsOf = (threads: Thread[]) => threads.filter(unmeasured).map(t => ({ provider: t.provider!,
    part: t.implementer ? `review ${reviewNames(threads).indexOf(`${t.implementer} ${t.round}`) + 1}` : threads.some(r => r.implementer === t.thread) ? "build and fixes" : "build" }));

  function partsOf(ticket: number, threads: Thread[]) {
    const reviews = threads.filter(t => t.implementer);
    const names = reviewNames(threads);
    // The implementer waits during a review, so what it does after the first one is a fix.
    const built = reviews[0] && (reviews[0].endedAt ?? reviews[0].startedAt);
    const parts = new Map<string, Part & { order: number }>();
    const rows = z.array(usageRow).parse(db.prepare("SELECT u.* FROM thread_usage u JOIN ticket_threads t ON t.thread=u.thread WHERE t.ticket=? ORDER BY u.at").all(ticket));
    for (const { thread, at, model, effort, ...usage } of rows) {
      const t = threads.find(t => t.thread === thread)!;
      const order = t.implementer ? names.indexOf(`${t.implementer} ${t.round}`) + 2 : !built || at < built ? 0 : 1;
      const part = order === 0 ? "build" : order === 1 ? "fixes" : `review ${order - 1}`;
      const key = JSON.stringify([part, model, effort]);
      const sum = plus(parts.get(key) ?? none, usage);
      parts.set(key, { part, model, effort, ...sum, weighted: weighted(sum), order });
    }
    return [...parts.values()].sort((a, b) => a.order - b.order).map(({ order: _, ...part }) => part);
  }

  function linesOf(ticket: number, threads: Thread[]) {
    const work = z.array(z.object({ implementer: z.string() })).parse(db.prepare("SELECT implementer FROM ticket_work WHERE ticket=?").all(ticket));
    // An earlier implementer may have finished work that nobody counted.
    if (!work.length || threads.some(t => !t.implementer && t.found && !work.some(w => w.implementer === t.thread))) return null;
    return z.object({ lines: z.number() }).parse(db.prepare("SELECT COALESCE(SUM(lines),0) AS lines FROM ticket_commits WHERE ticket=?").get(ticket)).lines;
  }

  function falseAlarmsOf(threads: Thread[]): TicketStats["falseAlarms"] {
    const reviews = threads.filter(t => t.implementer && t.review !== "open"); // one without a verdict has no findings
    if (!reviews.length || reviews.some(r => r.review === "old" || r.bugs === null)) return null;
    const answers = reviews.flatMap(r => z.array(z.object({ wrong: z.number(), agreed: z.number().nullable() })).parse(db.prepare("SELECT wrong,agreed FROM review_answers WHERE thread=?").all(r.thread)));
    const findings = reviews.reduce((sum, r) => sum + r.bugs!, 0);
    const settled = answers.filter(a => !a.wrong || a.agreed !== null).length;
    return { wrong: answers.filter(a => a.wrong && a.agreed).length, findings, open: findings - settled };
  }

  /** Reads what is saved and nothing else. */
  function of(id: number): SpecStats {
    const plan = store.list().find(s => s.id === id);
    if (!plan) throw new Error(`S-${id} does not exist.`);
    const bugs = store.escapedBugs(id);
    const rows = plan.tickets.map(t => {
      const threads = threadsOf(t.id);
      const started = threads.length > 0 || ops.busy(t) || t.oldRun != null || !["todo", "ready"].includes(t.status);
      const tokensUnknown = started ? why(t, threads) : "not started";
      const unknownParts = unknownPartsOf(threads);
      // The other parts are complete, unless something else is wrong too.
      const onlyThose = unknownParts.length > 0 && !ops.busy(t) && threads.every(r => unmeasured(r) || (r.turn !== null && r.read === r.turn));
      const parts = tokensUnknown && !onlyThose ? [] : partsOf(t.id, threads);
      const usage = parts.reduce<Usage>(plus, none);
      const changedLines = ops.busy(t) ? null : linesOf(t.id, threads);
      const row: TicketStats = {
        ticket: `T-${t.id}`, title: t.title, status: ops.busy(t) ? "running" : t.status,
        tokens: tokensUnknown ? null : { ...usage, weighted: weighted(usage) }, tokensUnknown, parts, unknownParts, changedLines,
        tokensPer100Lines: tokensUnknown || !changedLines ? null : per100(usage, changedLines),
        escapedBugs: bugs.filter(b => b.ticket === t.id).map(({ ticket: _, ...bug }) => bug),
        falseAlarms: falseAlarmsOf(threads),
        corrections: store.correctionsOf(t.id),
      };
      // For Claude Code the total goes on without such a ticket, and names it.
      const uncounted = threads.some(r => unmeasured(r) || (r.provider && r.provider !== PROVIDER && isMeasured(r.provider) && r.read !== r.turn));
      return { row, started, uncounted };
    });
    const work = rows.filter(r => r.started).map(r => r.row);
    const except = (kept: TicketStats[]) => work.filter(t => !kept.includes(t)).map(t => t.ticket);
    const known = work.filter(t => t.tokens), sized = work.filter(t => t.tokensPer100Lines !== null), judged = work.filter(t => t.falseAlarms), counted = work.filter(t => t.corrections !== null);
    const never = rows.filter(r => r.started && r.uncounted).map(r => r.row.ticket);
    const sum = (tickets: TicketStats[]) => tickets.reduce<Usage>((total, t) => plus(total, t.tokens!), none);
    return {
      spec: `S-${id}`, title: plan.title, tickets: rows.map(r => r.row),
      total: {
        tokensUnknown: never, tokens: known.length && !never.length ? { ...onlyUsage(sum(known)), weighted: weighted(sum(known)) } : null, tokensLeaveOut: except(known),
        tokensPer100Lines: sized.length && !never.length ? per100(sum(sized), sized.reduce((lines, t) => lines + t.changedLines!, 0)) : null, tokensPer100LinesLeaveOut: except(sized),
        bugKinds: kindsOf(ticketReviewBugs(id)),
        escapedBugs: bugs.length,
        falseAlarms: judged.length ? judged.map(t => t.falseAlarms!).reduce((a, b) => ({ wrong: a.wrong + b.wrong, findings: a.findings + b.findings, open: a.open + b.open })) : null,
        falseAlarmsLeaveOut: except(judged),
        corrections: counted.length ? counted.reduce((sum, t) => sum + t.corrections!, 0) : null, correctionsLeaveOut: except(counted),
      },
      ticketUnknown: bugs.filter(b => b.ticket === null).map(({ ticket: _, ...bug }) => bug),
    };
  }
  const onlyUsage = ({ input, cacheWrite, cacheRead, output }: Usage): Usage => ({ input, cacheWrite, cacheRead, output });

  /** The ticket that this thread built or reviewed. `round`: null for a builder. */
  function workOf(thread: string) {
    return threadRow.pick({ ticket: true, round: true }).nullish().parse(db.prepare("SELECT ticket, round FROM ticket_threads WHERE thread=?").get(thread)) ?? null;
  }

  return {
    bugsOf, earlierBugs, workOf,
    track, of,
    /** A turn of any thread ended. Reads its usage if it worked on a ticket. */
    turnEnded(thread: string) {
      if (!db.prepare("SELECT 1 FROM ticket_threads WHERE thread=?").get(thread)) return;
      again.add(thread);
      queue.run(async () => {
        await readThread(thread);
        again.add(thread);
      });
    },
    /** A run ended. */
    finished(ticket: number) {
      queue.run(async () => {
        const t = store.ticket(ticket), run = await ops.readRecord(t);
        if (!run) return;
        track(ticket, run);
        await countLines(t, run);
      });
    },
    /** Call every few minutes. The first time, it also looks for what happened while Ting was not there. */
    async sync() {
      queue.run(syncAll);
      await queue.drained();
    },
    drained: () => queue.drained(),
  };
}

function kindsOf(bugs: FoundBug[]) {
  const counts: SpecStats["total"]["bugKinds"] = {};
  for (const kind of [...bugKinds, "unknown"] as const) {
    const count = bugs.filter(b => (bugKind(b.text) ?? "unknown") === kind).length;
    if (count) counts[kind] = count;
  }
  return counts;
}
const kinds = (counts: SpecStats["total"]["bugKinds"]) => Object.entries(counts).map(([kind, count]) => `${kind} ${count}`).join(", ") || "none";
const number = (n: number) => n.toLocaleString("en-US");
const alarms = (f: TicketStats["falseAlarms"]) => f ? `${f.wrong} of ${f.findings}${f.open ? ` (${f.open} not settled)` : ""}` : "unknown";
const bugLine = (b: Omit<EscapedBug, "ticket">) => `    ${b.source}, ${b.severity ?? "severity unknown"}: ${b.proof.replace(/\s+/g, " ").slice(0, 160)}`;
const leavesOut = (tickets: string[]) => tickets.length ? `, leaves out ${tickets.length} ticket${tickets.length === 1 ? "" : "s"} (${tickets.join(", ")})` : "";
const usageLine = (u: Usage & { weighted: number }) => `${number(u.weighted)} weighted (input ${number(u.input)}, cache write ${number(u.cacheWrite)}, cache read ${number(u.cacheRead)}, output ${number(u.output)})`;

export function formatStats(s: SpecStats): string {
  const { total } = s;
  const unknownTotal = `unknown${total.tokensUnknown.length ? `, because of ${total.tokensUnknown.join(", ")}` : leavesOut(total.tokensLeaveOut)}`;
  return [
    `${s.spec} · ${s.title}`,
    ...s.tickets.flatMap(t => ["", `${t.ticket} · ${t.status} · ${t.title}`, ...(t.tokensUnknown === "not started" && !t.escapedBugs.length ? ["  Not started"] : [
      `  Tokens: ${t.tokens ? usageLine(t.tokens) : `unknown, ${t.tokensUnknown}`}`,
      ...t.parts.map(p => `    ${p.part}, ${p.model} ${p.effort ?? "effort unknown"}: ${usageLine(p)}`),
      ...t.unknownParts.map(p => `    ${p.part}, ${p.provider}: unknown`),
      `  Tokens per 100 changed lines: ${t.tokensPer100Lines === null ? "unknown" : number(t.tokensPer100Lines)} (changed lines: ${t.changedLines === null ? "unknown" : number(t.changedLines)})`,
      `  Escaped bugs: ${t.escapedBugs.length}`, ...t.escapedBugs.map(bugLine),
      `  False alarms: ${alarms(t.falseAlarms)}`,
      `  Corrections: ${t.corrections ?? "unknown"}`,
    ])]),
    "", "Total",
    `  Tokens: ${total.tokens ? usageLine(total.tokens) + leavesOut(total.tokensLeaveOut) : unknownTotal}`,
    `  Tokens per 100 changed lines: ${total.tokensPer100Lines === null ? unknownTotal : number(total.tokensPer100Lines) + leavesOut(total.tokensPer100LinesLeaveOut)}`,
    `  Bugs in reviews: ${kinds(total.bugKinds)}`,
    `  Escaped bugs: ${total.escapedBugs}`, ...(s.ticketUnknown.length ? ["  Ticket unknown:", ...s.ticketUnknown.map(bugLine)] : []),
    `  False alarms: ${alarms(total.falseAlarms)}${leavesOut(total.falseAlarmsLeaveOut)}`,
    `  Corrections: ${total.corrections ?? "unknown"}${leavesOut(total.correctionsLeaveOut)}`,
  ].join("\n");
}
