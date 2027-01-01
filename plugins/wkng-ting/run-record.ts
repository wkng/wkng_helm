// One ticket's Ting run as the Ting page shows it (Run and Review tabs): built
// from the events ting.ts reports, saved per ticket so it outlives the run.
import { z } from "zod";
import { forStorage, fromStorage, modelChoice, type ModelChoice } from "./model-choice.ts";

/** Ting stops a ticket that still has bugs after this many reviews. */
export const MAX_REVIEW_ROUNDS = 5;

/** A line the reviewer points a human at (design B4 "Where to look"), as `path:line — note`. */
export const lookLine = z.object({ path: z.string(), line: z.number(), note: z.string() });
export type LookLine = z.infer<typeof lookLine>;

export const runRound = z.object({
  round: z.number(),
  threadId: z.string(),
  startedAt: z.string(),
  /** Files the change touched when this review started. */
  files: z.number(),
  commit: z.string().optional(),
  /** Missing in a review from before Ting kept it. */
  startedWith: modelChoice.optional(),
  finishedAt: z.string().nullable(),
  pass: z.boolean().nullable(),
  findings: z.string().nullable(),
  /** Where to look, from the reviewer; empty when it named no lines. */
  look: z.array(lookLine).default([]),
  /** What the review found, in one line; null when unknown. */
  summary: z.string().nullable().default(null),
  /** The ticket's checklist items this review confirmed, counted from 1; null when unknown. */
  confirmed: z.array(z.number()).nullable().default(null),
  /** The checklist as this review read it, for `confirmed`. The ticket can be edited later. */
  checklist: z.array(z.string()).optional(),
  /** This review had the ticket's one interface check. */
  interfaceChecked: z.boolean().optional(),
  /** How many bugs it lists. Null without a verdict or a list. Missing in a review from before Ting kept it. */
  bugs: z.number().nullable().optional(),
  /** What the implementer said about them. `agreed`: whether a later review found the bug wrong too, null until one says so. */
  answers: z.array(z.object({ bug: z.number(), wrong: z.boolean(), reason: z.string(), agreed: z.boolean().nullable() })).optional(),
});
export type BugAnswer = { bug: number; wrong: boolean; reason: string };
/** Whether a review agrees that a bug from an earlier round is wrong. */
export type Judgement = { round: number; bug: number; agreed: boolean };

/** The review that had the ticket's interface check, or undefined when none has yet. */
export function interfaceReview(rounds: RunRecord["rounds"]) {
  const found = rounds.find(r => r.interfaceChecked);
  return found && { round: found.round, findings: found.findings ?? "" };
}

export const runOutcome = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pass"), pr: z.number() }),
  z.object({ kind: z.literal("fail"), reason: z.string() }),
  z.object({ kind: z.literal("changes"), updated: z.boolean(), /** Why Ting stopped before the last round. */ reason: z.string().optional(),
    /** The agent stopped to ask the user. The answer in its thread continues the ticket. `reason` has the question too, for versions that do not know this field. */
    question: z.object({ text: z.string(), context: z.string() }).optional() }),
  z.object({ kind: z.literal("approved"), commit: z.string() }),
  z.object({ kind: z.literal("stopped") }),
]);

/** What the implementer is doing now (design B6 "Latest from the implementer"), folded from its thread's events. */
export const implementerLatest = z.object({
  /** The last thread event folded in. */
  seq: z.number(),
  /** Finished step lines, oldest first, at most LATEST_LINES. */
  done: z.array(z.string()),
  /** The agent message being streamed, its tail at most MESSAGE_CHARS long. */
  message: z.object({ itemId: z.string(), text: z.string() }).nullable(),
  /** The commands running now, oldest first (an agent may run several at once); `tail` is one's unfinished last output line. */
  commands: z.array(z.object({ itemId: z.string(), text: z.string(), test: z.boolean(), passed: z.number(), failed: z.number(), tail: z.string() })).default([]),
});
export type ImplementerLatest = z.infer<typeof implementerLatest>;

