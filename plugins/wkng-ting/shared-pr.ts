import { approvedDocs } from "./git.ts";
import type { PullRequests, SpecPr } from "./ting.ts";

export async function openPlanningDraft(
  spec: Pick<SpecPr, "branch" | "base" | "title"> & { id: number }, path: string, commit: string, baseTip: string,
  pulls: PullRequests, push: (expected: string) => Promise<void>, remoteTip: () => Promise<string>,
) {
  if (!/^ting\/spec-[0-9a-f]+$/.test(spec.branch) || spec.branch === spec.base)
    throw new Error("Expected a dedicated Ting spec branch.");
  const files = await approvedDocs(path, commit, baseTip);
  const open = await pulls.findOpenPullRequest(spec.branch);
  if (open) {
    if (open.base !== spec.base || open.sha !== commit)
      throw new Error("The existing spec PR has a different base or head. Review it before continuing.");
    return open.number;
  }
  if (await pulls.branchExists(spec.branch)) {
    // A previous attempt can have pushed successfully before GitHub accepted the draft.
    if (await remoteTip() !== commit) throw new Error("The remote spec branch has moved. Nothing was pushed.");
  } else {
    await push("0".repeat(commit.length));
  }
  return pulls.openPullRequest({
    head: spec.branch, base: spec.base, title: spec.title, draft: true,
    body: [`## Ting S-${spec.id}`, "Approved planning documents", ...files.map(f => "- `" + f + "`"),
      "", "Reviewed tickets will be added to this branch. Mark ready for review when the spec is complete."].join("\n"),
  });
}
