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

/**
 * Files split into Source, Tests and Generated, one group row each holding that
 * kind's folder tree one level down (as combined-diff's buildGroupedTree). Empty kinds drop out.
 */
export function sectionTree<F extends { path: string }>(files: readonly F[]): TreeDirectory<F>[] {
  const order: Kind[] = ["source", "tests", "generated"];
  return order
    .map((kind): TreeDirectory<F> => {
      const mine = files.filter((f) => kindOf(f.path) === kind);
      return {
        type: "directory",
        key: groupKey(kind),
        name: SECTION_TITLE[kind],
        path: "",
        depth: 0,
        fileCount: mine.length,
        children: buildTree(mine, { keyPrefix: `${kind}:`, depth: 1 }),
      };
    })
    .filter((g) => g.fileCount > 0);
}

export const groupKey = (kind: Kind) => `group:${kind}`;
