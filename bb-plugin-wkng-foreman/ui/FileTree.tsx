import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { cn } from "@/lib/utils";
import { FLAGGED_KEY, groupKey } from "./files";
import { ancestorKeys, filesInTreeOrder, flattenTree, parentRowIndex, siblingPositions, type TreeDirectory, type TreeNode } from "./tree-model";
import { Chevron } from "./ui";

// After bb-plugin-combined-diff/ui/FileTree.tsx: one roving-focus tree, arrow keys
// to move, open and close. Drawn in the Paper design "B4 · Code review": section
// labels as group rows, a viewed checkbox on each file, Generated folded away.
// shortcut: draws every row, fine for the 300 files the code reader returns; virtualize like combined-diff if that cap goes.

const INDENT_PX = 12;

type Entry = { path: string; additions: number; deletions: number };

type Props<F extends Entry> = {
  groups: readonly TreeDirectory<F>[];
  activePath: string | null;
  viewed: ReadonlySet<string>;
  onSelect: (file: F) => void;
  onToggleViewed: (file: F) => void;
  /** A short note at the end of a group's label row, by group key ("all pass" on Tests). */
  notes?: Readonly<Record<string, string>>;
};

const isGroup = (node: TreeNode<unknown>) => node.key.startsWith("group:");

export function FileTree<F extends Entry>({ groups, activePath, viewed, onSelect, onToggleViewed, notes = {} }: Props<F>) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set([groupKey("generated")]));
  const [focusIndex, setFocusIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => flattenTree(groups, collapsed), [groups, collapsed]);
  const positions = useMemo(() => siblingPositions(rows), [rows]);
  const activeKey = activePath ? `file:${activePath}` : null;
  const clampedFocus = Math.min(focusIndex, Math.max(0, rows.length - 1));

  // The tree follows the diff: the current file's folders open, its row scrolls
  // into view and is where focus lands when Tab comes back to the tree.
  useEffect(() => {
    if (!activePath) return;
    const holders = groups.flatMap((g) => (filesInTreeOrder([g]).some((f) => f.path === activePath) ? [g.key, ...ancestorKeys(g.children, activePath)] : []));
    if (holders.some((key) => collapsed.has(key)))
      setCollapsed((prev) => new Set([...prev].filter((key) => !holders.includes(key))));
  }, [activePath, groups]);
  useEffect(() => {
    const index = activeKey ? rows.findIndex((row) => row.key === activeKey) : -1;
    if (index < 0) return;
    listRef.current?.querySelector(`[data-row-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
    if (!listRef.current?.contains(document.activeElement)) setFocusIndex(index);
    // Only when the current file or the visible rows change, not on focus moves.
  }, [activeKey, rows]);

  // Keyboard moves focus after the target row has been drawn.
  const pendingFocus = useRef<number | null>(null);
  useLayoutEffect(() => {
    const index = pendingFocus.current;
    if (index === null) return;
    pendingFocus.current = null;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-row-index="${index}"]`);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest" });
  });

  const toggle = (key: string, open?: boolean) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (open ?? next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const activate = (node: TreeNode<F>) => {
    // A folder jumps to its first file.
    const file = node.type === "file" ? node.entry : filesInTreeOrder([node])[0];
    if (file) onSelect(file);
  };

  const focusRow = (index: number) => {
    setFocusIndex(index);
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
    <div ref={listRef} role="tree" aria-label="Changed files" className="flex flex-col gap-0.5" onKeyDown={onKeyDown}>
      {rows.map((node, index) => {
        const common = {
          role: "treeitem",
          "aria-level": node.depth + 1,
          "aria-posinset": positions[index]!.position,
          "aria-setsize": positions[index]!.size,
          "data-row-index": index,
          tabIndex: index === clampedFocus ? 0 : -1,
          onFocus: () => setFocusIndex(index),
        } as const;
        const pad = { paddingLeft: Math.max(0, node.depth - 1) * INDENT_PX + 6 };

        if (node.type === "directory" && isGroup(node)) {
          const open = !collapsed.has(node.key);
          return (
            <div key={node.key} {...common} aria-expanded={open} onClick={() => toggle(node.key)} className="cursor-pointer rounded-md outline-none focus-visible:bg-accent/60">
              <div
                className={cn(
                  "flex items-baseline gap-2 px-1.5 pt-2.5 pb-0.5 text-[11px] font-semibold tracking-[0.05em] text-muted-foreground uppercase",
                  node.key === groupKey("generated") && "opacity-70",
                  node.key === FLAGGED_KEY && "text-warning",
                )}
              >
                <span className="min-w-0 flex-1">
                  {node.name} · {node.fileCount}
                  {open ? "" : " · hidden"}
                </span>
                {notes[node.key] && <span className="shrink-0 font-normal tracking-normal text-success normal-case">{notes[node.key]}</span>}
              </div>
              {!open && (
                <div className="flex items-center gap-2 rounded-md px-1.5 py-1.25 hover:bg-accent/60">
                  <Chevron open={false} />
                  <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
                    {filesInTreeOrder([node]).slice(0, 3).map((f) => f.path.slice(f.path.lastIndexOf("/") + 1)).join(", ")}
                    {node.fileCount > 3 ? ", …" : ""}
                  </span>
                </div>
              )}
            </div>
          );
        }

        if (node.type === "directory") {
          const open = !collapsed.has(node.key);
          return (
            <div
              key={node.key}
              {...common}
              aria-expanded={open}
              title={node.path}
              onClick={() => toggle(node.key)}
              style={pad}
              className="flex cursor-pointer items-center gap-2 rounded-md py-1.25 pr-1.5 outline-none hover:bg-accent/60 focus-visible:bg-accent/60"
            >
              <Chevron open={open} />
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">{node.name}/</span>
              <span className="text-[11px] text-muted-foreground">{node.fileCount}</span>
            </div>
          );
        }

        const file = node.entry;
        const isViewed = viewed.has(file.path);
        const current = node.key === activeKey;
        return (
          <div
            key={node.key}
            {...common}
            aria-selected={current}
            title={file.path}
            onClick={() => onSelect(file)}
            style={pad}
            className={cn(
              "flex cursor-pointer items-center gap-2 rounded-md py-1.25 pr-1.5 font-mono outline-none focus-visible:ring-1 focus-visible:ring-ring",
              current ? "bg-accent" : "hover:bg-accent/60",
              isViewed && !current && "text-muted-foreground",
            )}
          >
            <button
              role="checkbox"
              aria-checked={isViewed}
              aria-label={`Viewed ${file.path}`}
              tabIndex={-1}
              onClick={(event) => {
                event.stopPropagation();
                onToggleViewed(file);
              }}
              className={cn("ml-0.5 size-[11px] shrink-0 rounded-[3px]", isViewed ? "bg-success" : "border-[1.5px] border-muted-foreground")}
            />
            <span className="min-w-0 flex-1 truncate text-xs">{node.name}</span>
            <span className={cn("shrink-0 text-[11px]", isViewed && "opacity-60")}>
              <span className="text-success">+{file.additions}</span>
              {file.deletions > 0 && <span className="text-destructive"> −{file.deletions}</span>}
            </span>
          </div>
        );
      })}
    </div>
  );
}
