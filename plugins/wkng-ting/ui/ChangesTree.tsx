// The files beside the diff: a filter, folders, and a tick for what the user has viewed.
import { useCallback, useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { statusLabel } from "../shared/diff/status";
import { fileId, isGroupRow, type TreeNode } from "../shared/diff/tree-model";
import { useFileTree, type FileTreeRow } from "../shared/diff/use-file-tree";
import { MORE_KEY, searchTree, type FileGroup, type ReviewFile } from "./changes";
import { focusInside, Glyph, secondary } from "./Overview";

const GAP = 2;
const INDENT = 18;
const rowPx = (node: TreeNode<ReviewFile>) => (node.type === "file" ? 32 : isGroupRow(node) ? 34 : 30) + GAP;
const tail = "shrink-0 text-right text-[12px] leading-4";

export function Checkbox({ checked }: { checked: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden className="shrink-0 text-subtle-foreground">
      {checked ? <>
        <rect x="1" y="1" width="14" height="14" rx="4" fill="currentColor" />
        <path d="M4.6 8.2l2.3 2.3 4.5-4.8" fill="none" stroke="#FFFFFF" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </> : <rect x="1.7" y="1.7" width="12.6" height="12.6" rx="4" fill="none" stroke="currentColor" strokeWidth="1.4" />}
    </svg>
  );
}

const Dot = () => <span aria-hidden className="size-1.5 shrink-0 rounded-[3px] bg-[var(--ting-accent,var(--foreground))]" />;

export function ChangesTree<F extends ReviewFile>({ groups, roots, activeId, viewedIds, noted, onNavigate, onToggleViewed }: {
  groups: readonly FileGroup<F>[]; roots: readonly TreeNode<F>[]; activeId: string | null; viewedIds: ReadonlySet<string>;
  /** Files with a note from the reviewer. */
  noted: ReadonlySet<string>;
  onNavigate(id: string): void; onToggleViewed(file: F, viewed: boolean): void;
}) {
  const finished = groups.filter(g => g.name && g.entries.every(f => viewedIds.has(fileId(f)))).map(g => `group:${g.key}`);
  const search = useCallback((query: string) => searchTree(groups, query), [groups]);
  const tree = useFileTree<F>({ roots, search, activeId, startCollapsed: [MORE_KEY, ...finished], rowPx, padPx: 0, onNavigateFile: onNavigate });
  // A group folds once its last file is viewed.
  const before = useRef(finished);
  useEffect(() => {
    for (const key of finished) if (!before.current.includes(key)) tree.toggle(key, false);
    before.current = finished;
  });
  return (
    <div className="flex min-h-0 flex-col gap-3.5 @min-[1000px]:w-72.5 @min-[1000px]:shrink-0">
      <input type="search" value={tree.query} onChange={e => tree.setQuery(e.target.value)} onKeyDown={tree.onFilterKeyDown} placeholder="Filter files" aria-label="Filter files" data-testid="code-filter"
        className={cn("h-8.5 w-full shrink-0 rounded-sm bg-popover px-3 text-[13px] leading-4.5 text-foreground placeholder:text-[var(--ting-text-secondary,var(--muted-foreground))]", focusInside)} />
      <div ref={tree.listRef} role="tree" aria-label="Changed files" onKeyDown={tree.onKeyDown} className="relative max-h-72 min-h-0 overflow-y-auto @min-[1000px]:max-h-none">
        {tree.empty ? <p className={cn("px-2.5 py-2 text-[13px] leading-4.5", secondary)}>No files match.</p> : (
          <div className="relative" style={{ height: tree.height - GAP }}>
            {tree.rows.map(row => <Row key={row.node.key} row={row} viewedIds={viewedIds} noted={noted} finished={finished.includes(row.node.key)} onToggleViewed={onToggleViewed} />)}
          </div>
        )}
      </div>
      {noted.size > 0 && <p className={cn("flex shrink-0 items-center gap-2 pl-2.5 text-[13px] leading-4.5", secondary)}><Dot />Reviewer left a note</p>}
    </div>
  );
}

function Row<F extends ReviewFile>({ row, viewedIds, noted, finished, onToggleViewed }: { row: FileTreeRow<F>; viewedIds: ReadonlySet<string>; noted: ReadonlySet<string>; finished: boolean; onToggleViewed(file: F, viewed: boolean): void }) {
  const { node, expanded, active } = row;
  const common = {
    ...row.attributes,
    style: { position: "absolute", top: row.top, left: 0, right: 0, height: row.heightPx - GAP, paddingLeft: 10 + node.depth * INDENT },
  } as const;
  const look = cn("flex cursor-pointer items-center gap-2 rounded-sm pr-2.5 hover:bg-accent/60", focusInside);
  if (node.type === "directory") {
    const group = isGroupRow(node);
    return (
      <div {...common} aria-expanded={expanded} title={group ? node.name : node.path} className={look} onClick={row.onToggle}>
        <Glyph d={expanded ? "M3.5 5.5L7 9l3.5-3.5" : "M5.5 3.5L9 7l-3.5 3.5"} />
        <span className={cn("min-w-0 flex-1 truncate text-[13px] leading-4.5", group ? "font-semibold" : secondary)}>{node.name}</span>
        {group ? <span className={cn(tail, secondary)}>{finished ? `${node.fileCount} viewed` : node.fileCount}</span> : null}
      </div>
    );
  }
  const file = node.entry;
  const id = fileId(file);
  const viewed = viewedIds.has(id);
  const status = "origin" in file && file.origin === "untracked" ? "U" : statusLabel(file);
  return (
    <div {...common} title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path} onClick={row.onActivate}
      aria-label={[node.name, viewed && "viewed", noted.has(id) && "the reviewer left a note", file.binary ? "binary" : `${file.additions} added, ${file.deletions} removed`, status === "U" ? "untracked" : file.changeKind].filter(Boolean).join(", ")}
      className={cn(look, active && "bg-accent")}>
      {/* The keyboard ticks a file at its own header. */}
      <span className="-m-1 p-1" onClick={e => { e.stopPropagation(); onToggleViewed(file, !viewed); }}><Checkbox checked={viewed} /></span>
      <span className={cn("min-w-0 truncate text-[13px] leading-4.5", viewed && secondary)}>{node.name}</span>
      <span className="flex flex-1 items-center">{noted.has(id) ? <Dot /> : null}</span>
      {file.binary ? <span className={cn(tail, secondary)}>binary</span> : <>
        <span className={cn(tail, file.additions ? "text-success" : secondary)}>+{file.additions}</span>
        <span className={cn(tail, "min-w-6", file.deletions ? "text-destructive" : secondary)}>−{file.deletions}</span>
      </>}
      <span className={cn(tail, "w-3", status === "A" || status === "U" ? "text-success" : secondary)}>{status}</span>
    </div>
  );
}
