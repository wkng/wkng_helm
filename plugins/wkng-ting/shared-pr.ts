import { githubRest } from "./github.ts";
import { approvedDocs } from "./git.ts";
import type { PullRequests, SpecPr } from "./ting.ts";

export async function openPlanningDraft(
  spec: Pick<SpecPr, "branch" | "base" | "title"> & { id: number; strategy?: string }, path: string, commit: string, baseTip: string,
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
      "", spec.strategy === "stacked" ? "This is the bottom PR. Each reviewed ticket gets its own PR above it." : "Reviewed tickets will be added to this branch. Mark ready for review when the spec is complete."].join("\n"),
  });
}

export async function readSpecPull(spec: number, project: string, repository: string, base: string, url: string, token: string) {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)\/?$/i.exec(url.trim());
  if (!match || match[1]!.toLowerCase() !== repository.toLowerCase() || !Number.isSafeInteger(Number(match[2])))
    throw new Error(`Enter a GitHub pull request URL for ${repository}.`);
  const number = Number(match[2]);
  const call = githubRest(token, AbortSignal.timeout(30000), `/repos/${repository}`);
  const pr = await call<{ state: string; base: { ref: string }; head: { ref: string; sha: string; repo: { full_name: string } | null } }>(
    "GET", `/pulls/${number}`);
  if (pr.state !== "open" || pr.base.ref !== base || pr.head.repo?.full_name.toLowerCase() !== repository.toLowerCase())
    throw new Error(`Choose an open PR within ${repository} targeting ${base}.`);
  const { ref: branch, sha: anchor } = pr.head;
  if (branch === base || /^(main|master)$/i.test(branch) || !/^[\w][\w./-]*$/.test(branch) || branch.includes("..") || !/^[a-f0-9]{40}$/.test(anchor))
    throw new Error("Choose a supported, non-protected PR branch.");
  return { spec, project, repository, number, branch, base, anchor };
}
