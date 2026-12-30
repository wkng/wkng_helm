// How a file tree behaves: filter, folding, keyboard, and drawing only the
// rows near the viewport. Each plugin draws its own rows.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  allDirectoryKeys,
  fileId,
  firstFile,
  flattenTree,
  parentRowIndex,
  type ListedFile,
  type TreeNode,
} from "./tree-model";

/** Rows drawn above and below the visible part of the list. */
const OVERSCAN_PX = 480;

const countFiles = (roots: readonly TreeNode<unknown>[]) =>
  roots.reduce((count, root) => count + (root.type === "file" ? 1 : root.fileCount), 0);

export function useFileTree<F extends ListedFile>({
  roots: unfiltered,
  search,
  activeId,
  startCollapsed,
  rowPx,
  padPx,
  onNavigateFile,
}: {
  roots: readonly TreeNode<F>[];
  /** The tree for a filter text. */
  search: (query: string) => readonly TreeNode<F>[];
  activeId: string | null;
  /** Folder keys folded when the tree first opens. */
  startCollapsed?: Iterable<string>;
  /** Rows have fixed heights so only the ones near the viewport need drawing. */
  rowPx: (node: TreeNode<F>) => number;
  /** Space above the first row and below the last. */
  padPx: number;
  onNavigateFile: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set(startCollapsed));
  const [focusIndex, setFocusIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const roots = useMemo(() => (query.trim() ? search(query) : unfiltered), [query, search, unfiltered]);
  const total = countFiles(unfiltered);
  const shown = roots === unfiltered ? total : countFiles(roots);
  const { rows, positions } = useMemo(() => flattenTree(roots, collapsed), [roots, collapsed]);
  const activeKey = activeId ? `file:${activeId}` : null;
  const clampedFocus = Math.min(focusIndex, Math.max(0, rows.length - 1));

  /** Top offset of each row, plus the total height at the end. */
  const tops = useMemo(() => {
    const out = [padPx];
    rows.forEach((row) => out.push(out.at(-1)! + rowPx(row)));
    return out;
  }, [rows, padPx, rowPx]);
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
      if (top < list.scrollTop) list.scrollTop = top - padPx;
      else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight + padPx;
    },
    [rows.length, tops, padPx],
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

  const activate = (node: TreeNode<F>) => {
    // A folder or group jumps to its first file.
    const file = firstFile(node);
    if (file) onNavigateFile(fileId(file));
  };

  const focusRow = (index: number) => {
    setFocusIndex(index);
    revealRow(index);
    pendingFocus.current = index;
  };

  const onFilterKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape" && query) {
      event.stopPropagation();
      setQuery("");
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      focusRow(0);
    }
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

  return {
    query,
    setQuery,
    onFilterKeyDown,
    listRef,
    onKeyDown,
    total,
    shown,
    empty: rows.length === 0,
    height: tops.at(-1)! + padPx,
    expandAll: () => setCollapsed(new Set()),
    collapseAll: () => setCollapsed(new Set(allDirectoryKeys(roots))),
    toggle,
    rows: drawn.map((index) => {
      const node = rows[index]!;
      return {
        node,
        expanded: node.type === "directory" ? !collapsed.has(node.key) : undefined,
        active: node.key === activeKey,
        onActivate: () => activate(node),
        onToggle: () => toggle(node.key),
        /** Goes on the row's own element. */
        attributes: {
          role: "treeitem",
          "aria-level": node.depth + 1,
          "aria-selected": node.key === activeKey,
          "aria-posinset": positions[index]!.position,
          "aria-setsize": positions[index]!.size,
          "data-key": node.key,
          "data-row-index": index,
          tabIndex: index === clampedFocus ? 0 : -1,
          onFocus: () => setFocusIndex(index),
        } as const,
        top: tops[index]!,
        heightPx: rowPx(node),
      };
    }),
  };
}

export type FileTreeRow<F extends ListedFile> = ReturnType<typeof useFileTree<F>>["rows"][number];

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
