import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import { toast } from "sonner";
import {
  experimental_useRpcKeyedQuery,
  experimental_useRpcMutation,
  experimental_useRpcQuery,
  experimental_usePluginId,
  experimental_useTabVisible,
  experimental_useEnvironment,
  experimental_BranchPicker as BranchPicker,
  type ExperimentalThreadTabProps,
} from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { GIT_PLUGIN_ID, gitContract, gitPatchKey, type ChangedFile, type DiffTarget } from "./git-contract";
import { AREA_LABELS, buildGroupedTree, filesInTreeOrder, groupByArea, type ChangeArea } from "./tree-model";
import { FileTree } from "./FileTree";
import { DiffSection } from "./DiffSection";
import { useTreeWidth } from "./use-tree-width";
import { nextChangeOffset } from "./change-navigation";
import { COMPARE_LABELS, useDiffOptions, type CompareMode, type DiffOptions } from "./diff-options";

/** Patches load for sections within this distance of the viewport. */
const PRELOAD_MARGIN = "1500px 0px";
/** How long a jump keeps its target pinned while sections above it load. */
const ANCHOR_HOLD_MS = 1500;
const TABBABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]';

export function CombinedDiffTab({ environment }: ExperimentalThreadTabProps) {
  if (!environment) return <Message>This thread has no environment, so there is no diff.</Message>;
  return <CombinedDiffTabBody environmentId={environment.id} />;
}

function CombinedDiffTabBody({ environmentId }: { environmentId: string }) {
  // bb keeps a closed panel's tab mounted; pause reads while it is hidden.
  const visible = experimental_useTabVisible();
  return <CombinedDiffForEnvironment environmentId={environmentId} active={visible} />;
}

/**
 * The diff target for the chosen mode. Branch modes compare with the merge
 * base branch bb's Diff tab uses. The last base seen for an environment is
 * remembered, so the file list can load without waiting for git status;
 * status then confirms or replaces it.
 */
function useDiffTarget(environmentId: string, enabled: boolean, mode: CompareMode) {
  const storageKey = `${experimental_usePluginId()}:base:${environmentId}`;
  const status = experimental_useRpcKeyedQuery({
    pluginId: GIT_PLUGIN_ID,
    contract: gitContract,
    method: "status",
    keys: [environmentId],
    enabled,
  });
  const row = status.data?.[environmentId];
  const base =
    row?.outcome === "available"
      ? (row.workspace.mergeBase?.mergeBaseBranch ?? row.workspace.branch.defaultBranch)
      : row
        ? undefined
        : (localStorage.getItem(storageKey) ?? undefined);
  useEffect(() => {
    if (row?.outcome === "available" && base) localStorage.setItem(storageKey, base);
  }, [row, base, storageKey]);
  const target = useMemo<DiffTarget | undefined>(() => {
    if (mode === "uncommitted") return { type: "uncommitted" };
    return base ? { type: mode, mergeBaseBranch: base } : undefined;
  }, [mode, base]);
  const problem =
    row && row.outcome !== "available"
      ? row.outcome === "unavailable"
        ? row.failure.message
        : row.message
      : status.error
        ? `Couldn't read git status (${status.error.code}).`
        : null;
  return { target, base, problem };
}

/**
 * Every read the combined diff starts with. The popup, the tab and the
 * prefetch share it, so a prefetch warms exactly the queries the view reads.
 */
export function useCombinedDiffData(environmentId: string, enabled: boolean, options: DiffOptions) {
  const { target, base, problem } = useDiffTarget(environmentId, enabled, options.mode);
  const placeholderTarget: DiffTarget = { type: "uncommitted" };
  const files = experimental_useRpcQuery({
    pluginId: GIT_PLUGIN_ID,
    contract: gitContract,
    method: "files",
    input: { environmentId, target: target ?? placeholderTarget, ignoreWhitespace: options.ignoreWhitespace },
    enabled: enabled && target !== undefined,
  });
  // In "all" mode the workspace's uncommitted list splits the combined list
  // into Changes / Untracked / Committed groups.
  const uncommitted = experimental_useRpcQuery({
    pluginId: GIT_PLUGIN_ID,
    contract: gitContract,
    method: "files",
    input: { environmentId, target: { type: "uncommitted" }, ignoreWhitespace: options.ignoreWhitespace },
    enabled: enabled && options.mode === "all",
  });
  const viewed = experimental_useRpcQuery({
    pluginId: GIT_PLUGIN_ID,
    contract: gitContract,
    method: "viewed",
    input: { environmentId, target: target ?? placeholderTarget },
    enabled: enabled && target !== undefined,
  });
  return { target, base, problem, files, uncommitted: options.mode === "all" ? uncommitted : null, viewed };
}

