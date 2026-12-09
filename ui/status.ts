import type { ChangedFile } from "./git-contract";

const LABELS: Record<ChangedFile["changeKind"], string> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
  copied: "C",
  type_changed: "T",
};

export function statusLabel(file: Pick<ChangedFile, "changeKind">): string {
  return LABELS[file.changeKind];
}

/** bb theme variables, so badges follow light, dark and custom palettes. */
export function statusColor(file: Pick<ChangedFile, "changeKind">): string {
  switch (file.changeKind) {
    case "added":
      return "var(--diff-added)";
    case "deleted":
      return "var(--diff-removed)";
    case "modified":
    case "type_changed":
      return "var(--warning-text)";
    case "renamed":
    case "copied":
      return "var(--primary)";
  }
}
