// How a ticket's run reads on the Ting page (designs B5 "Changes requested", B6 "Running ticket").
import { builderEffort } from "../effort.ts";
import { requestedChanges } from "../run-record.ts";
import type { PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { roleNames, type ModelChoice, type ModelSettings, type SpecRole } from "../model-choice.ts";
import type { rpcContract } from "../rpc";

export type Run = PluginRpcResult<(typeof rpcContract)["runs"]>[number];

/** Queued or running, and not cut off by a plugin reload. */
export const isActive = (r: Run | null | undefined) => !!r && r.phase !== "done" && !r.interrupted;

/** A spec's runs by board ticket id: `spec` null for a GitHub tracker (runs keyed by issue), else the markdown spec's slug. */
export function runsOnSpec(runs: readonly Run[], spec: string | null): Map<string, Run> {
  return new Map(runs.filter((r) => r.spec === spec).map((r) => [r.ticket, r]));
}

/** "6m", "45s", "2h": how long since `iso`. */
export function elapsed(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h`;
}

/** A running ticket's row note: "implementing · 6m", "review round 1 · 2m". Null once the run is over. */
export function runNote(r: Run, now = Date.now()): string | null {
  if (r.interrupted) return null;
  const last = r.rounds.at(-1);
  switch (r.phase) {
    case "queued":
      return "queued";
    case "implementing":
      return `implementing · ${elapsed(r.implementer?.startedAt ?? r.startedAt ?? r.queuedAt, now)}`;
    case "reviewing":
      return last ? `review round ${last.round} · ${elapsed(last.startedAt, now)}` : "reviewing";
    case "fixing":
      return `fixing round ${last?.round ?? 1} · ${elapsed(r.fixingSince ?? r.queuedAt, now)}`;
    case "publishing-wait": return "waiting to publish";
    case "reconciling": return "reconciling";
    case "pushing":
      return "opening PR";
    case "done":
      return null;
  }
}

/**
 * The effort of a run's implementer. `planned`: what the ticket or else its spec names now, or null. A run without a recorded
 * effort is waiting for its implementer, or is from before Ting kept it, when every ticket followed the setting.
 */
export function usedEffort(r: Run, planned: string | null, setting: string) {
  return r.effort ?? (r.implementer ? setting : planned ?? setting);
}

const effortFrom = { ticket: "", spec: ", from the spec", setting: ", from the setting", builder: ", kept from the last run" };

/** The ticket page's line on effort: what its next work uses, and what the last run used if that was something else. */
export function effortText(t: { effort: string | null; oldRun?: string | null }, chosen: ModelChoice | null, setting: ModelChoice, r: Run | null) {
  // A ticket that was sent back after this run starts with a new builder.
  const goesOn = r?.implementer && r.queuedAt !== t.oldRun ? r : undefined;
  const next = builderEffort(t.effort, chosen, setting, goesOn);
  const used = r && usedEffort(r, next.effort, setting.reasoningLevel);
  return next.effort + effortFrom[next.from] + (used && used !== next.effort ? ` · last run used ${used}` : "");
}

/** "claude-opus-5-6, high". A service tier only when it is not the usual one. */
export const modelText = ({ model, reasoningLevel, serviceTier }: ModelChoice) =>
  [model, reasoningLevel, ...(serviceTier && serviceTier !== "default" ? [serviceTier] : [])].join(", ");

/** A provider as bb has it now. `needsFullAccess`: it has no sandbox, so it can only work without limits. */
export type Provider = { id: string; name: string; needsFullAccess: boolean };

/** The choice that the picker returned. What the user confirmed counts only for the provider they confirmed it for. */
export const picked = (before: ModelChoice, { providerId, model, reasoningLevel, serviceTier }: Omit<ModelChoice, "fullAccess">): ModelChoice =>
  ({ providerId, model, reasoningLevel, ...(serviceTier && { serviceTier }), ...(before.fullAccess && before.providerId === providerId && { fullAccess: true as const }) });

/** The provider's name while the user still has to confirm that this role gets full access. */
export function unconfirmed(choice: ModelChoice | null, providers: Provider[]) {
  const provider = providers.find(p => p.id === choice?.providerId);
  return provider?.needsFullAccess && !choice!.fullAccess ? provider.name : null;
}

type Boss = PluginRpcResult<(typeof rpcContract)["boss"]>;

/** Who leads, builds and reviews a spec now. `boss`: what its thread works with. Without it, a spec that has a thread says nothing about its boss. */
export function modelsInUse(spec: Record<SpecRole, ModelChoice | null> & { thread: string | null }, settings: ModelSettings & { providers: Provider[] }, boss?: Boss) {
  const provider = (id: string) => settings.providers.find(p => p.id === id);
  const line = (role: SpecRole, id: string, choice: ModelChoice | null, full: boolean) =>
    `${roleNames[role]}: ${[provider(id)?.name ?? id, ...(choice ? [modelText(choice)] : []), ...(full ? ["Full access"] : [])].join(", ")}`;
  const chosen = (role: SpecRole, choice: ModelChoice) =>
    // A provider that has a sandbox by now uses it.
    line(role, choice.providerId, choice, !!choice.fullAccess && provider(choice.providerId)?.needsFullAccess !== false);
  const leads = spec.thread ? boss && [line("boss", boss.providerId, boss.choice, !!boss.choice?.fullAccess)]
    : [spec.boss ? chosen("boss", spec.boss) : `${roleNames.boss}: Claude Code, default model`];
  return [...leads ?? [], chosen("builder", spec.builder ?? settings.builder), chosen("reviewer", spec.reviewer ?? settings.reviewer)];
}

/** The model of each review, when they were not all the same. A review from before Ting kept it is left out. */
export function reviewModels(r: Run) {
  const started = r.rounds.flatMap(x => x.startedWith ? [{ round: x.round, choice: x.startedWith }] : []);
  const mixed = new Set(started.map(x => x.choice.providerId)).size > 1;
  const known = started.map(({ round, choice }) => ({ round, text: (mixed ? `${choice.providerId}, ` : "") + modelText(choice) }));
  return new Set(known.map(x => x.text)).size > 1 ? known.map(x => `Review ${x.round}: ${x.text}`) : [];
}

export type StepState = "done" | "active" | "todo" | "failed" | "findings";
export type Step = { label: string; state: StepState; aside: string | null };

/** The Run tab's four steps (design B6), from the record. */
export function runSteps(
  r: Run,
  reasoning: { implementer: string; reviewer: string },
  maxRounds: number,
  now = Date.now(),
): Step[] {
  const over = r.phase === "done" || r.interrupted;
  const failed = (!requestedChanges(r.outcome) && r.outcome?.kind === "fail") || r.outcome?.kind === "stopped" || r.interrupted;
  const implementing = r.phase === "implementing" || r.phase === "fixing" || r.phase === "reconciling";
  const reviewed = r.rounds.length > 0;
  const last = r.rounds.at(-1);

  const worktree: StepState = r.implementer ? "done" : over ? "failed" : r.phase === "queued" ? "todo" : "active";
  const implementer: StepState = implementing && !over ? "active" : reviewed || r.phase === "pushing" ? "done" : over && r.implementer ? "failed" : "todo";
  const reviewer: StepState =
    r.phase === "reviewing" && !over ? "active" : last?.pass ? "done" : over && requestedChanges(r.outcome) ? "findings" : over && reviewed && failed ? "failed" : reviewed ? "done" : "todo";
  const push: StepState = r.outcome?.kind === "pass" ? "done" : (r.phase === "pushing" || r.phase === "publishing-wait") && !over ? "active" : "todo";

  const implAside = r.phase === "fixing" && r.fixingSince ? `fixing · ${elapsed(r.fixingSince, now)}` : r.implementer && implementing && !over ? elapsed(r.implementer.startedAt, now) : null;
  const reviewAside = last && last.round > maxRounds ? `round ${last.round}` : last && r.rounds.some(x => x.pass && x !== last) ? `integration review · round ${last.round}` : last ? `round ${last.round} of ${maxRounds}` : `up to ${maxRounds} rounds`;
  return [
    { label: "Worktree base", state: worktree, aside: r.baseCommit?.slice(0, 7) ?? null },
    { label: ["Implementer", r.implementer?.startedWith?.model, reasoning.implementer].filter(Boolean).join(" · "), state: implementer, aside: implAside },
    { label: ["Reviewer", last?.startedWith?.model, last?.startedWith?.reasoningLevel ?? reasoning.reviewer, "read only"].filter(Boolean).join(" · "), state: reviewer, aside: reviewAside },
    { label: "Push branch and open PR", state: push, aside: r.phase === "publishing-wait" ? "waiting to publish" : r.outcome?.kind === "pass" ? `PR #${r.outcome.pr}` : null },
  ];
}