/** Files in the order the tree and the diff column show them. */
export function groupFiles(target: DiffTarget, files: ChangedFile[], uncommittedFiles: ChangedFile[] | null) {
  const local = target.type === "all" ? (uncommittedFiles ?? []) : target.type === "uncommitted" ? files : [];
  return groupByArea(files, new Map(local.map((file) => [file.path, file])));
}

type Chrome = {
  /** Shown at the start of the toolbar, e.g. the popup's thread title. */
  title?: ReactNode;
  /** Shown at the end of the toolbar, e.g. the popup's close button. */
  end?: ReactNode;
};

export function CombinedDiffForEnvironment({
  environmentId,
  active,
  chrome,
}: {
  environmentId: string;
  active: boolean;
  chrome?: Chrome;
}) {
  const pluginId = experimental_usePluginId();
  const [options, setOptions] = useDiffOptions();
  const { target, base, problem, files, uncommitted, viewed } = useCombinedDiffData(environmentId, active, options);
  const compare = (
    <CompareControls
      environmentId={environmentId}
      mode={options.mode}
      base={base ?? null}
      onMode={(mode) => setOptions({ mode })}
    />
  );
  const Message = ({ children }: { children: ReactNode }) => (
    <ChromeMessage chrome={chrome} compare={compare}>
      {children}
    </ChromeMessage>
  );

  if (problem) return <Message>{problem}</Message>;
  const readError = files.error ?? uncommitted?.error;
  if (readError) {
    return (
      <Message>
        Couldn't load changed files ({readError.code}).{" "}
        <button
          type="button"
          className="underline"
          onClick={() => void Promise.all([files.refetch(), uncommitted?.refetch()])}
        >
          Retry
        </button>
      </Message>
    );
  }
  const result = files.data;
  const local = uncommitted?.data;
  if (!target || !result || (uncommitted && !local)) return <Message>Loading changes…</Message>;
  if (result.outcome !== "available") {
    return <Message>{result.outcome === "unavailable" ? result.failure.message : result.message}</Message>;
  }
  if (local && local.outcome !== "available") {
    return <Message>{local.outcome === "unavailable" ? local.failure.message : local.message}</Message>;
  }
  if (result.files.length === 0) {
    return (
      <Message>
        {"mergeBaseBranch" in target ? `No changes against ${target.mergeBaseBranch}.` : "No uncommitted changes."}
      </Message>
    );
  }
  return (
    <CombinedDiffView
      // A new target or whitespace setting is a different diff: start fresh.
      key={`${JSON.stringify(target)}:${options.ignoreWhitespace}`}
      pluginId={pluginId}
      environmentId={environmentId}
      target={target}
      options={options}
      setOptions={setOptions}
      compare={compare}
      files={result.files}
      uncommittedFiles={local?.outcome === "available" ? local.files : null}
      truncated={result.truncated}
      shortstat={result.shortstat}
      initialPatches={result.initialPatches}
      viewedFiles={viewed.data?.files}
      chrome={chrome}
    />
  );
}

/** Which changes to show, and the branch to compare with. */
function CompareControls({
  environmentId,
  mode,
  base,
  onMode,
}: {
  environmentId: string;
  mode: CompareMode;
  base: string | null;
  onMode: (mode: CompareMode) => void;
}) {
  const environment = experimental_useEnvironment(environmentId).environment;
  const setMergeBase = experimental_useRpcMutation({
    pluginId: GIT_PLUGIN_ID,
    contract: gitContract,
    method: "setMergeBase",
  });
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      <select
        value={mode}
        onChange={(event) => onMode(event.target.value as CompareMode)}
        aria-label="Changes to show"
        data-testid="combined-diff-mode"
        className="h-6 rounded-md border border-border bg-background px-1.5 text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        {(Object.keys(COMPARE_LABELS) as CompareMode[]).map((value) => (
          <option key={value} value={value}>
            {COMPARE_LABELS[value]}
          </option>
        ))}
      </select>
      {mode !== "uncommitted" && (
        <BranchPicker
          hostId={environment?.hostId ?? null}
          projectId={environment?.projectId ?? null}
          value={base}
          label="vs"
          disabled={setMergeBase.isPending}
          onChange={(next) => {
            // bb's Diff tab compares with the same base, so both follow.
            setMergeBase
              .mutate({ environmentId, mergeBaseBranch: next })
              .then((result) => {
                if (!result.ok) toast.error(`Couldn't change the base branch: the environment is ${result.environmentStatus}.`);
              })
              .catch((error: unknown) => {
                toast.error("Couldn't change the base branch", {
                  description: error instanceof Error ? error.message : undefined,
                });
              });
          }}
        />
      )}
    </span>
  );
}

