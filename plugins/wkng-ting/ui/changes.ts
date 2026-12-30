// What the code changes of a ticket or a spec show, worked out from the files that changed.
import { buildGroups, buildTree, fileId, filterEntries, type ListedFile, type TreeDirectory, type TreeNode } from "../shared/diff/tree-model.ts";
import { statusLabel } from "../shared/diff/status.ts";
import type { ChangedFile } from "../shared/diff/git-contract.ts";
import type { LookLine } from "../run-record.ts";
import { lookTarget } from "./files.ts";
import type { PatchLine } from "./selection.ts";

/** What the page needs to know about a file, whether bb's Git plugin or Ting read it. */
export type ReviewFile = ListedFile & Pick<ChangedFile, "path" | "previousPath" | "changeKind" | "additions" | "deletions" | "binary" | "revision">;
export type FileGroup<F> = { key: string; name: string; entries: readonly F[] };

const number = new Intl.NumberFormat("en-US").format;
const count = (n: number, one: string) => `${number(n)} ${n === 1 ? one : `${one}s`}`;

/** "7 files · +214 −38 · only this ticket". A file that several tickets changed counts once. */
export function changesLine(files: readonly ReviewFile[], { running, tail }: { running: boolean; tail: string }) {
  const sum = (key: "additions" | "deletions") => number(files.reduce((n, f) => n + f[key], 0));
  return `${count(new Set(files.map(f => f.path)).size, "file")}${running ? " so far" : ""} · +${sum("additions")} −${sum("deletions")} · ${tail}`;
}

const OTHER = "other-";

/** The changes of a spec, one group per ticket. The same file can be in several, so each gets an id of its own. */
export function ticketGroups<F extends ReviewFile>(groups: readonly { ticket: number | null; repository: string; files: readonly F[] }[], tickets: readonly { id: number; title: string }[]): FileGroup<F & { id: string }>[] {
  return groups.map(({ ticket, repository, files }) => {
    const key = ticket === null ? `${OTHER}${repository}` : `T-${ticket}`;
    return { key, name: tickets.find(t => t.id === ticket)?.title ?? "Other changes", entries: files.map(f => ({ ...f, id: `${key}/${f.path}` })) };
  });
}

/** How many groups show before the rest folds into one row. */
const SHOWN = 3;
export const MORE_KEY = "group:more";

/** The rows beside the diff. A single unnamed group shows its folders right away. */
export function changesTree<F extends ReviewFile>(groups: readonly FileGroup<F>[]): TreeNode<F>[] {
  if (groups.length === 1 && !groups[0]!.name) return buildTree(groups[0]!.entries);
  const tickets = groups.filter(g => !g.key.startsWith(OTHER));
  const rest = tickets.slice(SHOWN);
  if (rest.length < 2) return buildGroups(groups);
  const more: TreeDirectory<F> = {
    type: "directory", key: MORE_KEY, name: `${rest.length} more tickets`, path: "", depth: 0,
    fileCount: rest.reduce((n, g) => n + g.entries.length, 0), children: buildGroups(rest, 1),
  };
  return [...buildGroups(tickets.slice(0, SHOWN)), more, ...buildGroups(groups.filter(g => g.key.startsWith(OTHER)))];
}

/** The rows for a filter text. Their keys are new, so a match never hides in a folded group. */
export function searchTree<F extends ReviewFile>(groups: readonly FileGroup<F>[], query: string): TreeNode<F>[] {
  const found = groups.map(g => ({ ...g, key: `found:${g.key}`, entries: filterEntries(g.entries, query, statusLabel) })).filter(g => g.entries.length > 0);
  return found.length === 1 && !found[0]!.name ? buildTree(found[0]!.entries, { keyPrefix: "found:" }) : buildGroups(found);
}

export type Note = { line: number; text: string };

/** The reviewer's notes per file id, for the files it names. */
export function notesOf(files: readonly ReviewFile[], look: readonly LookLine[]): Map<string, Note[]> {
  const notes = new Map<string, Note[]>();
  for (const { path, line, note } of look) {
    const target = lookTarget(files.map(f => f.path), path);
    const file = files.find(f => f.path === target);
    if (file) notes.set(fileId(file), [...notes.get(fileId(file)) ?? [], { line, text: note }]);
  }
  return notes;
}

/** Row numbers of the old and new side, next to each other: removed lines pair with the added ones that replace them. */
export function splitRows(lines: readonly PatchLine[]): { left: number | null; right: number | null }[] {
  const rows: { left: number | null; right: number | null }[] = [];
  for (let i = 0; i < lines.length;) {
    if (lines[i]!.prefix === " ") {
      rows.push({ left: i, right: i });
      i++;
      continue;
    }
    const { hunk } = lines[i]!;
    const run = (prefix: "-" | "+") => {
      const from = i;
      while (lines[i]?.prefix === prefix && lines[i]!.hunk === hunk) i++;
      return Array.from({ length: i - from }, (_, n) => from + n);
    };
    const [left, right] = [run("-"), run("+")];
    for (let n = 0; n < Math.max(left.length, right.length); n++) rows.push({ left: left[n] ?? null, right: right[n] ?? null });
  }
  return rows;
}
