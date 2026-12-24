import type { SpecKey } from "./spec-store.ts";

export function specBase(chosen: string | null, trackerBase: string, repoDefault: string) {
  return chosen?.trim() || trackerBase.trim() || repoDefault;
}

export function canStartRun(candidate: SpecKey, active: readonly SpecKey[]) {
  return !active.some(run => run.project === candidate.project && run.spec === candidate.spec);
}

export function canMerge(expected: string | null, remoteTip: string | null) {
  return !!expected && expected === remoteTip;
}

export function specAction(pr: "open" | "merged" | "closed") {
  switch (pr) {
    case "open": return "continue";
    case "merged": return "archive-and-delete-worktree";
    case "closed": return "keep-until-drop";
  }
}

/** Instructions, skills, commands, hooks, tools and settings a worktree supplies to its own agents. */
export function isAgentConfig(path: string) {
  return /(^|\/)(\.(claude|agents|bb)(\/|$)|(\.mcp\.json|(CLAUDE|AGENTS)(\.local|\.override)?\.md)$)/i.test(path);
}

export function isTerraformState(path: string) {
  return /\.tfstate/i.test(path);
}
