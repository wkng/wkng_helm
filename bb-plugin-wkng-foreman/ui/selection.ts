// Line selection in bb's diff for "Add to chat", as combined-diff gets it from bb
// inside a thread: the chosen lines are marked with the diff's own
// `data-selected-line` styling and quoted as a small patch, the shape bb quotes.

export type PatchLine = { hunk: number; prefix: "+" | "-" | " "; text: string; oldLine: number | null; newLine: number | null };

/** The hunk lines of a single-file unified patch, in the order bb's diff numbers its rows (`data-line-index`). */
export function patchLines(patch: string): PatchLine[] {
  const out: PatchLine[] = [];
  let hunk = -1;
  let oldLine = 0;
  let newLine = 0;
  for (const raw of patch.split("\n")) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (header) {
      hunk += 1;
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      continue;
    }
    if (hunk < 0 || raw.startsWith("\\")) continue;
    const prefix = raw[0];
    if (prefix === "+") out.push({ hunk, prefix, text: raw.slice(1), oldLine: null, newLine: newLine++ });
    else if (prefix === "-") out.push({ hunk, prefix, text: raw.slice(1), oldLine: oldLine++, newLine: null });
    else if (prefix === " " || raw === "") out.push({ hunk, prefix: " ", text: raw.slice(1), oldLine: oldLine++, newLine: newLine++ });
  }
  // A patch ending in a newline leaves one empty "context" line that is not in the diff.
  if (patch.endsWith("\n") && out.at(-1)?.text === "" && out.at(-1)?.prefix === " ") out.pop();
  return out;
}

/** The row showing line `line` of the changed file (its new side), or null when the patch doesn't show it. */
export function rowOfLine(lines: readonly PatchLine[], line: number): number | null {
  const row = lines.findIndex((l) => l.newLine === line);
  return row < 0 ? null : row;
}

/** Rows `start`..`end` of the patch as their own small patch: path headers, a hunk header per hunk, the lines. */
export function diffQuote(path: string, lines: readonly PatchLine[], start: number, end: number): string | null {
  const from = Math.max(0, Math.min(start, end));
  const to = Math.min(lines.length - 1, Math.max(start, end));
  if (to < from) return null;
  const out = [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`];
  let i = from;
  while (i <= to) {
    let j = i;
    while (j + 1 <= to && lines[j + 1]!.hunk === lines[i]!.hunk) j += 1;
    const group = lines.slice(i, j + 1);
    const before = lines.slice(0, i).reverse();
    const oldStart = group.find((l) => l.oldLine !== null)?.oldLine ?? before.find((l) => l.oldLine !== null)?.oldLine ?? 0;
    const newStart = group.find((l) => l.newLine !== null)?.newLine ?? before.find((l) => l.newLine !== null)?.newLine ?? 0;
    const oldCount = group.filter((l) => l.prefix !== "+").length;
    const newCount = group.filter((l) => l.prefix !== "-").length;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`, ...group.map((l) => `${l.prefix}${l.text}`));
    i = j + 1;
  }
  return out.join("\n");
}

// DOM side. shortcut: reads bb's diff internals (its shadow root, `data-line-index`,
// `data-selected-line`) because the SDK's Diff only offers line selection inside a
// thread; switch to an SDK selection prop if bb adds one for plugin pages.

type WithSelection = ShadowRoot & { getSelection?: () => Selection | null };

export const diffRoot = (container: HTMLElement): ShadowRoot | null => container.querySelector("diffs-container")?.shadowRoot ?? null;

/** The patch row an element of the diff belongs to (a code line or its line number). */
export function rowOf(node: Node | null): number | null {
  const el = node instanceof Element ? node : (node?.parentElement ?? null);
  const index = el?.closest("[data-line-index]")?.getAttribute("data-line-index")?.split(",")[0];
  const n = Number(index);
  return index !== undefined && Number.isInteger(n) ? n : null;
}

/**
 * Rows covered by the text selected in the diff, or null.
 * shortcut: ShadowRoot.getSelection is Chromium's (bb's Electron, Chrome); use getComposedRanges if bb ships on Safari or Firefox.
 */
export function selectedRows(root: ShadowRoot): { start: number; end: number } | null {
  const selection = (root as WithSelection).getSelection?.() ?? null;
  if (!selection || selection.isCollapsed || selection.toString().trim() === "") return null;
  const a = rowOf(selection.anchorNode);
  const b = rowOf(selection.focusNode);
  return a === null || b === null ? null : { start: Math.min(a, b), end: Math.max(a, b) };
}

/** Marks rows `start`..`end` (code and line numbers) with the diff's own selected-line styling; null clears. */
export function markRows(root: ShadowRoot, range: { start: number; end: number } | null) {
  for (const el of root.querySelectorAll("[data-selected-line]")) el.removeAttribute("data-selected-line");
  if (!range) return;
  for (const el of root.querySelectorAll("[data-line-index]")) {
    const row = rowOf(el);
    if (row === null || row < range.start || row > range.end) continue;
    el.setAttribute("data-selected-line", range.start === range.end ? "single" : row === range.start ? "first" : row === range.end ? "last" : "");
  }
}

/** A row's code line, once the diff has drawn it. */
export function rowElement(root: ShadowRoot, row: number): Element | null {
  return [...root.querySelectorAll("[data-content] > [data-line-index]")].find((e) => rowOf(e) === row) ?? null;
}

/** Where to put the Add to chat pill: under the last selected code row. */
export function rowRect(root: ShadowRoot, row: number): DOMRect | null {
  return rowElement(root, row)?.getBoundingClientRect() ?? null;
}

/** A row's line-number cell, where bb puts its + button. */
export function gutterRect(root: ShadowRoot, row: number): DOMRect | null {
  const el = [...root.querySelectorAll("[data-gutter] > [data-line-index]")].find((e) => rowOf(e) === row);
  return el?.getBoundingClientRect() ?? null;
}

/** Tints the hovered row's line number, as bb's diff does under the pointer; null clears. */
export function markHover(root: ShadowRoot, row: number | null) {
  for (const el of root.querySelectorAll("[data-gutter] > [data-hovered]")) el.removeAttribute("data-hovered");
  if (row === null) return;
  [...root.querySelectorAll("[data-gutter] > [data-line-index]")].find((e) => rowOf(e) === row)?.setAttribute("data-hovered", "");
}
