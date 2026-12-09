// Flat changed-file list → folder tree, after Orca's
// combined-diff-file-tree-model.ts and shared/source-control-tree.ts:
// directories sort before files, both by numeric-aware name, and a chain of
// single-child folders compacts onto one row (`a/b/c`).

export type TreeFile<E> = {
  type: "file";
  key: string;
  name: string;
  path: string;
  depth: number;
  entry: E;
};

export type TreeDirectory<E> = {
  type: "directory";
  /** `dir:` + the path of the deepest folder in a compacted chain. */
  key: string;
  /** Display name; `a/b/c` for a compacted chain. */
  name: string;
  path: string;
  depth: number;
  fileCount: number;
  children: TreeNode<E>[];
};

export type TreeNode<E> = TreeFile<E> | TreeDirectory<E>;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const compareNames = (a: string, b: string) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);

type MutableDir<E> = {
  name: string;
  path: string;
  dirs: Map<string, MutableDir<E>>;
  files: TreeFile<E>[];
};

/**
 * Builds the compacted tree. `entries` paths use `/` separators (git).
 * `keyPrefix` keeps folder keys distinct when several trees share one list;
 * `depth` is the depth of the top-level rows.
 */
export function buildTree<E extends { path: string }>(
  entries: readonly E[],
  { keyPrefix = "", depth = 0 }: { keyPrefix?: string; depth?: number } = {},
): TreeNode<E>[] {
  const root: MutableDir<E> = { name: "", path: "", dirs: new Map(), files: [] };
  for (const entry of entries) {
    const segments = entry.path.split("/").filter(Boolean);
    if (segments.length === 0) continue;
    let parent = root;
    for (let i = 0; i < segments.length - 1; i += 1) {
      const name = segments[i]!;
      let dir = parent.dirs.get(name);
      if (!dir) {
        dir = {
          name,
          path: parent.path ? `${parent.path}/${name}` : name,
          dirs: new Map(),
          files: [],
        };
        parent.dirs.set(name, dir);
      }
      parent = dir;
    }
    parent.files.push({
      type: "file",
      key: `file:${entry.path}`,
      name: segments.at(-1)!,
      path: entry.path,
      depth: 0,
      entry,
    });
  }
  return finalizeChildren(root, depth, keyPrefix);
}

function finalizeChildren<E>(dir: MutableDir<E>, depth: number, keyPrefix: string): TreeNode<E>[] {
  const dirs = [...dir.dirs.values()]
    .sort((a, b) => compareNames(a.name, b.name))
    .map((child) => finalizeDir(child, depth, keyPrefix));
  const files = [...dir.files]
    .sort((a, b) => compareNames(a.name, b.name))
    .map((file) => ({ ...file, depth }));
  return [...dirs, ...files];
}

function finalizeDir<E>(dir: MutableDir<E>, depth: number, keyPrefix: string): TreeDirectory<E> {
  const names = [dir.name];
  let current = dir;
  while (current.files.length === 0 && current.dirs.size === 1) {
    current = current.dirs.values().next().value!;
    names.push(current.name);
  }
  const children = finalizeChildren(current, depth + 1, keyPrefix);
  const fileCount = children.reduce(
    (count, child) => count + (child.type === "file" ? 1 : child.fileCount),
    0,
  );
  return {
    type: "directory",
    key: `dir:${keyPrefix}${current.path}`,
    name: names.join("/"),
    path: current.path,
    depth,
    fileCount,
    children,
  };
}

/** Visible rows in display order; children of collapsed folders are skipped. */
export function flattenTree<E>(
  roots: readonly TreeNode<E>[],
  collapsed: ReadonlySet<string>,
): TreeNode<E>[] {
  const rows: TreeNode<E>[] = [];
  const visit = (node: TreeNode<E>) => {
    rows.push(node);
    if (node.type === "directory" && !collapsed.has(node.key)) node.children.forEach(visit);
  };
  roots.forEach(visit);
  return rows;
}

/**
 * Each visible row's 1-based position among its siblings and their count, for
 * `aria-posinset` / `aria-setsize`: a tree that draws only some rows can't
 * leave screen readers to count them.
 */
