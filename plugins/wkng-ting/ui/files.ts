// How the Code tab sorts a change's files (Paper design "B4 · Code review").

import { buildTree, type TreeDirectory } from "./tree-model.ts";

export type Kind = "source" | "tests" | "generated";

const TESTS = /(^|\/)(__tests__|tests?|e2e)\/|\.(test|spec)\.[^/]+$/;
const GENERATED =
  /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|go\.sum)$|(^|\/)(dist|build|generated|__snapshots__)\/|\.(snap|min\.js|min\.css|map)$/;

export function kindOf(path: string): Kind {
  if (GENERATED.test(path)) return "generated";
  if (TESTS.test(path)) return "tests";
  return "source";
}

export const dirOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);
export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export const SECTION_TITLE: Record<Kind, string> = { source: "Source", tests: "Tests", generated: "Generated" };

/** The changed file a reviewer's Where to look line names: its path from the repo root, else the one file ending in it. */
export function lookTarget(paths: readonly string[], named: string): string | null {
  if (paths.includes(named)) return named;
  const tail = paths.filter((p) => p.endsWith(`/${named}`));
  return tail.length === 1 ? tail[0]! : null;
}

/**
 * Files split into Source, Tests and Generated, one group row each holding that
 * kind's folder tree one level down (as combined-diff's buildGroupedTree). Empty kinds drop out.
 * `flagged` paths (the reviewer's Where to look) come first in their own group, by name, and leave their kind.
 */
export function sectionTree<F extends { path: string }>(files: readonly F[], flagged: readonly string[] = []): TreeDirectory<F>[] {
  const order: Kind[] = ["source", "tests", "generated"];
  const marked = flagged.flatMap((path) => files.find((f) => f.path === path) ?? []);
  const byKind: Record<Kind, F[]> = { source: [], tests: [], generated: [] };
  for (const file of files) {
    if (!marked.includes(file)) byKind[kindOf(file.path)].push(file);
  }
  const flaggedGroup: TreeDirectory<F> = {
    type: "directory",
    key: FLAGGED_KEY,
    name: "Flagged",
    path: "",
    depth: 0,
    fileCount: marked.length,
    children: marked.map((f) => ({ type: "file", key: `file:${f.path}`, name: nameOf(f.path), path: f.path, depth: 1, entry: f })),
  };
  const kinds = order.map((kind): TreeDirectory<F> => {
    const mine = byKind[kind];
    return {
      type: "directory",
      key: groupKey(kind),
      name: SECTION_TITLE[kind],
      path: "",
      depth: 0,
      fileCount: mine.length,
      children: buildTree(mine, { keyPrefix: `${kind}:`, depth: 1 }),
    };
  });
  return [flaggedGroup, ...kinds].filter((g) => g.fileCount > 0);
}

export const groupKey = (kind: Kind) => `group:${kind}`;
export const FLAGGED_KEY = "group:flagged";