/** Which ticket a run is for: a GitHub issue's number (spec null), or a markdown ticket's `NN` within its spec's slug. */
export type RunTicket = { ticket: string; spec: string | null };

/** The ticket's part of a run's job and storage keys: `28` for a GitHub issue, `<spec>/<NN>` for a markdown ticket. */
export const runKey = (t: RunTicket) => (t.spec === null ? t.ticket : `${t.spec}/${t.ticket}`);

/** How a run names its ticket in titles and logs: `#28`, or `<spec>/<NN>`. */
export const runLabel = (t: RunTicket) => (t.spec === null ? `#${t.ticket}` : runKey(t));

export const runRecordShape = z.object({
  project: z.string(),
  /** The board's ticket id: "28" for a GitHub issue, "09" for a markdown ticket. */
  ticket: z.string(),
  /** The markdown ticket's spec slug; null for a GitHub issue. */
  spec: z.string().nullable(),
  queuedAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  phase: z.enum(["queued", "implementing", "reviewing", "fixing", "publishing-wait", "reconciling", "pushing", "done"]),
  /** What the human asked the retry to do differently. */
  notes: z.string().nullable(),
  /** `startedWith`: missing in a run from before Ting kept it. */
  implementer: z.object({ threadId: z.string(), startedAt: z.string(), startedWith: modelChoice.optional() }).nullable(),
  branch: z.string().nullable(),
  /** When the current fix (after a failed round) started. */
  fixingSince: z.string().nullable(),
  rounds: z.array(runRound),
  outcome: runOutcome.nullable(),
  /** The base branch commit the implementer's worktree started from. */
  baseCommit: z.string().nullable().default(null),
  latest: implementerLatest.nullable().default(null),
  /** How the implementer's last test command ended. */
  tests: z.enum(["passed", "failed"]).nullable().default(null),
  /** When a human marked this failed run resolved: its work landed some other way. */
  resolvedAt: z.string().nullable().default(null),
  /** Specialist skills Ting asked this run's workers to load. */
  specialists: z.array(z.string()).default([]),
  /** The effort the implementer last worked with. Null before its first work, and in records from before Ting kept it. */
  effort: z.string().nullable().default(null),
  /** The user started it however few tokens were left, which still holds when a restart finds it in line. */
  anyway: z.boolean().optional(),
});
export type RunRecord = z.infer<typeof runRecordShape>;

export function requestedChanges(outcome: RunRecord["outcome"]) {
  return outcome?.kind === "changes" ||
    (outcome?.kind === "fail" && /^review failed after [0-9]+ rounds$/i.test(outcome.reason));
}

/** What the agent asks the user, while its ticket waits for the answer. */
export function questionOf(outcome: RunRecord["outcome"]) {
  return outcome?.kind === "changes" ? outcome.question ?? null : null;
}

/** The run ended without a result, so its implementer can go on from where it was. A question waits for its answer instead. */
export function canGoOn(outcome: RunRecord["outcome"]) {
  return !outcome || outcome.kind === "stopped" || outcome.kind === "fail" || (outcome.kind === "changes" && !outcome.question);
}

/** What a review says under its Bugs heading. */
export function bugSection(findings: string | null) {
  return /^#+[ \t]*Bugs\b.*\n([\s\S]*?)(?=^#+[ \t]|$(?![\s\S]))/im.exec(findings ?? "")?.[1];
}

/** How many bugs a review lists under its Bugs heading; null when it has no such list. */
export function bugsIn(findings: string | null) {
  return bugSection(findings)?.match(/^\d+[.)][ \t]/gm)?.length ?? null;
}

/** Why a bug got as far as a review. The reviewer starts each bug with one of these in square brackets. */
export const bugKinds = ["unclear-ticket", "missed-case", "broke-existing", "access-data", "failed-check"] as const;
export type BugKind = typeof bugKinds[number];
const KIND = new RegExp(`\\[(${bugKinds.join("|")})\\]`, "i");
/** Null when its first line names none, as in reviews from before Ting asked for it. */
export function bugKind(text: string): BugKind | null {
  return (KIND.exec(text.split("\n")[0]!)?.[1]?.toLowerCase() as BugKind | undefined) ?? null;
}

