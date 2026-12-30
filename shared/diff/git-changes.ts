// Reads and marks from bb's Git plugin for one worktree's changes.
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { experimental_useRpcKeyedQuery, experimental_useRpcMutation, experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import type { CompareMode, DiffOptions } from "./diff-options";
import { GIT_PLUGIN_ID, type ChangedFile, type DiffTarget, type GitContract } from "./git-contract";
import { groupByArea } from "./tree-model";

/** `base` is a branch or a commit: the Git plugin accepts both. */
export function diffTarget(mode: CompareMode, base: string | undefined): DiffTarget | undefined {
  if (mode === "uncommitted") return { type: "uncommitted" };
  return base ? { type: mode, mergeBaseBranch: base } : undefined;
}

export function useGitChanges(
  contract: GitContract,
  environmentId: string,
  target: DiffTarget | undefined,
  options: DiffOptions,
  enabled: boolean,
) {
  const placeholderTarget: DiffTarget = { type: "uncommitted" };
  const files = experimental_useRpcQuery({
    pluginId: GIT_PLUGIN_ID,
    contract,
    method: "files",
    input: { environmentId, target: target ?? placeholderTarget, ignoreWhitespace: options.ignoreWhitespace },
    enabled: enabled && target !== undefined,
  });
  // In "all" mode the workspace's uncommitted list splits the combined list
  // into Changes / Untracked / Committed groups.
  const uncommitted = experimental_useRpcQuery({
    pluginId: GIT_PLUGIN_ID,
    contract,
    method: "files",
    input: { environmentId, target: { type: "uncommitted" }, ignoreWhitespace: options.ignoreWhitespace },
    enabled: enabled && options.mode === "all",
  });
  const viewed = experimental_useRpcQuery({
    pluginId: GIT_PLUGIN_ID,
    contract,
    method: "viewed",
    input: { environmentId, target: target ?? placeholderTarget },
    enabled: enabled && target !== undefined,
  });
  return { files, uncommitted: options.mode === "all" ? uncommitted : null, viewed };
}

/** Files in the order the tree and the diff column show them. */
export function groupFiles(target: DiffTarget, files: ChangedFile[], uncommittedFiles: ChangedFile[] | null) {
  const local = target.type === "all" ? (uncommittedFiles ?? []) : target.type === "uncommitted" ? files : [];
  return groupByArea(files, new Map(local.map((file) => [file.path, file])));
}

/** A mark counts only while the file still has the revision that was viewed. */
export function viewedIn(
  files: readonly { path: string; revision: string }[],
  marks: readonly { path: string; revision: string }[] | undefined,
): ReadonlySet<string> {
  const revisionByPath = new Map(files.map((file) => [file.path, file.revision]));
  return new Set((marks ?? []).filter((v) => revisionByPath.get(v.path) === v.revision).map((v) => v.path));
}

/** Viewed marks, shared with bb's Diff tab through the Git plugin. */
export function useGitViewed(contract: GitContract, environmentId: string, target: DiffTarget) {
  const viewedInput = useMemo(() => ({ environmentId, target }), [environmentId, target]);
  const markViewed = experimental_useRpcMutation({
    pluginId: GIT_PLUGIN_ID,
    contract,
    method: "markViewed",
    optimistic: (input, cache) =>
      cache.update("viewed", viewedInput, (current) => ({
        files: [...current.files.filter((f) => f.path !== input.path), { path: input.path, revision: input.revision }],
      })),
  });
  const clearViewed = experimental_useRpcMutation({
    pluginId: GIT_PLUGIN_ID,
    contract,
    method: "clearViewed",
    optimistic: (input, cache) =>
      cache.update("viewed", viewedInput, (current) => ({
        files: current.files.filter((f) => f.path !== input.path),
      })),
  });
  return useCallback(
    (file: ChangedFile, nowViewed: boolean) => {
      const write = nowViewed
        ? markViewed.mutate({ environmentId, target, path: file.path, revision: file.revision })
        : clearViewed.mutate({ environmentId, target, path: file.path });
      // The optimistic mark rolls back on its own; tell the user it didn't stick.
      write.catch(viewedFailed);
    },
    [clearViewed, environmentId, markViewed, target],
  );
}

export function viewedFailed(error: unknown) {
  toast.error("Couldn't update Viewed", { description: error instanceof Error ? error.message : undefined });
}

type Patch = { patch: string; truncated: boolean };
export type PatchState =
  | { state: "binary" | "too_large" | "loading" }
  | { state: "on_demand"; load: () => void }
  | { state: "ready"; patch: Patch }
  | { state: "unavailable"; message: string }
  | { state: "failed"; code: string; retry: () => void };

/** One file's patch, read when the calling section is drawn. */
export function useGitPatch(
  contract: GitContract,
  file: ChangedFile,
  patchKey: string,
  /** Patch the `files` read already returned for small files. */
  initialPatch: Patch | undefined,
  /** The section stopped waiting: a patch, a notice or an error is showing. */
  onSettled: (path: string) => void,
): PatchState {
  const [loadRequested, setLoadRequested] = useState(false);
  const wantsPatch = !initialPatch && !file.binary && (file.loadMode === "auto" || loadRequested);
  const { data, error, refetchKeys } = experimental_useRpcKeyedQuery({
    pluginId: GIT_PLUGIN_ID,
    contract,
    method: "patches",
    keys: wantsPatch ? [patchKey] : [],
    enabled: wantsPatch,
  });
  const settled = !wantsPatch || data?.[patchKey] !== undefined || error !== null;
  useEffect(() => {
    if (settled) onSettled(file.path);
  }, [settled, onSettled, file.path]);

  if (file.binary) return { state: "binary" };
  if (file.loadMode === "too_large") return { state: "too_large" };
  if (file.loadMode === "on_demand" && !initialPatch && !loadRequested) {
    return { state: "on_demand", load: () => setLoadRequested(true) };
  }
  const row = data?.[patchKey];
  const patch = initialPatch ?? (row?.outcome === "available" ? row.patch : undefined);
  if (patch) return { state: "ready", patch };
  if (row && row.outcome !== "available") {
    return { state: "unavailable", message: row.outcome === "unavailable" ? row.failure.message : row.message };
  }
  if (error) return { state: "failed", code: error.code, retry: () => void refetchKeys([patchKey]) };
  return { state: "loading" };
}
