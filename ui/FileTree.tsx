import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { ChangedFile } from "./git-contract";
import { statusLabel, statusColor } from "./status";
import {
  allDirectoryKeys,
  buildGroupedTree,
  filesInTreeOrder,
  filterEntries,
  flattenTree,
  parentRowIndex,
  type ChangeArea,
  type TreeNode,
} from "./tree-model";
import type { useTreeWidth } from "./use-tree-width";

const INDENT_PX = 12;
const ROW_PAD_PX = 8;

type Props = {
  groups: readonly { area: ChangeArea; entries: readonly ChangedFile[] }[];
  activePath: string | null;
  viewedPaths: ReadonlySet<string>;
  resize: ReturnType<typeof useTreeWidth>;
  onNavigateFile: (path: string) => void;
  onHide: () => void;
};

export function FileTree({
  groups,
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

  const filteredGroups = useMemo(
    () =>
      groups
        .map((group) => ({ area: group.area, entries: filterEntries(group.entries, query, statusLabel) }))
        .filter((group) => group.entries.length > 0),
    [groups, query],
  );
  const roots = useMemo(() => buildGroupedTree(filteredGroups), [filteredGroups]);
  const total = groups.reduce((count, group) => count + group.entries.length, 0);
  const shown = filteredGroups.reduce((count, group) => count + group.entries.length, 0);
  const rows = useMemo(() => flattenTree(roots, collapsed), [roots, collapsed]);
  const activeKey = activePath ? `file:${activePath}` : null;

  // The tree follows the diff: keep the current file's row in view.
  useEffect(() => {
    if (!activeKey) return;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(activeKey)}"]`);
    row?.scrollIntoView({ block: "nearest" });
  }, [activeKey]);

  const clampedFocus = Math.min(focusIndex, Math.max(0, rows.length - 1));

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
    const path = node.type === "file" ? node.path : filesInTreeOrder([node])[0]?.path;
    if (path) onNavigateFile(path);
  };

  const focusRow = (index: number) => {
    setFocusIndex(index);
    listRef.current?.querySelector<HTMLElement>(`[data-row-index="${index}"]`)?.focus();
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
        className="min-h-0 flex-1 overflow-auto py-1"
        onKeyDown={onKeyDown}
      >
        {rows.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-muted-foreground">No files match the filter.</div>
        ) : (
          rows.map((node, index) => (
            <TreeRow
              key={node.key}
              node={node}
              index={index}
              focusable={index === clampedFocus}
              active={node.key === activeKey}
              expanded={node.type === "directory" ? !collapsed.has(node.key) : undefined}
              viewed={node.type === "file" && viewedPaths.has(node.path)}
              onFocus={() => setFocusIndex(index)}
              onActivate={() => activate(node)}
              onToggle={() => toggle(node.key)}
            />
          ))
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
    "data-key": node.key,
    "data-row-index": index,
    tabIndex: focusable ? 0 : -1,
    onFocus,
    style: { paddingLeft: node.depth * INDENT_PX + ROW_PAD_PX },
  } as const;

  if (node.type === "directory") {
    const isGroup = node.key.startsWith("group:");
    return (
      <div
        {...common}
        aria-expanded={expanded}
        title={isGroup ? undefined : node.path}
        className={cn(
          "group flex w-full cursor-pointer items-center gap-1 py-1 pr-2 text-xs text-muted-foreground outline-none hover:bg-accent/40 hover:text-foreground focus-visible:bg-accent/60",
          isGroup && "mt-1 text-[11px] font-semibold uppercase tracking-[0.05em]",
        )}
        onClick={onToggle}
      >
        <span className="inline-flex size-4 shrink-0 items-center justify-center" aria-hidden>
          <Icon name="ChevronDown" aria-hidden className={cn("size-3 transition-transform", !expanded && "-rotate-90")} />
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
        "flex w-full cursor-pointer items-center gap-1.5 py-1 pr-2 text-xs outline-none hover:bg-accent/40 focus-visible:bg-accent/60",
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
