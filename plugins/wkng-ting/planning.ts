import { ticketNumber } from "./local-board.ts";
import type { Draft } from "./drafts.ts";
import type { SpecState } from "./spec-store.ts";
import type { GitHubClient } from "./ting.ts";

export async function publishPlan(
  draft: Draft,
  spec: SpecState,
  { commit, files }: { commit: string; files: string[] },
  push: (commit: string, branch: string) => Promise<void>,
  github: GitHubClient,
): Promise<{ draft: Draft; spec: SpecState }> {
  const plan = draft.markdown!;
  await push(commit, spec.branch);
  let prNumber = spec.prNumber;
  if (prNumber === null) {
    // A previous attempt may have opened the PR before the store write failed.
    const existing = await github.findOpenPullRequest(spec.branch);
    if (existing && existing.base !== spec.base) throw new Error(`PR #${existing.number} targets ${existing.base}, expected ${spec.base}`);
    prNumber = existing?.number ?? await github.openPullRequest({
      head: spec.branch, base: spec.base, draft: true,
      title: draft.idea.split("\n")[0].slice(0, 120), body: `Ting spec: ${plan.directory}/${plan.slug}/spec.md`,
    });
  }

  const folder = `${plan.directory}/${plan.slug}/`;
  const tickets = files.filter(path => path.startsWith(folder))
    .map(path => ticketNumber(path.slice(folder.length))).filter(n => n !== null);
  const stage = !files.includes(folder + "spec.md") ? "grilling" : tickets.length ? "build" : "tickets";
  return {
    spec: { ...spec, prNumber, openingPr: false, expectedTip: commit },
    draft: { ...draft, stage, running: false, tickets, markdown: { ...plan, published: commit, error: null } },
  };
}

export async function dropPlan(spec: SpecState, ops: {
  findDraft(branch: string): Promise<number | null>;
  close(pr: number): Promise<void>;
  archive(threadId: string): Promise<void>;
  remove(environmentId: string): Promise<void>;
}, reason: "drop" | "merged" = "drop") {
  if (reason === "drop") {
    const number = spec.prNumber ?? (spec.openingPr ? await ops.findDraft(spec.branch) : null);
    if (number !== null) await ops.close(number);
  }
  await ops.archive(spec.specThreadId);
  await ops.remove(spec.environmentId);
}