function CombinedDiffView({
  pluginId,
  environmentId,
  target,
  options,
  setOptions,
  compare,
  files,
  uncommittedFiles,
  truncated,
  shortstat,
  initialPatches,
  viewedFiles,
  chrome,
}: {
  pluginId: string;
  environmentId: string;
  target: DiffTarget;
  options: DiffOptions;
  setOptions: (patch: Partial<DiffOptions>) => void;
  compare: ReactNode;
  files: ChangedFile[];
  uncommittedFiles: ChangedFile[] | null;
  truncated: boolean;
  shortstat: string;
  initialPatches: { path: string; patch: string; truncated: boolean }[];
  viewedFiles: { path: string; revision: string }[] | undefined;
  chrome: Chrome | undefined;
}) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const [treeHidden, setTreeHidden] = useState(() => localStorage.getItem(`${pluginId}:tree-hidden`) === "1");
  const resize = useTreeWidth(`${pluginId}:tree-width`, root);
  const [nearPaths, setNearPaths] = useState<ReadonlySet<string>>(() => new Set());
  const [expandOverride, setExpandOverride] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [activePath, setActivePath] = useState<string | null>(null);
  const anchorRef = useRef<{ path: string; until: number } | null>(null);
  /**
   * While a jump's target is loading, sections that come near wait here: each
   * new key restarts the in-flight patch read, which kept the target blank.
   */
  const heldRef = useRef<{ target: string; paths: Set<string> } | null>(null);
  const addNear = useCallback((paths: Iterable<string>) => {
    setNearPaths((prev) => {
      const next = new Set(prev);
      for (const p of paths) next.add(p);
      return next.size === prev.size ? prev : next;
    });
  }, []);
  const releaseHeld = useCallback(() => {
    const held = heldRef.current;
    heldRef.current = null;
    if (held) addNear(held.paths);
  }, [addNear]);
  const onBodySettled = useCallback(
    (path: string) => {
      if (heldRef.current?.target === path) releaseHeld();
    },
    [releaseHeld],
  );

  const groups = useMemo(() => groupFiles(target, files, uncommittedFiles), [target, files, uncommittedFiles]);
  const ordered = useMemo(() => filesInTreeOrder(buildGroupedTree(groups)), [groups]);
  /** The group header to draw above a group's first file in the diff column. */
  const groupStarts = useMemo(
    () =>
      new Map<string, { area: ChangeArea; count: number }>(
        groups.map((g) => [filesInTreeOrder(buildGroupedTree([g]))[0]!.path, { area: g.area, count: g.entries.length }]),
      ),
    [groups],
  );
  const initialByPath = useMemo(() => new Map(initialPatches.map((p) => [p.path, p])), [initialPatches]);
  const viewedPaths = useMemo(() => {
    const revisionByPath = new Map(files.map((file) => [file.path, file.revision]));
    return new Set(
      (viewedFiles ?? []).filter((v) => revisionByPath.get(v.path) === v.revision).map((v) => v.path),
    );
  }, [files, viewedFiles]);

  const setHidden = (hidden: boolean) => {
    setTreeHidden(hidden);
    localStorage.setItem(`${pluginId}:tree-hidden`, hidden ? "1" : "0");
  };

  // Viewed marks, shared with bb's Diff tab through the Git plugin.
  const viewedInput = useMemo(() => ({ environmentId, target }), [environmentId, target]);
  const markViewed = experimental_useRpcMutation({
    pluginId: GIT_PLUGIN_ID,
    contract: gitContract,
    method: "markViewed",
    optimistic: (input, cache) =>
      cache.update("viewed", viewedInput, (current) => ({
        files: [...current.files.filter((f) => f.path !== input.path), { path: input.path, revision: input.revision }],
      })),
  });
  const clearViewed = experimental_useRpcMutation({
    pluginId: GIT_PLUGIN_ID,
    contract: gitContract,
    method: "clearViewed",
    optimistic: (input, cache) =>
      cache.update("viewed", viewedInput, (current) => ({
        files: current.files.filter((f) => f.path !== input.path),
      })),
  });
  const onToggleViewed = useCallback(
    (file: ChangedFile, nowViewed: boolean) => {
      // A viewed file collapses; un-viewing reopens it.
      setExpandOverride((prev) => {
        const next = new Map(prev);
        next.delete(file.path);
        return next;
      });
      const write = nowViewed
        ? markViewed.mutate({ environmentId, target, path: file.path, revision: file.revision })
        : clearViewed.mutate({ environmentId, target, path: file.path });
      write.catch((error: unknown) => {
        // The optimistic mark rolls back on its own; tell the user it didn't stick.
        toast.error("Couldn't update Viewed", {
          description: error instanceof Error ? error.message : undefined,
        });
      });
    },
    [clearViewed, environmentId, markViewed, target],
  );

  const isCollapsed = useCallback(
    (path: string) => {
      const override = expandOverride.get(path);
      return override === undefined ? viewedPaths.has(path) : !override;
    },
    [expandOverride, viewedPaths],
  );
  const onToggleCollapsed = useCallback(
    (path: string) => setExpandOverride((prev) => new Map(prev).set(path, isCollapsed(path))),
    [isCollapsed],
  );

  // Lazy sections: a section's patch loads once it comes near the viewport.
  useEffect(() => {
    if (!scroller) return;
    const observer = new IntersectionObserver(
      (records) => {
        const entering = records.filter((r) => r.isIntersecting).map((r) => (r.target as HTMLElement).dataset.path!);
        if (entering.length === 0) return;
        const held = heldRef.current;
        if (held) entering.forEach((p) => held.paths.add(p));
        else addNear(entering);
      },
      { root: scroller, rootMargin: PRELOAD_MARGIN },
    );
    scroller.querySelectorAll("section[data-path]").forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [scroller, ordered, addNear]);

  const sectionElement = useCallback(
    (path: string) => scroller?.querySelector<HTMLElement>(`section[data-path="${CSS.escape(path)}"]`) ?? null,
    [scroller],
  );

  const scrollToPath = useCallback(
    (path: string) => {
      const el = sectionElement(path);
      if (!scroller || !el) return;
      scroller.scrollTop = el.offsetTop;
    },
    [scroller, sectionElement],
  );

  // Scroll sync: the current file is the last section whose top has passed the viewport top.
  const updateActive = useCallback(() => {
    if (!scroller) return;
    const anchor = anchorRef.current;
    if (anchor && anchor.until > performance.now()) {
      scrollToPath(anchor.path);
      setActivePath(anchor.path);
      return;
    }
    const sections = scroller.querySelectorAll<HTMLElement>("section[data-path]");
    const top = scroller.scrollTop + 4;
    let lo = 0;
    let hi = sections.length - 1;
    let found = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (sections[mid]!.offsetTop <= top) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    setActivePath(sections[found]?.dataset.path ?? null);
  }, [scroller, scrollToPath]);

  useEffect(() => {
    if (!scroller) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(updateActive);
    };
    // A user scroll releases a jump's pinned target.
    const release = () => {
      anchorRef.current = null;
      releaseHeld();
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    scroller.addEventListener("wheel", release, { passive: true });
    scroller.addEventListener("touchstart", release, { passive: true });
    scroller.addEventListener("pointerdown", release, { passive: true });
    // Sections above a jump target change height as their patches load.
    const content = scroller.firstElementChild;
    const resizeObserver = new ResizeObserver(onScroll);
    if (content) resizeObserver.observe(content);
    updateActive();
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", onScroll);
      scroller.removeEventListener("wheel", release);
      scroller.removeEventListener("touchstart", release);
      scroller.removeEventListener("pointerdown", release);
      resizeObserver.disconnect();
    };
  }, [scroller, updateActive, releaseHeld]);

  const navigateToFile = useCallback(
    (path: string) => {
      setExpandOverride((prev) => (isCollapsed(path) ? new Map(prev).set(path, true) : prev));
      if (!nearPaths.has(path)) {
        releaseHeld();
        heldRef.current = { target: path, paths: new Set() };
        addNear([path]);
      }
      anchorRef.current = { path, until: performance.now() + ANCHOR_HOLD_MS };
      setActivePath(path);
      requestAnimationFrame(() => scrollToPath(path));
    },
    [isCollapsed, scrollToPath, nearPaths, releaseHeld, addNear],
  );

  // Tab between the tree and the current file. The browser's own order would
  // land on the first rendered file and scroll the diff away from the reader.
  const onTab = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const focused = document.activeElement;
    if (!root || !scroller || !(focused instanceof HTMLElement)) return;
    const activeToggle = activePath
      ? sectionElement(activePath)?.querySelector<HTMLElement>("[data-section-toggle]")
      : null;
    if (event.shiftKey) {
      if (focused !== activeToggle) return;
      const treeRow = root.querySelector<HTMLElement>('[role="tree"] [tabindex="0"]');
      if (!treeRow) return;
      event.preventDefault();
      treeRow.focus();
      return;
    }
    if (!activeToggle || scroller.contains(focused)) return;
    const tabbable = [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter(
      (el) => el.tabIndex >= 0 && el.getClientRects().length > 0,
    );
    const next = tabbable[tabbable.indexOf(focused) + 1];
    if (!next || !scroller.contains(next)) return;
    event.preventDefault();
    activeToggle.focus({ preventScroll: true });
  };

  /** Jumps to the next (or previous) file not marked Viewed, wrapping around. */
  const goToUnviewed = (direction: 1 | -1) => {
    const from = activePath ? ordered.findIndex((file) => file.path === activePath) : -1;
    for (let step = 1; step <= ordered.length; step++) {
      const file = ordered[(((from + direction * step) % ordered.length) + ordered.length) % ordered.length]!;
      if (!viewedPaths.has(file.path)) return navigateToFile(file.path);
    }
  };

  // F7 / Shift+F7: next / previous change across the whole combined diff.
  // N / Shift+N: next / previous file not marked Viewed.
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey) return onTab(event);
    const typing = event.target instanceof HTMLElement && event.target.closest("input, textarea, select, [contenteditable]");
    if ((event.key === "n" || event.key === "N") && !typing && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      goToUnviewed(event.shiftKey ? -1 : 1);
      return;
    }
    if (event.key !== "F7" || event.metaKey || event.ctrlKey || event.altKey || !scroller) return;
    event.preventDefault();
    anchorRef.current = null;
    const offset = nextChangeOffset(scroller, event.shiftKey ? -1 : 1);
    if (offset !== null) scroller.scrollTop = offset;
  };

  const viewedCount = ordered.filter((f) => viewedPaths.has(f.path)).length;

  return (
    <div
      ref={setRoot}
      className="flex h-full min-h-0 flex-col bg-background text-foreground"
      onKeyDown={onKeyDown}
      data-testid="combined-diff"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-2 py-1.5 text-xs">
        <button
          type="button"
          aria-pressed={!treeHidden}
          aria-label={treeHidden ? "Show file tree" : "Hide file tree"}
          title={treeHidden ? "Show file tree" : "Hide file tree"}
          data-testid="combined-diff-toggle-tree"
          onClick={() => setHidden(!treeHidden)}
          className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <Icon name="PanelLeft" aria-hidden className="size-4" />
        </button>
        {chrome?.title}
        {compare}
        <span className="flex min-w-0 flex-1 items-center gap-2 truncate text-muted-foreground">
          <Shortstat shortstat={shortstat} />
        </span>
        <ToggleButton
          pressed={options.ignoreWhitespace}
          onClick={() => setOptions({ ignoreWhitespace: !options.ignoreWhitespace })}
          title="Hide whitespace-only changes"
          testId="combined-diff-whitespace"
        >
          Hide whitespace
        </ToggleButton>
        <span role="group" aria-label="Diff layout" className="flex shrink-0 rounded-md border border-border p-px">
          {(["unified", "split"] as const).map((view) => (
            <ToggleButton
              key={view}
              pressed={options.view === view}
              onClick={() => setOptions({ view })}
              testId={`combined-diff-view-${view}`}
              bare
            >
              {view === "unified" ? "Unified" : "Split"}
            </ToggleButton>
          ))}
        </span>
        <button
          type="button"
          onClick={() => goToUnviewed(1)}
          disabled={viewedCount === ordered.length}
          title="Next file not marked Viewed (N, Shift+N for previous)"
          data-testid="combined-diff-next-unviewed"
          className="shrink-0 rounded-md px-1.5 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
        >
          Next unviewed
        </button>
        <ViewedProgress viewed={viewedCount} total={ordered.length} />
        {chrome?.end}
      </div>
      {truncated && (
        <div className="shrink-0 border-b border-border px-3 py-1.5 text-xs text-[color:var(--warning-text)]">
          bb's Git plugin truncated the file list; only the first {files.length} files are shown.
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        {!treeHidden && (
          <FileTree
            groups={groups}
            activePath={activePath}
            viewedPaths={viewedPaths}
            resize={resize}
            onNavigateFile={navigateToFile}
            onHide={() => setHidden(true)}
          />
        )}
        <div
          ref={setScroller}
          tabIndex={-1}
          className="relative min-h-0 min-w-0 flex-1 overflow-auto outline-none"
          data-testid="combined-diff-scroller"
        >
          <div className="relative">
            {ordered.map((file) => (
              <GroupedSection key={file.path} start={groupStarts.get(file.path)}>
                <DiffSection
                  file={file}
                  patchKey={gitPatchKey(environmentId, target, options.ignoreWhitespace, file)}
                  initialPatch={initialByPath.get(file.path)}
                  near={nearPaths.has(file.path)}
                  collapsed={isCollapsed(file.path)}
                  viewed={viewedPaths.has(file.path)}
                  active={activePath === file.path}
                  onToggleCollapsed={onToggleCollapsed}
                  onToggleViewed={onToggleViewed}
                  onBodySettled={onBodySettled}
                  view={options.view}
                  environmentId={environmentId}
                />
              </GroupedSection>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function ToggleButton({
  pressed,
  onClick,
  title,
  testId,
  bare,
  children,
}: {
  pressed: boolean;
  onClick: () => void;
  title?: string;
  testId: string;
  /** Inside a bordered group: no border of its own. */
  bare?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      title={title}
      data-testid={testId}
      className={cn(
        "shrink-0 rounded-[5px] px-1.5 py-0.5 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        !bare && "rounded-md border border-border",
        pressed ? "bg-accent text-foreground" : "text-muted-foreground",
      )}
    >
      {children}
    </button>
  );
}

function GroupedSection({ start, children }: { start: { area: ChangeArea; count: number } | undefined; children: ReactNode }) {
  if (!start) return children;
  return (
    <>
      <div className="border-b border-border bg-muted/40 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
        {AREA_LABELS[start.area]} <span className="tabular-nums">{start.count}</span>
      </div>
      {children}
    </>
  );
}

function Message({ children }: { children: ReactNode }) {
  return <div className="p-4 text-sm text-muted-foreground">{children}</div>;
}

/** A state message under the toolbar, so the compare controls stay reachable. */
function ChromeMessage({ chrome, compare, children }: { chrome: Chrome | undefined; compare: ReactNode; children: ReactNode }) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-2 py-1.5 text-xs">
        {chrome?.title}
        {compare}
        <span className="flex-1" />
        {chrome?.end}
      </div>
      <Message>{children}</Message>
    </div>
  );
}

const SHORTSTAT = /(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/;
const formatCount = new Intl.NumberFormat().format;

/** git's shortstat as "500 files  +21,205  −5,593", in bb's diff colours. */
function Shortstat({ shortstat }: { shortstat: string }) {
  const match = SHORTSTAT.exec(shortstat);
  if (!match) return <span className="truncate">{shortstat}</span>;
  const [, files, insertions = "0", deletions = "0"] = match;
  return (
    <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
      <span>{formatCount(Number(files))} files</span>
      <span style={{ color: "var(--diff-added)" }}>+{formatCount(Number(insertions))}</span>
      <span style={{ color: "var(--diff-removed)" }}>−{formatCount(Number(deletions))}</span>
    </span>
  );
}

function ViewedProgress({ viewed, total }: { viewed: number; total: number }) {
  return (
    <span className="flex shrink-0 items-center gap-2 tabular-nums text-muted-foreground" title={`${viewed} of ${total} files viewed`}>
      <span
        className="h-1 w-16 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-label="Files viewed"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={viewed}
      >
        <span
          className="block h-full rounded-full bg-[color:var(--diff-added)] transition-[width]"
          style={{ width: `${total === 0 ? 0 : (viewed / total) * 100}%` }}
        />
      </span>
      {viewed}/{total} viewed
    </span>
  );
}
