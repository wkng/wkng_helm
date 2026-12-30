import { useEffect, useMemo, useState } from "react";
import { experimental_useRpcKeyedQuery, type ExperimentalThreadHeaderRowProps } from "@get-bb/plugin-sdk/app";
import { GIT_PLUGIN_ID, gitContract, gitPatchKey } from "./git-contract";
import { buildGroupedTree, filesInTreeOrder } from "./tree-model";
import { useCombinedDiffData } from "./CombinedDiff";
import { useDiffOptions } from "../shared/diff/diff-options";
import { groupFiles } from "../shared/diff/git-changes";

/** Patches warmed for the top of the diff, so opening it shows code at once. */
const PREFETCH_PATCHES = 8;

/**
 * Renders nothing. When a thread opens, reads its combined diff once so the
 * popup or tab opens from cache, then lets go so later file changes don't
 * keep re-running git for a diff nobody has opened. Opening the view
 * refreshes whatever the cache holds.
 */
export function CombinedDiffPrefetch({ environment }: Pick<ExperimentalThreadHeaderRowProps, "environment">) {
  const [doneFor, setDoneFor] = useState<string | null>(null);
  if (!environment || doneFor === environment.id) return null;
  return (
    <PrefetchEnvironment
      key={environment.id}
      environmentId={environment.id}
      onDone={() => setDoneFor(environment.id)}
    />
  );
}

function PrefetchEnvironment({ environmentId, onDone }: { environmentId: string; onDone: () => void }) {
  const [options] = useDiffOptions();
  const { target, problem, files, uncommitted, viewed } = useCombinedDiffData(environmentId, true, options);
  const list = files.data?.outcome === "available" ? files.data : undefined;
  const local = uncommitted?.data?.outcome === "available" ? uncommitted.data.files : null;
  const listsReady = list !== undefined && (uncommitted === null || local !== null);

  const patchKeys = useMemo(() => {
    if (!target || !list || !listsReady) return [];
    const initial = new Set(list.initialPatches.map((p) => p.path));
    return filesInTreeOrder(buildGroupedTree(groupFiles(target, list.files, local)))
      .filter((file) => file.loadMode === "auto" && !file.binary && !initial.has(file.path))
      .slice(0, PREFETCH_PATCHES)
      .map((file) => gitPatchKey(environmentId, target, options.ignoreWhitespace, file));
  }, [environmentId, target, list, local, listsReady, options.ignoreWhitespace]);
  const patches = experimental_useRpcKeyedQuery({
    pluginId: GIT_PLUGIN_ID,
    contract: gitContract,
    method: "patches",
    keys: patchKeys,
    enabled: patchKeys.length > 0,
  });

  const listsSettled =
    (files.data !== undefined || files.error !== null) &&
    (uncommitted === null || uncommitted.data !== undefined || uncommitted.error !== null) &&
    (viewed.data !== undefined || viewed.error !== null);
  const patchesSettled =
    patches.error !== null || patchKeys.every((key) => patches.data?.[key] !== undefined);
  const settled = problem !== null || (listsSettled && patchesSettled);
  useEffect(() => {
    if (settled) onDone();
  }, [settled, onDone]);
  return null;
}
