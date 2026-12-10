// Turning a selection in bb's diff into the text "Add to chat" quotes.

/** `path:3` or `path:3-7` and the selected code, the shape bb's own Add to chat quotes. */
export function quoteFor(path: string, lines: { first: number; last: number } | null, text: string): string | null {
  const code = text.replace(/\s+$/, "");
  if (code.trim() === "") return null;
  if (!lines) return `${path}\n${code}`;
  const first = Math.min(lines.first, lines.last);
  const last = Math.max(lines.first, lines.last);
  return `${path}:${first === last ? first : `${first}-${last}`}\n${code}`;
}

export type DiffSelection = { text: string; lines: { first: number; last: number } | null; rect: DOMRect };

type WithSelection = ShadowRoot & { getSelection?: () => Selection | null };

/**
 * The text selected inside `container`'s diff, with the line numbers bb's diff
 * puts on each row (`data-line`), or null when nothing there is selected.
 * shortcut: reads the diff's shadow root through Chromium's ShadowRoot.getSelection, which bb's Electron and Chrome have; switch to getComposedRanges if bb ships on Safari or Firefox.
 */
export function readDiffSelection(container: HTMLElement): DiffSelection | null {
  const host = [...container.querySelectorAll("*")].find((e) => e.shadowRoot) ?? null;
  const selection = (host?.shadowRoot as WithSelection | null | undefined)?.getSelection?.() ?? document.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const text = selection.toString();
  if (text.trim() === "") return null;
  const lineOf = (node: Node | null) => {
    const el = node instanceof Element ? node : (node?.parentElement ?? null);
    const n = Number(el?.closest("[data-line]")?.getAttribute("data-line"));
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const first = lineOf(selection.anchorNode);
  const last = lineOf(selection.focusNode);
  return {
    text,
    lines: first !== null && last !== null ? { first, last } : null,
    rect: selection.getRangeAt(0).getBoundingClientRect(),
  };
}
