import { githubRest, isTrusted } from "./github.ts";
import type { RunRecord } from "./run-record.ts";

export type Review = { user: { id: number } | null; state: string; commit_id: string; submitted_at: string; author_association?: string };
/** On a public repository anyone can approve, so only the approval of someone who belongs to it counts. */
const decides = (r: Pick<Review, "state" | "author_association">) =>
  r.state === "CHANGES_REQUESTED" || (r.state === "APPROVED" && isTrusted(r.author_association));
type Pull = {
  number: number; state: string; merged: boolean; user: { id: number };
  base: { ref: string; sha?: string }; head: { ref: string; sha: string; repo: { full_name: string } | null };
};

export function reviewStatus(pr: Pull, reviews: Omit<Review, "submitted_at">[], run: Pick<RunRecord, "outcome" | "rounds">) {
  if (pr.merged) return "Merged";
  if (pr.state !== "open") return "Closed without merge";
  const votes = new Map<number, string>();
  for (const r of reviews) {
    if (!r.user || r.user.id === pr.user.id || r.commit_id !== pr.head.sha) continue;
    if (r.state === "DISMISSED") votes.delete(r.user.id);
    if (decides(r)) votes.set(r.user.id, r.state);
  }
  const last = run.rounds.at(-1);
  if ([...votes.values()].includes("CHANGES_REQUESTED")) return "Changes requested";
  if ([...votes.values()].includes("APPROVED")) return "Approved";
  if (last?.commit === pr.head.sha && last.pass === false) return "Changes requested";
  if (run.outcome?.kind === "approved" && run.outcome.commit === pr.head.sha ||
      run.outcome?.kind === "pass" && last?.pass && last.commit === pr.head.sha) return "Approved";
  return "In review";
}

/** What each person last decided on the PR after the ticket's last review began, on any commit. */
function laterVotes(pr: Pull, reviews: Review[], run: Pick<RunRecord, "queuedAt" | "rounds">) {
  const since = Date.parse(run.rounds.at(-1)?.startedAt ?? run.queuedAt);
  const last = new Map<number, Review>();
  for (const r of reviews) {
    if (!r.user || r.user.id === pr.user.id) continue;
    if (r.state === "DISMISSED") last.delete(r.user.id);
    if (decides(r)) last.set(r.user.id, r);
  }
  return [...last.values()].filter(r => Date.parse(r.submitted_at) >= since);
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
  return { pr, note: reviewStatus(pr, reviews, run), later: laterVotes(pr, reviews, run) };
}

export async function pullState(repository: string, token: string, number: number) {
  const pr = await githubRest(token, AbortSignal.timeout(30000), `/repos/${repository}`)<Pick<Pull, "state" | "merged">>("GET", `/pulls/${number}`);
  return pr.merged ? "merged" : pr.state === "open" ? "open" : "closed";
}
