import type { TreeNode } from "../shared/diff/tree-model.ts";

export * from "../shared/diff/tree-model.ts";

/** Keys of the folders that hold `path`, so they can be opened to show it. */
export function ancestorKeys<E>(roots: readonly TreeNode<E>[], path: string): string[] {
  return roots.flatMap((node) =>
    node.type === "directory" && path.startsWith(`${node.path}/`)
      ? [node.key, ...ancestorKeys(node.children, path)]
      : [],
  );
}