/** The bugs a review lists, each with its number in that list. */
export function bugList(section: string) {
  return section.split(/^(?=\d+[.)][ \t])/m).flatMap(text => {
    const number = /^(\d+)[.)]/.exec(text)?.[1];
    return number ? [{ number: Number(number), text: text.trim() }] : [];
  });
}

/** When what the run is doing now started, or when it ended. */
export function phaseSince(r: RunRecord) {
  const round = r.rounds.at(-1);
  switch (r.phase) {
    case "queued": return r.queuedAt;
    case "implementing": return r.implementer?.startedAt ?? r.startedAt;
    case "reviewing": return round?.startedAt ?? null;
    case "fixing": return r.fixingSince;
    case "publishing-wait": case "reconciling": case "pushing": return round?.finishedAt ?? null;
    case "done": return r.finishedAt;
  }
}

/** A saved run. Legacy GitHub records: `{issue: number}` in place of `ticket` and `spec`. */
export const runRecord = z.preprocess((raw) => {
  if (typeof raw !== "object" || raw === null) return raw;
  const saved = mapChoices(raw as Choices, fromStorage);
  if (!("issue" in saved) || "ticket" in saved) return saved;
  const { issue, ...rest } = saved as { issue: unknown };
  return { ...rest, ticket: typeof issue === "number" ? String(issue) : issue, spec: null };
}, runRecordShape);

/** What to save, for `runRecord` to read. */
export const savedRun = (r: RunRecord) => mapChoices(r as Choices, choice => forStorage(choice as ModelChoice));

type Started = { startedWith?: unknown };
type Choices = { implementer?: Started | null; rounds?: Started[] };
/** Changes each model that a thread of this run started with. */
function mapChoices<T extends Choices>(run: T, change: (choice: unknown) => unknown): T {
  const one = <S extends Started>(x: S): S => x.startedWith ? { ...x, startedWith: change(x.startedWith) } : x;
  return { ...run, ...(run.implementer && { implementer: one(run.implementer) }), ...(run.rounds && { rounds: run.rounds.map(one) }) };
}

export type RunEvent =
  | { type: "started" }
  | { type: "specialists"; names: string[] }
  | { type: "effort"; effort: string }
  | { type: "implementer"; threadId: string; /** Only for one that is new. */ startedWith?: ModelChoice }
  | { type: "base"; commit: string }
  | { type: "worktree"; branch: string }
  | { type: "review-started"; round: number; threadId: string; files: number; commit?: string; startedWith?: ModelChoice }
  | { type: "review"; round: number; pass: boolean; findings: string; look: LookLine[]; summary?: string | null; confirmed?: number[] | null; checklist?: string[]; interfaceChecked?: boolean; bugs?: number | null }
  | { type: "answers"; round: number; answers: BugAnswer[] }
  | { type: "judged"; judgements: Judgement[] }
  | { type: "fixing" }
  | { type: "publishing-wait" | "reconciling" }
  | { type: "pushing" }
  | { type: "done"; outcome: z.infer<typeof runOutcome> };

export function queuedRecord(project: string, t: RunTicket, notes: string | null, now: string): RunRecord {
  return {
    project,
    ticket: t.ticket,
    spec: t.spec,
    queuedAt: now,
    startedAt: null,
    finishedAt: null,
    phase: "queued",
    notes,
    implementer: null,
    branch: null,
    fixingSince: null,
    rounds: [],
    outcome: null,
    baseCommit: null,
    latest: null,
    tests: null,
    resolvedAt: null,
    specialists: [],
    effort: null,
  };
}

/** A human says the failed run's work landed some other way; its outcome stays as the review left it. */
export function markResolved(r: RunRecord, now: string): RunRecord {
  return { ...r, resolvedAt: now };
}

