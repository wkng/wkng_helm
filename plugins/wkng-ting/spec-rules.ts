import { posix } from "node:path";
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

/** The name macOS would open: it ignores case and folds characters such as the long s and ß. */
export function foldPath(path: string) {
  return path.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, "").toUpperCase().toLowerCase().replaceAll("ς", "σ");
}

/** Repository paths that an instruction file at `from` loads with Claude Code's `@path` imports, folded. */
export function importedPaths(from: string, content: string) {
  return [...content.matchAll(/(?:^|[\s(])@((?:\\ |[^\s`])+)/g)].flatMap(match => {
    const name = match[1]!.replaceAll("\\ ", " ");
    return [name, name.split("#")[0]!].flatMap(path => [path, path.replace(/[.,;:!?)*_]+$/, "")]);
  }).filter(name => name && !/^[/~]/.test(name))
    .map(name => foldPath(posix.join(posix.dirname(from), name))).filter(path => path !== ".." && !path.startsWith("../"));
}

/**
 * Instructions, skills, commands, hooks, tools and settings a worktree supplies to its own agents.
 * shortcut: covers the providers bb ships, since bb does not say what a provider reads. Extend it when bb adds one.
 */
export function isAgentConfig(path: string) {
  return /(^|\/)(\.(claude|agents?|bb|codex|opencode|pi|omp|grok|cursor|gemini|hermes|fx)(\/|$)|(\.mcp\.json|\.cursorrules|\.?HERMES\.md|opencode\.jsonc?|(CLAUDE|AGENTS|GEMINI)(\.local|\.override)?\.md)$)/i.test(foldPath(path));
}

/** Settings that decide what a project's checks catch. shortcut: by common file names; add a tool's own when a project uses another one. */
export function isCheckConfig(path: string) {
  return /(^|\/)(\.github\/workflows|\.githooks|\.husky)\/|(^|\/)(biome\.jsonc?|\.?oxlintrc[^/]*|\.eslintrc[^/]*|(eslint|lint|vite|vitest|jest|playwright)\.config\.[^/]+|tsconfig[^/]*\.json|lefthook\.ya?ml|knip\.jsonc?|\.dependency-cruiser\.[^/]+|wkng-lint\.mjs|no-timed-wait\.grit|guard\.mjs|[^/]*(baseline|allowlist)\.json)$/i.test(path);
}

export function isTerraformState(path: string) {
  return /\.tfstate/i.test(path);
}
