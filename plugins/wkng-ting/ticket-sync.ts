import { githubRest, isTrusted } from "./github.ts";
import type { RunRecord } from "./run-record.ts";

export type Review = { user: { id: number } | null; state: string; commit_id: string; submitted_at: string; author_association?: string };
type Pull = {
  number: number; state: string; merged: boolean; user: { id: number };
  base: { ref: string; sha?: string }; head: { ref: string; sha: string; repo: { full_name: string } | null };
};

/** What each person last decided. Any approval withdraws their own request, but only one from someone who belongs to the repository counts. */
function lastVotes<T extends Omit<Review, "submitted_at">>(pr: Pull, reviews: T[]) {
  const last = new Map<number, T>();
  for (const r of reviews) {
    if (!r.user || r.user.id === pr.user.id) continue;
    if (r.state === "DISMISSED" || r.state === "APPROVED") last.delete(r.user.id);
    if (r.state === "CHANGES_REQUESTED" || (r.state === "APPROVED" && isTrusted(r.author_association))) last.set(r.user.id, r);
  }
  return [...last.values()];
}

export function reviewStatus(pr: Pull, reviews: Omit<Review, "submitted_at">[], run: Pick<RunRecord, "outcome" | "rounds">) {
  if (pr.merged) return "Merged";
  if (pr.state !== "open") return "Closed without merge";
  const votes = lastVotes(pr, reviews.filter(r => r.commit_id === pr.head.sha)).map(r => r.state);
  const last = run.rounds.at(-1);
  if (votes.includes("CHANGES_REQUESTED")) return "Changes requested";
  if (votes.includes("APPROVED")) return "Approved";
  if (last?.commit === pr.head.sha && last.pass === false) return "Changes requested";
  if (run.outcome?.kind === "approved" && run.outcome.commit === pr.head.sha ||
      run.outcome?.kind === "pass" && last?.pass && last.commit === pr.head.sha) return "Approved";
  return "In review";
}

export async function inspectPull(repository: string, token: string, number: number, run: RunRecord) {
  const call = githubRest(token, AbortSignal.timeout(30000), `/repos/${repository}`);
  const pr = await call<Pull>("GET", `/pulls/${number}`);
  if (pr.number !== number || pr.head.repo?.full_name.toLowerCase() !== repository.toLowerCase() || !pr.head.sha)
    throw Error("Cannot verify the PR head repository.");
  const reviews: Review[] = [];
  if (pr.state === "open") {
    for (let page = 1; ; page++) {
      const batch = await call<Review[]>("GET", `/pulls/${number}/reviews?per_page=100&page=${page}`);
      reviews.push(...batch);
      if (batch.length < 100) break;
    }
  }
  return { pr, note: reviewStatus(pr, reviews, run), votes: lastVotes(pr, reviews) };
}

export async function pullState(repository: string, token: string, number: number) {
  const pr = await githubRest(token, AbortSignal.timeout(30000), `/repos/${repository}`)<Pick<Pull, "state" | "merged" | "head" | "base"> & { mergeable?: boolean | null; merged_at?: string | null }>("GET", `/pulls/${number}`);
  return { state: pr.merged ? "merged" as const : pr.state === "open" ? "open" as const : "closed" as const,
    head: pr.head.sha, branch: pr.head.ref, base: pr.base.ref, baseCommit: pr.base.sha, mergedAt: pr.merged_at ?? null,
    /** Null while GitHub is still working it out. */
    conflict: typeof pr.mergeable === "boolean" ? !pr.mergeable : null };
}