export function applyEvent(r: RunRecord, e: RunEvent, now: string): RunRecord {
  switch (e.type) {
    case "started":
      return { ...r, startedAt: now, phase: "implementing" };
    case "specialists":
      return { ...r, specialists: [...new Set([...r.specialists, ...e.names])] };
    case "effort":
      return { ...r, effort: e.effort };
    case "implementer": {
      const startedWith = e.startedWith ?? (r.implementer?.threadId === e.threadId ? r.implementer.startedWith : undefined);
      return { ...r, implementer: { threadId: e.threadId, startedAt: now, ...(startedWith && { startedWith }) } };
    }
    case "base":
      return { ...r, baseCommit: e.commit };
    case "worktree":
      return { ...r, branch: e.branch };
    case "review-started":
      return {
        ...r,
        phase: "reviewing",
        fixingSince: null,
        rounds: [...r.rounds.filter((x) => x.round !== e.round), { round: e.round, threadId: e.threadId, startedAt: now, files: e.files, ...(e.commit && { commit: e.commit }), ...(e.startedWith && { startedWith: e.startedWith }), finishedAt: null, pass: null, findings: null, look: [], summary: null, confirmed: null, bugs: null }],
      };
    case "review":
      return {
        ...r,
        rounds: r.rounds.map((x) => (x.round === e.round ? { ...x, finishedAt: now, pass: e.pass, findings: e.findings, look: e.look, summary: e.summary ?? null, confirmed: e.confirmed ?? null, ...(e.checklist && { checklist: e.checklist }), ...(e.interfaceChecked && { interfaceChecked: true }), bugs: e.bugs ?? null } : x)),
      };
    case "answers":
      return { ...r, rounds: r.rounds.map(x => x.round === e.round ? { ...x, answers: e.answers.map(a => ({ ...a, agreed: null })) } : x) };
    case "judged":
      return { ...r, rounds: r.rounds.map(x => x.answers ? { ...x, answers: x.answers.map(a =>
        ({ ...a, agreed: e.judgements.find(j => j.round === x.round && j.bug === a.bug)?.agreed ?? a.agreed })) } : x) };
    case "fixing":
      return { ...r, phase: "fixing", fixingSince: now };
    case "publishing-wait":
    case "reconciling":
      return { ...r, phase: e.type };
    case "pushing":
      return { ...r, phase: "pushing" };
    case "done":
      return { ...r, phase: "done", finishedAt: now, fixingSince: null, outcome: e.outcome };
  }
}

const LATEST_LINES = 4;
const MESSAGE_CHARS = 2000;
const COMMAND_CHARS = 120;
/** shortcut: recognises common JS, Python, Go and Rust test runners by name; widen when a project's tests aren't counted. */
const TEST_COMMAND = /\b(npm|pnpm|yarn|bun)\s+(run\s+)?test\b|\bnode\s+--test\b|\b(vitest|jest|mocha|pytest)\b|\b(go|cargo)\s+test\b/;
/** One passed test in a runner's output: node --test and mocha (✔), vitest and jest (✓ √), TAP (ok N), pytest (PASSED). */
const PASSED_LINE = /^\s*(✔|✓|√|ok \d+\b)|\bPASSED\b/;
/** One failed test: node --test (✖), jest and vitest (✗ ×), TAP (not ok N), pytest (FAILED). */
const FAILED_LINE = /^\s*(✖|✗|×|not ok \d+\b)|\bFAILED\b/;
/** A pipe (not `||`): the command's exit code is then the last program's, not the test runner's. */
const PIPED = /(^|[^|])\|(?!\|)/;

/** A thread event as `bb.sdk.threads.events.list` returns it; only the types below are read. */
export type ThreadEventLike = { seq: number; type: string; data: unknown };
export const IMPLEMENTER_EVENT_TYPES = ["item/agentMessage/delta", "item/started", "item/commandExecution/outputDelta", "item/completed"] as const;

