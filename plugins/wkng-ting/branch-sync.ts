// A markdown tracker's base branch in the project's checkout against the same branch on GitHub. Ting
// reads tickets and takes code from GitHub only, so what the checkout has and GitHub lacks is said
// out loud, and blocks Implement, rather than silently left out of a run.
import { PROTECTED_BRANCHES } from "./ting.ts";

export type BranchSync = {
  branch: string;
  /** `owner/name` on GitHub. */
  repository: string;
  /** The tracker folder, for the uncommitted-files reason. */
  directory: string;
  /** GitHub has `branch`. */
  onGitHub: boolean;
  /** The checkout's commit for `branch`; null when the checkout has no such branch. */
  tip: string | null;
  /** Commits the checkout has on `branch` and GitHub lacks. */
  ahead: number;
  /** GitHub's `branch` has commits the checkout lacks. */
  behind: boolean;
  /** Changed or new files under `directory`, while `branch` is checked out. */
  uncommitted: number;
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Why Implement can't run now, one line each; empty when GitHub has everything the checkout has. */
export function syncReasons(s: BranchSync): string[] {
  const reasons: string[] = [];
  if (!s.onGitHub) reasons.push(`${s.branch} is not on GitHub (${s.repository}). Push it to run tickets.`);
  else if (s.ahead > 0) reasons.push(`This checkout's ${s.branch} is ${plural(s.ahead, "commit")} ahead of GitHub. Push it to run tickets.`);
  if (s.uncommitted > 0) {
    reasons.push(`${plural(s.uncommitted, "ticket or spec file")} under ${s.directory} ${s.uncommitted === 1 ? "has" : "have"} uncommitted changes. Commit and push them to run tickets.`);
  }
  return reasons;
}

/** Push would bring GitHub up to date: the branch is missing there, or the checkout is ahead. */
export const pushable = (s: BranchSync) => s.tip !== null && (!s.onGitHub || s.ahead > 0);

/** Why Push refuses, or null when it may push the checkout's tip. It never force-pushes. */
export function pushRefusal(s: BranchSync): string | null {
  if (PROTECTED_BRANCHES.includes(s.branch)) return `Ting never pushes ${s.branch}. Push it yourself.`;
  if (s.tip === null) return `This checkout has no branch ${s.branch}.`;
  if (s.behind) return `GitHub's ${s.branch} has commits this checkout lacks. Pull them first: Ting never force-pushes.`;
  if (!pushable(s)) return `GitHub already has every commit on ${s.branch}.`;
  return null;
}
