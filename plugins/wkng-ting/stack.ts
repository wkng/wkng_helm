import { githubRest } from "./github.ts";
import type { createBacklog } from "./backlog.ts";
import type { PullRequests } from "./ting.ts";

type Plan = NonNullable<ReturnType<ReturnType<typeof createBacklog>["stackPlan"]>>;
type Pull = {
  state: string; merged: boolean; base: { ref: string };
  head: { ref: string; sha: string; repo: { full_name: string } | null };
};
type Stack = { number: number; open: boolean; base: { ref: string }; pull_requests: { number: number; state: string }[] };
type Parent = { base: string; parentTip: string | null };
export type Publication = Parent & { tip: string; body: string };

export function ticketStack(plan: Plan, repository: string, token: string, remember: (publication: Publication) => void) {
  function api(signal: AbortSignal) {
    return githubRest(token, AbortSignal.any([signal, AbortSignal.timeout(30000)]), `/repos/${repository}`, "2026-03-10");
  }

  // Read live refs again after review. Merging a prefix retargets the remaining layers.
  // A layer merged into the open layer below it is part of that layer now.
  async function parent(signal: AbortSignal) {
    const call = api(signal);
    const numbers: number[] = [];
    let base = plan.trunk;
    let parentTip: string | null = null;
    let anchor: string | undefined;
    for (const layer of plan.layers) {
      const pr = await call<Pull>("GET", `/pulls/${layer.number}`);
      if (pr.merged && (!numbers.length || pr.base.ref === base)) continue;
      if (layer.approvedHead && layer.approvedHead !== pr.head.sha)
        throw new Error(`Stack PR #${layer.number} changed since approval. Sync status before continuing.`);
      if (pr.state !== "open" || pr.head.ref !== layer.branch || pr.base.ref !== base ||
          pr.head.repo?.full_name.toLowerCase() !== repository.toLowerCase() || !pr.head.sha)
        throw new Error(`Stack PR #${layer.number} closed or changed. Check the stack before continuing.`);
      if (parentTip) {
        const comparison = await call<{ status: string }>("GET", `/compare/${parentTip}...${pr.head.sha}`);
        if (comparison.status !== "ahead") throw new Error(`Rebase the stack through #${layer.number} before continuing.`);
      }
      numbers.push(layer.number);
      base = layer.branch;
      parentTip = pr.head.sha;
      anchor ??= layer.anchor;
    }
    return { base, parentTip, numbers, anchor };
  }

  async function verify(expected: Parent, signal: AbortSignal) {
    const actual = await parent(signal);
    if (actual.base !== expected.base || actual.parentTip !== expected.parentTip)
      throw new Error("Stack moved during review. Check the parent PR before retrying.");
    return actual.numbers;
  }

  async function register(numbers: number[], pr: number, signal: AbortSignal) {
    if (!numbers.length) return;
    const call = api(signal);
    const stacks = await call<Stack[]>("GET", `/stacks?pull_request=${numbers.at(-1)}`);
    const current = stacks.find(s => s.open);
    if (!current) {
      await call("POST", "/stacks", { pull_requests: [...numbers, pr] });
      return;
    }
    const open = current.pull_requests.filter(p => p.state === "open").map(p => p.number);
    if (current.base.ref !== plan.trunk || numbers.some((n, i) => open[i] !== n))
      throw new Error("The GitHub stack no longer matches this spec.");
    if (open.length === numbers.length + 1 && open.at(-1) === pr) return;
    if (open.length !== numbers.length) throw new Error("Another PR was added to the stack.");
    await call("POST", `/stacks/${current.number}/add`, { pull_requests: [pr] });
  }

  async function publish(pulls: PullRequests, title: string, saved: Publication, signal: AbortSignal) {
    const numbers = await verify(saved, signal);
    const ref = await api(signal)<{ object: { sha: string } }>("GET", `/git/ref/heads/${plan.branch}`);
    if (ref.object.sha !== saved.tip) throw new Error("The reviewed ticket branch moved. Check it before retrying.");
    const existing = await pulls.findOpenPullRequest(plan.branch);
    if (existing && (existing.sha !== saved.tip || existing.base !== saved.base))
      throw new Error("Existing ticket PR has a different base or head.");
    const pr = existing?.number ?? await pulls.openPullRequest({
      head: plan.branch, base: saved.base, title, body: saved.body, draft: true,
    });
    try {
      await register(numbers, pr, signal);
    } catch (error) {
      throw new Error(`PR #${pr} created. Retry stack registration. ${String(error)}`);
    }
    return pr;
  }
  return { parent, verify, remember, publish, saved: plan.saved };
}
