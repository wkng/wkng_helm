import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { ChangedFile } from "./git-contract";
import { statusLabel, statusColor } from "./status";
import {
  allDirectoryKeys,
  buildGroupedTree,
  firstFile,
  filterEntries,
  flattenTree,
  parentRowIndex,
  type ChangeArea,
  type TreeDirectory,
  type TreeNode,
} from "./tree-model";
import type { useTreeWidth } from "./use-tree-width";

const INDENT_PX = 12;
const ROW_PAD_PX = 8;
// Rows have fixed heights so only the ones near the viewport need drawing.
const ROW_PX = 24;
const GROUP_ROW_PX = 28;
const LIST_PAD_PX = 4;
/** Rows drawn above and below the visible part of the list. */
const OVERSCAN_PX = 480;

const isGroupRow = (node: TreeNode<ChangedFile>) => node.key.startsWith("group:");

const countFiles = (roots: readonly TreeDirectory<ChangedFile>[]) =>
  roots.reduce((count, root) => count + root.fileCount, 0);

type Props = {
  groups: readonly { area: ChangeArea; entries: readonly ChangedFile[] }[];
  roots: readonly TreeDirectory<ChangedFile>[];
  activePath: string | null;
  viewedPaths: ReadonlySet<string>;
  resize: ReturnType<typeof useTreeWidth>;
  onNavigateFile: (path: string) => void;
  onHide: () => void;
};