const messageDelta = z.object({ itemId: z.string(), delta: z.string() });
const outputDelta = z.object({ itemId: z.string(), delta: z.string(), reset: z.boolean().optional() });
const commandItem = z.object({
  item: z.object({ type: z.literal("commandExecution"), id: z.string(), command: z.string(), exitCode: z.number().optional(), aggregatedOutput: z.string().optional() }),
});

const splitLines = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);
const keepLast = (lines: string[]) => lines.slice(-LATEST_LINES);
const countPassed = (lines: string[]) => lines.filter((l) => PASSED_LINE.test(l)).length;
const countFailed = (lines: string[]) => lines.filter((l) => FAILED_LINE.test(l)).length;

/** The last number before `word` in a runner's summary: node's "ℹ pass 98", vitest's "Tests  97 passed (98)", jest's "97 passed, 98 total", pytest's "5 passed in 0.1s". */
function summaryCount(output: string, word: "pass" | "fail"): number | null {
  const node = [...output.matchAll(new RegExp(`^\\s*[ℹ#] ${word} (\\d+)\\s*$`, "gm"))].at(-1);
  const other = [...output.matchAll(new RegExp(`\\b(\\d+) ${word}ed\\b`, "g"))].at(-1);
  const m = node ?? other;
  return m ? Number(m[1]) : null;
}

/**
 * How a finished test command went: its summary line's counts, else its pass and fail lines.
 * The exit code is the runner's only without a pipe; a piped run is judged by its output alone.
 */
export function testOutcome(command: string, output: string, exitCode: number): TestOutcome {
  const lines = output.split("\n");
  return judge(command, summaryCount(output, "pass") ?? countPassed(lines), summaryCount(output, "fail") ?? countFailed(lines), exitCode);
}

type TestOutcome = { passed: number; result: "passed" | "failed" | null };
function judge(command: string, passed: number, failed: number, exitCode: number): TestOutcome {
  if (failed > 0) return { passed, result: "failed" };
  if (!PIPED.test(command)) return { passed, result: exitCode === 0 ? "passed" : "failed" };
  return { passed, result: passed > 0 ? "passed" : null };
}

/** The summary's lines, oldest first: finished steps, then the message being written. */
export function latestLines(l: ImplementerLatest | null): string[] {
  if (!l) return [];
  return keepLast([...l.done, ...splitLines(l.message?.text ?? "")]);
}

/** Close the streamed message: its lines join the finished ones. */
function settle(l: ImplementerLatest): ImplementerLatest {
  return l.message ? { ...l, done: latestLines(l), message: null } : l;
}

/** bb refuses a thread events request for more than this many. */
const EVENTS_PER_REQUEST = 100;

/**
 * Fold every implementer event after the last one folded in, read a page at a time: `list` is
 * `bb.sdk.threads.events.list` (ascending, filtered to IMPLEMENTER_EVENT_TYPES). Pages until an
 * empty page: the server may return fewer than asked, so a short page doesn't mean the end.
 */
export async function readImplementerEvents(r: RunRecord, list: (q: { afterSeq: string; limit: string }) => Promise<ThreadEventLike[]>): Promise<RunRecord> {
  for (;;) {
    const rows = await list({ afterSeq: String(r.latest?.seq ?? 0), limit: String(EVENTS_PER_REQUEST) });
    if (rows.length === 0) return r;
    r = applyImplementerEvents(r, rows);
  }
}

