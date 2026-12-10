// One ticket's foreman run as the Foreman page shows it (Run and Review tabs): built
// from the events foreman.ts reports, saved per ticket so it outlives the run.
import { z } from "zod";

export const runRound = z.object({
  round: z.number(),
  threadId: z.string(),
  startedAt: z.string(),
  /** Files the change touched when this review started. */
  files: z.number(),
  finishedAt: z.string().nullable(),
  pass: z.boolean().nullable(),
  findings: z.string().nullable(),
});

export const runOutcome = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pass"), pr: z.number() }),
  z.object({ kind: z.literal("fail"), reason: z.string() }),
  z.object({ kind: z.literal("stopped") }),
]);

export const runRecord = z.object({
  project: z.string(),
  issue: z.number(),
  queuedAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  phase: z.enum(["queued", "implementing", "reviewing", "fixing", "pushing", "done"]),
  /** What the human asked the retry to do differently. */
  notes: z.string().nullable(),
  implementer: z.object({ threadId: z.string(), startedAt: z.string() }).nullable(),
  branch: z.string().nullable(),
  /** When the current fix (after a failed round) started. */
  fixingSince: z.string().nullable(),
  rounds: z.array(runRound),
  outcome: runOutcome.nullable(),
});
export type RunRecord = z.infer<typeof runRecord>;

export type RunEvent =
  | { type: "started" }
  | { type: "implementer"; threadId: string }
  | { type: "worktree"; branch: string }
  | { type: "review-started"; round: number; threadId: string; files: number }
  | { type: "review"; round: number; pass: boolean; findings: string }
  | { type: "fixing" }
  | { type: "pushing" }
  | { type: "done"; outcome: z.infer<typeof runOutcome> };

export function queuedRecord(project: string, issue: number, notes: string | null, now: string): RunRecord {
  return {
    project,
    issue,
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
  };
}

export function applyEvent(r: RunRecord, e: RunEvent, now: string): RunRecord {
  switch (e.type) {
    case "started":
      return { ...r, startedAt: now, phase: "implementing" };
    case "implementer":
      return { ...r, implementer: { threadId: e.threadId, startedAt: now } };
    case "worktree":
      return { ...r, branch: e.branch };
    case "review-started":
      return {
        ...r,
        phase: "reviewing",
        fixingSince: null,
        rounds: [...r.rounds, { round: e.round, threadId: e.threadId, startedAt: now, files: e.files, finishedAt: null, pass: null, findings: null }],
      };
    case "review":
      return {
        ...r,
        rounds: r.rounds.map((x) => (x.round === e.round ? { ...x, finishedAt: now, pass: e.pass, findings: e.findings } : x)),
      };
    case "fixing":
      return { ...r, phase: "fixing", fixingSince: now };
    case "pushing":
      return { ...r, phase: "pushing" };
    case "done":
      return { ...r, phase: "done", finishedAt: now, fixingSince: null, outcome: e.outcome };
  }
}