export function FileTree({
  groups,
  roots: unfiltered,
  activePath,
  viewedPaths,
  resize,
  onNavigateFile,
  onHide,
}: Props) {
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [focusIndex, setFocusIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const roots = useMemo(() => {
    if (!query.trim()) return unfiltered;
    return buildGroupedTree(
      groups
        .map(({ area, entries }) => ({ area, entries: filterEntries(entries, query, statusLabel) }))
        .filter((group) => group.entries.length > 0),
    );
  }, [groups, query, unfiltered]);
  const total = countFiles(unfiltered);
  const shown = roots === unfiltered ? total : countFiles(roots);
  const { rows, positions } = useMemo(() => flattenTree(roots, collapsed), [roots, collapsed]);
  const activeKey = activePath ? `file:${activePath}` : null;
  const clampedFocus = Math.min(focusIndex, Math.max(0, rows.length - 1));

  /** Top offset of each row, plus the total height at the end. */
  const tops = useMemo(() => {
    const out = [LIST_PAD_PX];
    rows.forEach((row) => out.push(out.at(-1)! + (isGroupRow(row) ? GROUP_ROW_PX : ROW_PX)));
    return out;
  }, [rows]);
  const [viewport, setViewport] = useState({ top: 0, height: 0 });
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => setViewport({ top: list.scrollTop, height: list.clientHeight });
    measure();
    list.addEventListener("scroll", measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => {
      list.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, []);
  const firstRow = Math.max(0, upperBound(tops, viewport.top - OVERSCAN_PX) - 1);
  const lastRow = Math.min(rows.length - 1, upperBound(tops, viewport.top + viewport.height + OVERSCAN_PX));
  const drawn = useMemo(() => {
    const indexes = [];
    for (let i = firstRow; i <= lastRow; i++) indexes.push(i);
    // The roving-focus row is always drawn, so Tab and focus always find it.
    if (clampedFocus < firstRow || clampedFocus > lastRow) indexes.push(clampedFocus);
    return indexes.filter((i) => rows[i] !== undefined);
  }, [firstRow, lastRow, clampedFocus, rows]);

  /** Scrolls the list just enough to show row `index`. */
  const revealRow = useCallback(
    (index: number) => {
      const list = listRef.current;
      if (!list || index < 0 || index >= rows.length) return;
      const top = tops[index]!;
      const bottom = tops[index + 1]!;
      if (top < list.scrollTop) list.scrollTop = top - LIST_PAD_PX;
      else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight + LIST_PAD_PX;
    },
    [rows.length, tops],
  );

  // The tree follows the diff: the current file's row stays in view and is
  // where keyboard focus lands when Tab comes back to the tree.
  useEffect(() => {
    const index = activeKey ? rows.findIndex((row) => row.key === activeKey) : -1;
    if (index < 0) return;
    revealRow(index);
    if (!listRef.current?.contains(document.activeElement)) setFocusIndex(index);
    // Only when the current file changes, not on every expand or collapse.
  }, [activeKey]);

  // Keyboard moves focus after the target row has been drawn.
  const pendingFocus = useRef<number | null>(null);
  useLayoutEffect(() => {
    const index = pendingFocus.current;
    if (index === null) return;
    pendingFocus.current = null;
    listRef.current?.querySelector<HTMLElement>(`[data-row-index="${index}"]`)?.focus({ preventScroll: true });
  });

  const toggle = (key: string, open?: boolean) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      const isOpen = !next.has(key);
      if ((open ?? !isOpen) === true) next.delete(key);
      else next.add(key);
      return next;
    });

  const activate = (node: TreeNode<ChangedFile>) => {
    // A folder or group jumps to its first file.
    const path = firstFile(node)?.path;
    if (path) onNavigateFile(path);
  };

  const focusRow = (index: number) => {
    setFocusIndex(index);
    revealRow(index);
    pendingFocus.current = index;
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const node = rows[clampedFocus];
    if (!node) return;
    const handled = (() => {
      switch (event.key) {
        case "ArrowDown":
          focusRow(Math.min(rows.length - 1, clampedFocus + 1));
          return true;
        case "ArrowUp":
          focusRow(Math.max(0, clampedFocus - 1));
          return true;
        case "Home":
          focusRow(0);
          return true;
        case "End":
          focusRow(rows.length - 1);
          return true;
        case "ArrowRight":
          if (node.type === "directory") {
            if (collapsed.has(node.key)) toggle(node.key, true);
            else if (node.children.length > 0) focusRow(clampedFocus + 1);
          }
          return true;
        case "ArrowLeft": {
          if (node.type === "directory" && !collapsed.has(node.key)) {
            toggle(node.key, false);
            return true;
          }
          const parent = parentRowIndex(rows, clampedFocus);
          if (parent !== null) focusRow(parent);
          return true;
        }
        case "Enter":
          activate(node);
          return true;
        case " ":
          if (node.type === "directory") toggle(node.key);
          else activate(node);
          return true;
        default:
          return false;
      }
    })();
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  return (
    <aside
      className="relative flex min-h-0 shrink-0 flex-col overflow-hidden border-r border-border bg-background"
      style={{ width: resize.width }}
      data-testid="combined-diff-tree"
    >
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1.5">
        <div className="min-w-0 flex-1 text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
          Files <span className="tabular-nums">{shown === total ? total : `${shown}/${total}`}</span>
        </div>
        <TreeButton label="Expand all folders" icon="ChevronsDown" onClick={() => setCollapsed(new Set())} />
        <TreeButton
          label="Collapse all folders"
          icon="ChevronsUp"
          onClick={() => setCollapsed(new Set(allDirectoryKeys(roots)))}
        />
        <TreeButton label="Hide file tree" icon="PanelLeft" onClick={onHide} />
      </div>
      <div className="shrink-0 border-b border-border p-2">
        <div className="relative">
          <Icon
            name="Search"
            aria-hidden
            className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query) {
                event.stopPropagation();
                setQuery("");
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                focusRow(0);
              }
            }}
            placeholder="Filter files…"
            aria-label="Filter files"
            data-testid="combined-diff-filter"
            className="h-8 pl-7 text-xs"
          />
        </div>
      </div>
      <div
        ref={listRef}
        role="tree"
        aria-label="Changed files"
        className="relative min-h-0 flex-1 overflow-auto"
        onKeyDown={onKeyDown}
      >
        {rows.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-muted-foreground">No files match the filter.</div>
        ) : (
          <div className="relative" style={{ height: tops.at(-1)! + LIST_PAD_PX }}>
            {drawn.map((index) => {
              const node = rows[index]!;
              return (
                <TreeRow
                  key={node.key}
                  node={node}
                  index={index}
                  top={tops[index]!}
                  position={positions[index]!}
                  focusable={index === clampedFocus}
                  active={node.key === activeKey}
                  expanded={node.type === "directory" ? !collapsed.has(node.key) : undefined}
                  viewed={node.type === "file" && viewedPaths.has(node.path)}
                  onFocus={() => setFocusIndex(index)}
                  onActivate={() => activate(node)}
                  onToggle={() => toggle(node.key)}
                />
              );
            })}
          </div>
        )}
      </div>
      <div
        role="separator"
        aria-label="Resize file tree"
        aria-orientation="vertical"
        aria-valuemin={Math.round(resize.min)}
        aria-valuemax={Math.round(resize.max)}
        aria-valuenow={Math.round(resize.width)}
        tabIndex={0}
        data-testid="combined-diff-tree-resize"
        className="group absolute inset-y-0 right-0 z-30 w-1.5 cursor-col-resize touch-none outline-none"
        onPointerDown={resize.onPointerDown}
        onKeyDown={resize.onKeyDown}
      >
        <div className="ml-auto h-full w-px bg-transparent transition-colors group-hover:bg-ring/60 group-active:bg-ring group-focus-visible:bg-ring" />
      </div>
    </aside>
  );
}