export function siblingPositions<E>(rows: readonly TreeNode<E>[]): { position: number; size: number }[] {
  const out = rows.map(() => ({ position: 0, size: 0 }));
  // Per open depth: the indexes of the rows seen so far under the current parent.
  const open: number[][] = [];
  const close = (depth: number) => {
    while (open.length > depth) {
      const siblings = open.pop()!;
      siblings.forEach((index) => (out[index]!.size = siblings.length));
    }
  };
  rows.forEach((row, index) => {
    close(row.depth + 1);
    while (open.length < row.depth + 1) open.push([]);
    const siblings = open[row.depth]!;
    siblings.push(index);
    out[index]!.position = siblings.length;
  });
  close(0);
  return out;
}

/** Every file in tree order (folders first at each level), for the diff column. */
export function filesInTreeOrder<E>(roots: readonly TreeNode<E>[]): E[] {
  const out: E[] = [];
  const visit = (node: TreeNode<E>) => {
    if (node.type === "file") out.push(node.entry);
    else node.children.forEach(visit);
  };
  roots.forEach(visit);
  return out;
}

export function allDirectoryKeys<E>(roots: readonly TreeNode<E>[]): string[] {
  const keys: string[] = [];
  const visit = (node: TreeNode<E>) => {
    if (node.type !== "directory") return;
    keys.push(node.key);
    node.children.forEach(visit);
  };
  roots.forEach(visit);
  return keys;
}

/** Index of the nearest visible parent folder row above `index`, for ArrowLeft. */
export function parentRowIndex<E>(rows: readonly TreeNode<E>[], index: number): number | null {
  const depth = rows[index]?.depth ?? 0;
  for (let i = index - 1; i >= 0; i -= 1) {
    if (rows[i]!.type === "directory" && rows[i]!.depth < depth) return i;
  }
  return null;
}

/** Orca's filter: case-insensitive substring over path, old path and status. */
export function filterEntries<E extends { path: string; previousPath: string | null }>(
  entries: readonly E[],
  query: string,
  statusLabel: (entry: E) => string,
): readonly E[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  return entries.filter((entry) =>
    [entry.path, entry.previousPath ?? "", statusLabel(entry)].join(" ").toLowerCase().includes(q),
  );
}

/** Where a changed file stands, after Orca's Changes / Untracked / Committed groups. */
export type ChangeArea = "changes" | "untracked" | "committed";

export const AREA_ORDER: readonly ChangeArea[] = ["changes", "untracked", "committed"];
export const AREA_LABELS: Record<ChangeArea, string> = {
  changes: "Changes",
  untracked: "Untracked",
  committed: "Committed",
};

/**
 * Splits the combined (all changes) file list by the uncommitted list of the
 * same workspace: a file with uncommitted edits is a change (or untracked),
 * everything else differs from the base only through commits.
 */
export function groupByArea<E extends { path: string }>(
  entries: readonly E[],
  uncommitted: ReadonlyMap<string, { origin: "tracked" | "untracked" }>,
): { area: ChangeArea; entries: E[] }[] {
  const byArea = new Map<ChangeArea, E[]>(AREA_ORDER.map((area) => [area, []]));
  for (const entry of entries) {
    const local = uncommitted.get(entry.path);
    const area: ChangeArea = !local ? "committed" : local.origin === "untracked" ? "untracked" : "changes";
    byArea.get(area)!.push(entry);
  }
  return AREA_ORDER.map((area) => ({ area, entries: byArea.get(area)! })).filter((g) => g.entries.length > 0);
}

/** One folder-like row per area, holding that area's tree one level down. */
export function buildGroupedTree<E extends { path: string }>(
  groups: readonly { area: ChangeArea; entries: readonly E[] }[],
): TreeDirectory<E>[] {
  return groups.map(({ area, entries }) => ({
    type: "directory",
    key: `group:${area}`,
    name: AREA_LABELS[area],
    path: "",
    depth: 0,
    fileCount: entries.length,
    children: buildTree(entries, { keyPrefix: `${area}:`, depth: 1 }),
  }));
}
