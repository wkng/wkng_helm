import { githubRest } from "./github.ts";
import { approvedDocs } from "./git.ts";
import { createGitHub } from "./github.ts";
import type { PullRequests, SpecPr } from "./ting.ts";

const TICKET_PULLS = "This is the spec PR. Each reviewed ticket gets its own PR into this branch. Merge this PR when every ticket is in.";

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
      "", spec.strategy === "stacked" ? TICKET_PULLS : "Reviewed tickets will be added to this branch. Mark ready for review when the spec is complete."].join("\n"),
  });
}

/** Open the draft spec PR that ticket PRs merge into. GitHub needs one commit for a PR, so the branch starts with an empty one. */
export async function openSpecPull(spec: { id: number; title: string; branch: string }, project: string, repository: string, base: string, token: string) {
  const { branch } = spec;
  if (!/^ting\/spec-[0-9a-f]+$/.test(branch) || branch === base) throw new Error("Expected a dedicated Ting spec branch.");
  const signal = AbortSignal.timeout(60000);
  const call = githubRest(token, signal, `/repos/${repository}`);
  const pulls = createGitHub(repository, token, signal);
  const tip = async (ref: string) => (await call<{ object: { sha: string } }>("GET", `/git/ref/heads/${ref}`)).object.sha;
  const open = await pulls.findOpenPullRequest(branch);
  if (open && open.base !== base) throw new Error(`Spec PR #${open.number} targets ${open.base}, expected ${base}.`);
  let anchor = open?.sha;
  if (!open && await pulls.branchExists(branch)) {
    // An earlier attempt can stop between creating the branch and opening the PR.
    const { files, ahead_by } = await call<{ files?: unknown[]; ahead_by: number }>("GET", `/compare/${base}...${branch}`);
    if (files?.length !== 0 || ahead_by !== 1) throw new Error(`${branch} has work but no open PR. Check it before starting tickets.`);
    anchor = await tip(branch);
  } else if (!open) {
    const parent = await tip(base);
    const { tree } = await call<{ tree: { sha: string } }>("GET", `/git/commits/${parent}`);
    const commit = await call<{ sha: string }>("POST", "/git/commits", { message: `Start S-${spec.id} · ${spec.title}`, tree: tree.sha, parents: [parent] });
    await call("POST", "/git/refs", { ref: `refs/heads/${branch}`, sha: commit.sha });
    anchor = commit.sha;
  }
  if (!anchor) throw new Error("Missing spec PR head.");
  const number = open?.number ?? await pulls.openPullRequest({ head: branch, base, title: `S-${spec.id} · ${spec.title}`, draft: true,
    body: `## Ting S-${spec.id}\n\n${TICKET_PULLS}` });
  return { spec: spec.id, project, repository, number, branch, base, anchor };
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