function TreeButton({ label, icon, onClick }: { label: string; icon: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <Icon name={icon} aria-hidden className="size-3.5" />
    </button>
  );
}

function TreeRow({
  node,
  index,
  top,
  position,
  focusable,
  active,
  expanded,
  viewed,
  onFocus,
  onActivate,
  onToggle,
}: {
  node: TreeNode<ChangedFile>;
  index: number;
  top: number;
  position: { position: number; size: number };
  focusable: boolean;
  active: boolean;
  expanded: boolean | undefined;
  viewed: boolean;
  onFocus: () => void;
  onActivate: () => void;
  onToggle: () => void;
}) {
  const common = {
    role: "treeitem",
    "aria-level": node.depth + 1,
    "aria-selected": active,
    "aria-posinset": position.position,
    "aria-setsize": position.size,
    "data-key": node.key,
    "data-row-index": index,
    tabIndex: focusable ? 0 : -1,
    onFocus,
    style: {
      position: "absolute",
      top,
      left: 0,
      right: 0,
      height: isGroupRow(node) ? GROUP_ROW_PX : ROW_PX,
      paddingLeft: node.depth * INDENT_PX + ROW_PAD_PX,
    },
  } as const;

  if (node.type === "directory") {
    const isGroup = isGroupRow(node);
    return (
      <div
        {...common}
        aria-expanded={expanded}
        title={isGroup ? undefined : node.path}
        className={cn(
          "group flex w-full cursor-pointer items-center gap-1 pr-2 text-xs text-muted-foreground outline-none hover:bg-accent/40 hover:text-foreground focus-visible:bg-accent/60",
          isGroup && "pt-1 text-[11px] font-semibold uppercase tracking-[0.05em]",
        )}
        onClick={onToggle}
      >
        <span className="inline-flex size-4 shrink-0 items-center justify-center" aria-hidden>
          <Icon name="ChevronDown" aria-hidden className={cn("size-3 transition-transform motion-reduce:transition-none", !expanded && "-rotate-90")} />
        </span>
        {!isGroup && (
          <Icon name={expanded ? "FolderOpen" : "Folder"} aria-hidden className="size-3.5 shrink-0" />
        )}
        <span className="min-w-0 flex-1 truncate">{node.name}</span>
        <span className="shrink-0 text-[10px] font-semibold tabular-nums text-muted-foreground/80">{node.fileCount}</span>
      </div>
    );
  }

  const file = node.entry;
  return (
    <div
      {...common}
      title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}
      className={cn(
        "flex w-full cursor-pointer items-center gap-1.5 pr-2 text-xs outline-none hover:bg-accent/40 focus-visible:bg-accent/60",
        active && "bg-accent text-foreground shadow-[inset_2px_0_0_var(--primary)]",
        viewed && "opacity-50",
      )}
      onClick={onActivate}
    >
      <span className="w-4 shrink-0" aria-hidden />
      <span
        className="w-3 shrink-0 text-center text-[10px] font-bold"
        style={{ color: statusColor(file) }}
        aria-label={file.changeKind}
      >
        {statusLabel(file)}
      </span>
      <span className="min-w-0 flex-1 truncate text-foreground">{node.name}</span>
      <LineCounts file={file} />
    </div>
  );
}

export function LineCounts({ file }: { file: ChangedFile }) {
  if (file.binary) return <span className="shrink-0 text-[10px] text-muted-foreground">bin</span>;
  return (
    <span className="flex shrink-0 gap-1 text-[10px] tabular-nums">
      {file.additions > 0 && <span style={{ color: "var(--diff-added)" }}>+{file.additions}</span>}
      {file.deletions > 0 && <span style={{ color: "var(--diff-removed)" }}>−{file.deletions}</span>}
    </span>
  );
}

/** The first index whose value is greater than `value` (`values` ascending). */
function upperBound(values: readonly number[], value: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid]! <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