/**
 * The Review tab's banner (design B5): a title, and for a failed run what that left behind.
 * Null while nothing is decided.
 * `pr` is the ticket's PR as GitHub has it now; the record only knows the PR the run opened.
 */
export function reviewSummary(
  r: Run,
  maxRounds: number,
  pr: { number: number; state: "open" | "merged" | "closed" } | null,
  done = false,
): { tone: "fail" | "pass" | "quiet" | "findings"; title: string; detail?: string } | null {
  // A GitHub run labels its issue (in-progress, needs-human); a markdown run leaves its ticket alone.
  const github = r.spec === null;
  if (r.interrupted) return { tone: "quiet", title: `The run stopped when the plugin reloaded.${github ? " Ting takes its in-progress label off within a minute." : ""}` };
  const o = r.outcome;
  if (!o) return null;
  if (o.kind === "approved") return { tone: "pass", title: `Approved · ${o.commit.slice(0, 8)}`, detail: pr ? "Ting reviewed this commit and pushed nothing." : "Not published yet. Re-review to publish it." };
  if (o.kind === "pass") {
    const now = pr?.number === o.pr ? pr.state : null;
    const after = now === "merged" ? "was merged" : now === "closed" ? "was closed without merging" : now === "open" ? "is open for you" : "was opened";
    return { tone: "pass", title: `Approved in round ${r.rounds.length}. PR #${o.pr} ${after}.` };
  }
  if (done) return { tone: "pass", title: "Ticket marked done", detail: "Earlier review results are shown below." };
  if (!r.resolvedAt && requestedChanges(o)) {
    return { tone: "findings", title: "Changes requested",
      detail: o.kind === "changes" && o.reason ? o.reason : o.kind === "changes" && o.updated
        ? "The implementer made follow-up commits. Review the changes in the thread."
        : "Continue in the implementation thread to address the findings." };
  }
  const shared = r.spec?.startsWith("S-");
  if (shared && o.kind === "fail" && /BB request timed out/i.test(o.reason)) {
    return { tone: "quiet", title: "Ting lost contact with bb.",
      detail: "Check the worker thread and the Code tab before retrying. The worker may have continued." };
  }
  if (shared && o.kind === "stopped") return { tone: "quiet", title: "The run was stopped." };
  if (o.kind === "stopped") return { tone: "quiet", title: "The run was stopped. Nothing was pushed." };
  if (r.resolvedAt) return { tone: "quiet", title: "Marked resolved: the work landed outside this run." };
  if (o.kind !== "fail") return null;
  return {
    tone: "fail",
    title: `Run interrupted · ${o.reason}`,
    detail: shared ? "Check the Code tab for published changes." : github ? "Nothing was pushed. The issue is labelled needs-human." : "Nothing was pushed.",
  };
}

/** The Latest section's live last line (design B6): "running npm test · 14 passed so far", or null between commands. */
export function liveCommand(r: Run): string | null {
  // The last one started; with several running, a test run is the one worth showing.
  const running = r.latest?.commands ?? [];
  const c = [...running].reverse().find((x) => x.test) ?? running.at(-1);
  if (!c) return null;
  return c.test && c.passed > 0 ? `running ${c.text} · ${c.passed} passed so far` : `running ${c.text}`;
}
