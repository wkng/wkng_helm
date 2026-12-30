import { useCallback } from "react";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { ChangedFile } from "./git-contract";
import { statusLabel, statusColor } from "../shared/diff/status";
import {
  buildGroupedTree,
  filterEntries,
  isGroupRow,
  type ChangeArea,
  type TreeDirectory,
  type TreeNode,
} from "./tree-model";
import { useFileTree, type FileTreeRow } from "../shared/diff/use-file-tree";
import type { useTreeWidth } from "./use-tree-width";

const INDENT_PX = 12;
const ROW_PAD_PX = 8;
const ROW_PX = 24;
const GROUP_ROW_PX = 28;
const LIST_PAD_PX = 4;

const rowPx = (node: TreeNode<ChangedFile>) => (isGroupRow(node) ? GROUP_ROW_PX : ROW_PX);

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
  roots,
  activePath,
  viewedPaths,
  resize,
  onNavigateFile,
  onHide,
}: Props) {
  const search = useCallback(
    (query: string) =>
      buildGroupedTree(
        groups
          .map(({ area, entries }) => ({ area, entries: filterEntries(entries, query, statusLabel) }))
          .filter((group) => group.entries.length > 0),
      ),
    [groups],
  );
  const tree = useFileTree({ roots, search, activeId: activePath, rowPx, padPx: LIST_PAD_PX, onNavigateFile });
  const { query, total, shown } = tree;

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
        <TreeButton label="Expand all folders" icon="ChevronsDown" onClick={tree.expandAll} />
        <TreeButton label="Collapse all folders" icon="ChevronsUp" onClick={tree.collapseAll} />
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
            onChange={(event) => tree.setQuery(event.target.value)}
            onKeyDown={tree.onFilterKeyDown}
            placeholder="Filter files…"
            aria-label="Filter files"
            data-testid="combined-diff-filter"
            className="h-8 pl-7 text-xs"
          />
        </div>
      </div>
      <div
        ref={tree.listRef}
        role="tree"
        aria-label="Changed files"
        className="relative min-h-0 flex-1 overflow-auto"
        onKeyDown={tree.onKeyDown}
      >
        {tree.empty ? (
          <div className="px-3 py-6 text-center text-xs text-muted-foreground">No files match the filter.</div>
        ) : (
          <div className="relative" style={{ height: tree.height }}>
            {tree.rows.map((row) => (
              <TreeRow
                key={row.node.key}
                row={row}
                viewed={row.node.type === "file" && viewedPaths.has(row.node.path)}
              />
            ))}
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

function TreeRow({ row, viewed }: { row: FileTreeRow<ChangedFile>; viewed: boolean }) {
  const { node, active, expanded, onActivate, onToggle } = row;
  const common = {
    ...row.attributes,
    style: {
      position: "absolute",
      top: row.top,
      left: 0,
      right: 0,
      height: row.heightPx,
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
