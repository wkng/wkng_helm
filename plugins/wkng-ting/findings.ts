// What an implementer answers to the bugs in a review, and whether the next review agrees. Only for Ting tickets.
import { bugSection, type BugAnswer, type Judgement, type RunRecord } from "./run-record.ts";

const REASON_CHARS = 300;
const ANSWER = /^[\s>*`-]*BUG[ \t]+#?(\d+)[ \t]*:[*`\s]*(fixed|wrong)\b[*`]*[ \t]*(?:[,.:;–—-]+[ \t]*)?(.*?)[*`\s]*$/gim;

/** A bug that the implementer calls wrong and that no review has judged yet. */
export type Claim = { round: number; bug: number; reason: string };
export const claimId = (c: Pick<Claim, "round" | "bug">) => `R${c.round}-${c.bug}`;

/** `bugs`: how many the review lists. The last answer to each one counts. One without a reason is no answer. */
export function parseAnswers(output: string, bugs: number): BugAnswer[] {
  const found = new Map<number, BugAnswer>();
  for (const [, n, verdict, reason] of output.matchAll(ANSWER)) {
    const bug = Number(n);
    if (bug >= 1 && bug <= bugs && reason) found.set(bug, { bug, wrong: verdict!.toLowerCase() === "wrong", reason: reason.slice(0, REASON_CHARS) });
  }
  return [...found.values()].sort((a, b) => a.bug - b.bug);
}

/** `agreed`: the IDs a review confirms as wrong, or undefined when it did not say. A bug that it lists again still stands. */
export function judge(claims: Claim[], agreed: string[] | undefined, findings: string): Judgement[] {
  const bugs = bugSection(findings) ?? "";
  return claims.flatMap(({ round, bug }) => {
    const id = claimId({ round, bug });
    const listed = new RegExp(`\\b${id}\\b`, "i").test(bugs);
    return listed || agreed ? [{ round, bug, agreed: !listed && agreed!.includes(id) }] : [];
  });
}

/** Where a run that goes on stands: the last failed review without an answer, and the claims that no review has judged. */
export function openFindings(rounds: RunRecord["rounds"]) {
  const last = rounds.filter(r => r.finishedAt).at(-1);
  return {
    unanswered: last?.pass === false && last.bugs && !last.answers ? { round: last.round, bugs: last.bugs } : null,
    claims: rounds.flatMap(r => (r.answers ?? []).filter(a => a.wrong && a.agreed === null).map(({ bug, reason }): Claim => ({ round: r.round, bug, reason }))),
  };
}