/** Fold the implementer thread's new events (in seq order) into the run's rolling summary and test result. */
export function applyImplementerEvents(r: RunRecord, events: ThreadEventLike[]): RunRecord {
  let l: ImplementerLatest = r.latest ?? { seq: 0, done: [], message: null, commands: [] };
  let tests = r.tests;
  for (const e of events) {
    if (e.seq <= l.seq) continue;
    l = { ...l, seq: e.seq };
    if (e.type === "item/agentMessage/delta") {
      const d = messageDelta.safeParse(e.data);
      if (!d.success) continue;
      const base = l.message?.itemId === d.data.itemId ? l : settle(l);
      l = { ...base, message: { itemId: d.data.itemId, text: ((base.message?.text ?? "") + d.data.delta).slice(-MESSAGE_CHARS) } };
    } else if (e.type === "item/started") {
      const c = commandItem.safeParse(e.data);
      if (!c.success) continue;
      const { id, command } = c.data.item;
      const text = command.split("\n")[0]!.slice(0, COMMAND_CHARS);
      const base = settle(l);
      l = { ...base, commands: [...base.commands.filter((x) => x.itemId !== id), { itemId: id, text, test: TEST_COMMAND.test(command), passed: 0, failed: 0, tail: "" }] };
    } else if (e.type === "item/commandExecution/outputDelta") {
      const d = outputDelta.safeParse(e.data);
      const cmd = d.success ? l.commands.find((x) => x.itemId === d.data.itemId) : undefined;
      if (!d.success || !cmd || !cmd.test) continue;
      const base = d.data.reset ? { ...cmd, passed: 0, failed: 0, tail: "" } : cmd;
      const lines = (base.tail + d.data.delta).split("\n");
      const tail = lines.pop()!.slice(-MESSAGE_CHARS);
      const next = { ...base, passed: base.passed + countPassed(lines), failed: base.failed + countFailed(lines), tail };
      l = { ...l, commands: l.commands.map((x) => (x.itemId === cmd.itemId ? next : x)) };
    } else if (e.type === "item/completed") {
      const c = commandItem.safeParse(e.data);
      const cmd = c.success ? l.commands.find((x) => x.itemId === c.data.item.id) : undefined;
      if (!c.success || !cmd) continue;
      l = { ...l, commands: l.commands.filter((x) => x !== cmd) };
      const code = c.data.item.exitCode;
      if (!cmd.test || code === undefined) continue; // interrupted: it never finished
      // Claude Code streams no output and sends it all here; a provider that streamed it may send none.
      const all = c.data.item.aggregatedOutput;
      const { passed, result } =
        all === undefined ? judge(c.data.item.command, cmd.passed + countPassed([cmd.tail]), cmd.failed + countFailed([cmd.tail]), code) : testOutcome(c.data.item.command, all, code);
      tests = result;
      const line = result === null ? `? ${cmd.text} · no result in its output` : `${result === "passed" ? "✓" : "✗"} ${cmd.text} · ${passed} passed`;
      l = { ...l, done: keepLast([...l.done, line]) };
    }
  }
  return { ...r, latest: l, tests };
}

/** What a run that passed has published. Null for a record from before Ting kept the commits. */
export function publishedCommits(r: Pick<RunRecord, "baseCommit" | "rounds"> | null) {
  const tip = r?.rounds.at(-1)?.commit;
  return r?.baseCommit && tip ? { base: r.baseCommit, tip } : null;
}

/** What a passed run put on its PR: the commit range, the thread that made it, and when work on its last commit began. */
export const passedChangeShape = z.object({
  pr: z.number(), thread: z.string(), base: z.string(), head: z.string(), since: z.number(),
  /** Later commits without a passed review: the first reviewed one of each failed fix, and the user's own. One that is on the PR changed the ticket's code. */
  later: z.array(z.string()),
  /** The PR's head when the ticket was sent back. */
  prHead: z.string().optional(),
});
export type PassedChange = z.infer<typeof passedChangeShape>;

export function passedChange(run: RunRecord | null): PassedChange | null {
  const last = run?.rounds.at(-1);
  if (run?.outcome?.kind !== "pass" || !run.implementer || !run.baseCommit || !last?.pass || !last.commit) return null;
  // The code of an earlier review was changed after it, so files from before that show something else.
  const earlier = run.rounds.filter(r => r.commit !== last.commit).at(-1);
  return { pr: run.outcome.pr, thread: run.implementer.threadId, base: run.baseCommit, head: last.commit,
    since: earlier ? Date.parse(earlier.finishedAt ?? earlier.startedAt) : 0, later: [] };
}
