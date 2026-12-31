import { createHash } from "node:crypto";
import type { GithubComment } from "./backlog.ts";
import { createGitHub, githubRest, isTrusted } from "./github.ts";
import type { RunRecord } from "./run-record.ts";

export type Review = { id: number; body?: string | null; user: { id: number; login: string } | null; state: string; commit_id: string; submitted_at: string; author_association?: string };
type Pull = {
  number: number; state: string; merged: boolean; user: { id: number };
  base: { ref: string; sha?: string }; head: { ref: string; sha: string; repo: { full_name: string } | null };
};

type Vote = Pick<Review, "state" | "commit_id" | "author_association"> & { user: { id: number } | null };

/** What each person who can write to the repository last decided. Anyone can review a public repository, and that decides nothing. */
function lastVotes<T extends Vote>(author: number, reviews: T[]) {
  const last = new Map<number, T>();
  for (const r of reviews) {
    if (!r.user || r.user.id === author) continue;
    if (r.state === "DISMISSED" || r.state === "APPROVED") last.delete(r.user.id);
    if ((r.state === "CHANGES_REQUESTED" || r.state === "APPROVED") && isTrusted(r.author_association)) last.set(r.user.id, r);
  }
  return [...last.values()];
}

const votesOnHead = (pr: Pull, reviews: Vote[]) => lastVotes(pr.user.id, reviews.filter(r => r.commit_id === pr.head.sha)).map(r => r.state);

/** The status of a ticket that has a PR of its own. */
export function reviewStatus(pr: Pull, reviews: Vote[], run: Pick<RunRecord, "outcome" | "rounds">) {
  return pr.state === "open" && votesOnHead(pr, reviews).includes("CHANGES_REQUESTED") ? "Changes requested" : codeStatus(pr, reviews, run);
}

/** The same without the changes that people requested. On a PR that tickets share, those are about the PR. */
function codeStatus(pr: Pull, reviews: Vote[], run: Pick<RunRecord, "outcome" | "rounds">) {
  if (pr.merged) return "Merged";
  if (pr.state !== "open") return "Closed without merge";
  const votes = votesOnHead(pr, reviews);
  const last = run.rounds.at(-1);
  if (votes.includes("APPROVED")) return "Approved";
  if (last?.commit === pr.head.sha && last.pass === false) return "Changes requested";
  if (run.outcome?.kind === "approved" && run.outcome.commit === pr.head.sha ||
      run.outcome?.kind === "pass" && last?.pass && last.commit === pr.head.sha) return "Approved";
  return "In review";
}

type Call = ReturnType<typeof githubRest>;
async function allPages<T>(call: Call, path: string) {
  const found: T[] = [];
  for (let page = 1; ; page++) {
    const batch = await call<T[]>("GET", `${path}?per_page=100&page=${page}`);
    found.push(...batch);
    if (batch.length < 100) return found;
  }
}
const reviewsOf = (call: Call, number: number) => allPages<Review>(call, `/pulls/${number}/reviews`);

export async function inspectPull(repository: string, token: string, number: number, run: RunRecord) {
  const call = githubRest(token, AbortSignal.timeout(30000), `/repos/${repository}`);
  const pr = await call<Pull>("GET", `/pulls/${number}`);
  if (pr.number !== number || pr.head.repo?.full_name.toLowerCase() !== repository.toLowerCase() || !pr.head.sha)
    throw Error("Cannot verify the PR head repository.");
  const reviews = pr.state === "open" ? await reviewsOf(call, number) : [];
  return { pr, note: reviewStatus(pr, reviews, run), codeNote: codeStatus(pr, reviews, run), votes: lastVotes(pr.user.id, reviews) };
}

/** The reviews that still request changes: nobody withdrew them, or approved a newer commit since. */
async function openRequests(reviews: Review[], author: number, holds: (tip: string, commit: string) => Promise<boolean>) {
  const byPerson = new Map<number, Review[]>();
  for (const r of reviews) {
    if (!r.user || r.user.id === author) continue;
    if (r.state === "DISMISSED" || r.state === "APPROVED") byPerson.delete(r.user.id);
    if (r.state === "CHANGES_REQUESTED") byPerson.set(r.user.id, [...byPerson.get(r.user.id) ?? [], r]);
  }
  const requests = [...byPerson.values()].flat();
  if (!requests.length) return [];
  const approvals: Review[] = [];
  for (const a of lastVotes(author, reviews)) if (a.state === "APPROVED") approvals.push(a);
  // On the same commit the request wins.
  async function answered(r: Review) {
    for (const a of approvals) if (a.commit_id !== r.commit_id && Date.parse(a.submitted_at) >= Date.parse(r.submitted_at) && await holds(a.commit_id, r.commit_id)) return true;
    return false;
  }
  const open: Review[] = [];
  for (const r of requests) if (!await answered(r)) open.push(r);
  return open;
}

type LineComment = { id: number; pull_request_review_id: number | null; user: { login: string } | null; author_association?: string; body: string; path: string; line?: number | null; original_line?: number | null };
// shortcut: the end of a longer comment is left out, on the page too; link to GitHub there if that hides something.
const MAX_COMMENT = 10_000;
/** What the page shows is what an agent gets, so characters that no page shows are left out. */
const visible = (text: string) => text.replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu, c => c === "\n" || c === "\t" ? c : "").trim();

/** The open requests for changes on a PR, with what their authors wrote. Untrusted text. */
export async function changeRequests(repository: string, token: string, { number, head, author }: { number: number; head: string; author: number }) {
  const signal = AbortSignal.timeout(30000);
  const call = githubRest(token, signal, `/repos/${repository}`);
  const { contains } = createGitHub(repository, token, signal);
  const holds = async (tip: string, commit: string) => tip === commit || contains(tip, commit);
  const open = await openRequests(await reviewsOf(call, number), author, async (approved, requested) => await holds(approved, requested) && holds(head, approved));
  if (!open.length) return [];
  const lines = await allPages<LineComment>(call, `/pulls/${number}/comments`);
  function comment(id: string, by: Pick<LineComment, "user" | "author_association">, body: string, path: string | null, line: number | null): Omit<GithubComment, "ticket">[] {
    const full = visible(body);
    const text = full.length > MAX_COMMENT ? `${full.slice(0, MAX_COMMENT)}…` : full;
    if (!text) return [];
    return [{ key: createHash("sha1").update(JSON.stringify([id, text, path, line])).digest("hex"), author: by.user?.login ?? "ghost", text, path, line, trusted: isTrusted(by.author_association) }];
  }
  return open.map(r => ({ review: r.id, trusted: isTrusted(r.author_association), comments: [
    ...comment(`review ${r.id}`, r, r.body ?? "", null, null),
    ...lines.filter(c => c.pull_request_review_id === r.id).flatMap(c => comment(`line ${c.id}`, c, c.body, c.path, c.line ?? c.original_line ?? null)),
  ] }));
}

export async function pullState(repository: string, token: string, number: number) {
  const pr = await githubRest(token, AbortSignal.timeout(30000), `/repos/${repository}`)<Pick<Pull, "state" | "merged" | "head" | "base" | "user"> & { mergeable?: boolean | null; merged_at?: string | null }>("GET", `/pulls/${number}`);
  return { state: pr.merged ? "merged" as const : pr.state === "open" ? "open" as const : "closed" as const,
    head: pr.head.sha, branch: pr.head.ref, base: pr.base.ref, baseCommit: pr.base.sha, author: pr.user.id, mergedAt: pr.merged_at ?? null,
    /** Null while GitHub is still working it out. */
    conflict: typeof pr.mergeable === "boolean" ? !pr.mergeable : null };
}
