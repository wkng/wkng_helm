import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import {
  experimental_useRpcKeyedQuery,
  experimental_useRpcMutation,
  experimental_usePluginId,
  experimental_useTabVisible,
  experimental_useEnvironment,
  experimental_BranchPicker as BranchPicker,
  type ExperimentalThreadTabProps,
} from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { GIT_PLUGIN_ID, gitContract, gitPatchKey, type ChangedFile, type DiffTarget } from "./git-contract";
import { buildGroupedTree, filesInTreeOrder, firstFile } from "./tree-model";
import { FileTree } from "./FileTree";
import { DiffSection } from "./DiffSection";
import { useTreeWidth } from "./use-tree-width";
import { COMPARE_LABELS, useDiffOptions, type CompareMode, type DiffOptions } from "../shared/diff/diff-options";
import { diffTarget, groupFiles, useGitChanges, useGitViewed, viewedIn } from "../shared/diff/git-changes";
import { useDiffReview } from "../shared/diff/use-diff-review";

const STICKY_HEADER_PX = 34;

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
  const target = useMemo(() => diffTarget(mode, base), [mode, base]);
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
  const { files, uncommitted, viewed } = useGitChanges(gitContract, environmentId, target, options, enabled);
  return { target, base, problem, files, uncommitted, viewed };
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
  const [treeHidden, setTreeHidden] = useState(() => localStorage.getItem(`${pluginId}:tree-hidden`) === "1");
  const groups = useMemo(() => groupFiles(target, files, uncommittedFiles), [target, files, uncommittedFiles]);
  const roots = useMemo(() => buildGroupedTree(groups), [groups]);
  const ordered = useMemo(() => filesInTreeOrder(roots), [roots]);
  const groupStarts = useMemo(() => new Map(roots.map((root) => [firstFile(root)?.path, root])), [roots]);
  const initialByPath = useMemo(() => new Map(initialPatches.map((p) => [p.path, p])), [initialPatches]);
  const viewedPaths = useMemo(() => viewedIn(files, viewedFiles), [files, viewedFiles]);
  const setViewed = useGitViewed(gitContract, environmentId, target);
  const review = useDiffReview({ ordered, viewedIds: viewedPaths, setViewed, headerPx: STICKY_HEADER_PX });
  const { activeId: activePath, viewedCount, isCollapsed, navigateToFile, goToUnviewed } = review;
  const resize = useTreeWidth(`${pluginId}:tree-width`, review.root);

  const setHidden = (hidden: boolean) => {
    setTreeHidden(hidden);
    localStorage.setItem(`${pluginId}:tree-hidden`, hidden ? "1" : "0");
  };

  return (
    <div
      ref={review.setRoot}
      className="flex h-full min-h-0 flex-col bg-background text-foreground"
      onKeyDown={review.onKeyDown}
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
      {truncated ? (
        <div className="shrink-0 border-b border-border px-3 py-1.5 text-xs text-[color:var(--warning-text)]">
          bb's Git plugin truncated the file list; only the first {files.length} files are shown.
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1">
        {!treeHidden && (
          <FileTree
            groups={groups}
            roots={roots}
            activePath={activePath}
            viewedPaths={viewedPaths}
            resize={resize}
            onNavigateFile={navigateToFile}
            onHide={() => setHidden(true)}
          />
        )}
        <div
          ref={review.setScroller}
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
                  near={review.nearIds.has(file.path)}
                  collapsed={isCollapsed(file.path)}
                  viewed={viewedPaths.has(file.path)}
                  active={activePath === file.path}
                  onToggleCollapsed={review.onToggleCollapsed}
                  onToggleViewed={review.onToggleViewed}
                  onBodySettled={review.onBodySettled}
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

function GroupedSection({ start, children }: { start: { name: string; fileCount: number } | undefined; children: ReactNode }) {
  if (!start) return children;
  return (
    <>
      <div className="border-b border-border bg-muted/40 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
        {start.name} <span className="tabular-nums">{start.fileCount}</span>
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
          className="block h-full rounded-full bg-[color:var(--diff-added)] transition-[translate] duration-150 ease-out motion-reduce:transition-none"
          style={{ translate: `${total === 0 ? -100 : (viewed / total) * 100 - 100}%` }}
        />
      </span>
      {viewed}/{total} viewed
    </span>
  );
}
