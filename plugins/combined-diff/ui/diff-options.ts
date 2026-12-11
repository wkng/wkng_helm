import { useCallback, useSyncExternalStore } from "react";
import { z } from "zod";
import { experimental_usePluginId } from "@get-bb/plugin-sdk/app";

const optionsSchema = z.object({
  /** Which changes to show; the base branch comes from git status. */
  mode: z.enum(["all", "branch_committed", "uncommitted"]),
  ignoreWhitespace: z.boolean(),
  view: z.enum(["unified", "split"]),
});
export type DiffOptions = z.infer<typeof optionsSchema>;
export type CompareMode = DiffOptions["mode"];

const DEFAULTS: DiffOptions = { mode: "all", ignoreWhitespace: false, view: "unified" };

export const COMPARE_LABELS: Record<CompareMode, string> = {
  all: "All changes",
  branch_committed: "Committed",
  uncommitted: "Uncommitted",
};

// One store per page: the tab, the popup and the prefetch must agree on the
// options, or the prefetch warms reads the view never makes.
const listeners = new Set<() => void>();
const cache = new Map<string, { raw: string | null; value: DiffOptions }>();

function read(key: string): DiffOptions {
  const raw = localStorage.getItem(key);
  const cached = cache.get(key);
  if (cached && cached.raw === raw) return cached.value;
  let value = DEFAULTS;
  if (raw !== null) {
    try {
      // Stored by an older version or edited by hand: start from defaults.
      value = optionsSchema.catch(DEFAULTS).parse(JSON.parse(raw));
    } catch {
      value = DEFAULTS;
    }
  }
  cache.set(key, { raw, value });
  return value;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export function useDiffOptions(): [DiffOptions, (patch: Partial<DiffOptions>) => void] {
  const key = `${experimental_usePluginId()}:options`;
  const options = useSyncExternalStore(subscribe, () => read(key));
  const update = useCallback(
    (patch: Partial<DiffOptions>) => {
      localStorage.setItem(key, JSON.stringify({ ...read(key), ...patch }));
      listeners.forEach((listener) => listener());
    },
    [key],
  );
  return [options, update];
}
