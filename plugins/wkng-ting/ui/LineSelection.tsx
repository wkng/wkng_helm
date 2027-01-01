import { experimental_Icon as Icon } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState, type RefObject } from "react";
import { diffRoot, gutterRect, markHover, markRows, rowOf, rowRect, selectedRows } from "./selection";

// bb's line selection for a diff on a plugin page, where the SDK's Diff leaves it
// off: a + on the hovered line's number, drag over numbers or select code to choose
// lines, the diff's own marking, and bb's "Add to chat" pill above the first line.
// Pill classes and placement are copied from bb's selection menu.

export type Rows = { start: number; end: number };

// bb anchors the pill this far into the first line, or half its width if narrower.
const PILL_INSET_PX = 72;

export function useLineSelection(cardRef: RefObject<HTMLDivElement | null>, fileKey: string | null) {
  const [rows, setRows] = useState<Rows | null>(null);
  const [hover, setHover] = useState<{ row: number; rect: DOMRect } | null>(null);
  const [, setLayout] = useState(0);
  const anchor = useRef<number | null>(null);
  const root = () => (cardRef.current ? diffRoot(cardRef.current) : null);

  useEffect(() => setRows(null), [fileKey]);

  useEffect(() => {
    const r = root();
    if (r) markRows(r, rows);
  }, [rows, fileKey]);

  useEffect(() => {
    const r = root();
    if (r) markHover(r, hover?.row ?? null);
  }, [hover?.row, fileKey]);

  useEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const target = (e: Event) => e.composedPath()[0] as Element;
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || !target(e).closest?.("[data-column-number]")) return;
      const row = rowOf(target(e));
      if (row === null) return;
      e.preventDefault();
      anchor.current = row;
      setRows({ start: row, end: row });
    };
    const move = (e: PointerEvent) => {
      const row = rowOf(target(e));
      const r = root();
      setHover(row !== null && r ? { row, rect: gutterRect(r, row) ?? new DOMRect() } : null);
      if (anchor.current !== null && row !== null) setRows({ start: Math.min(anchor.current, row), end: Math.max(anchor.current, row) });
    };
    // Moving onto the + leaves the card but keeps the hover the + belongs to.
    const leave = (e: PointerEvent) => {
      if (!(e.relatedTarget as Element | null)?.closest?.("[data-line-plus]")) setHover(null);
    };
    const up = (e: PointerEvent) => {
      if (anchor.current !== null) {
        anchor.current = null;
        return;
      }
      // A click in the code without a text selection drops the chosen lines.
      if (!e.composedPath().includes(card)) return;
      const r = root();
      setRows(r ? selectedRows(r) : null);
    };
    // The pill and + are placed from row positions; scrolling moves the rows.
    const scroll = () => {
      setHover(null);
      setLayout((n) => n + 1);
    };
    card.addEventListener("pointerdown", down);
    card.addEventListener("pointermove", move);
    card.addEventListener("pointerleave", leave);
    window.addEventListener("pointerup", up);
    window.addEventListener("scroll", scroll, true);
    return () => {
      card.removeEventListener("pointerdown", down);
      card.removeEventListener("pointermove", move);
      card.removeEventListener("pointerleave", leave);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("scroll", scroll, true);
    };
  }, [fileKey]);

  /** The + on a line number starts a choice at that line, as bb's gutter button does. */
  const startAt = (row: number) => {
    anchor.current = row;
    setRows({ start: row, end: row });
  };
  /** Choose rows from outside the diff (a Where to look line). */
  const choose = (range: Rows) => {
    anchor.current = null;
    setRows(range);
  };
  const clear = () => {
    setRows(null);
    document.getSelection()?.removeAllRanges();
  };
  const r = root();
  const first = rows && r ? rowRect(r, rows.start) : null;
  /** Leaving the + for anywhere but the diff drops the hover. */
  const leavePlus = (to: EventTarget | null) => {
    if (!(to instanceof Node && cardRef.current?.contains(to))) setHover(null);
  };
  return { rows, hover: anchor.current === null ? hover : null, pillAt: first, startAt, choose, leavePlus, clear };
}

export function SelectionOverlay({
  pillAt,
  hover,
  onStart,
  onLeavePlus,
  onAddToChat,
}: {
  pillAt: DOMRect | null;
  hover: { row: number; rect: DOMRect } | null;
  onStart: (row: number) => void;
  onLeavePlus: (to: EventTarget | null) => void;
  onAddToChat: () => void;
}) {
  return (
    <>
      {hover && hover.rect.height > 0 ? (
        <button
          type="button"
          aria-label="Choose lines from here"
          data-line-plus=""
          onPointerLeave={(e) => onLeavePlus(e.relatedTarget)}
          onPointerDown={(e) => {
            e.preventDefault();
            onStart(hover.row);
          }}
          style={{ position: "fixed", top: hover.rect.top + hover.rect.height / 2, left: hover.rect.right, transform: "translate(-50%, -50%)" }}
          className="z-40 flex size-5 items-center justify-center rounded-[4px] bg-blue-500 text-white shadow-sm"
        >
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
            <path d="M6 2v8M2 6h8" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
          </svg>
        </button>
      ) : null}
      {pillAt && pillAt.bottom > 0 && pillAt.top < window.innerHeight ? (
        <div
          role="group"
          aria-label="Selection actions"
          style={{
            position: "fixed",
            top: pillAt.top - 6,
            left: pillAt.left + Math.min(PILL_INSET_PX, pillAt.width / 2),
            transform: "translate(-50%, -100%)",
          }}
          className="pointer-events-auto z-50 flex w-auto items-center gap-0.5 rounded-md border bg-popover p-0.5 text-popover-foreground shadow-md outline-none"
        >
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onAddToChat}
            className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-xs text-foreground transition-colors select-none hover:bg-surface-recessed focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
          >
            <Icon name="MessageSquarePlus" className="size-3.5 text-muted-foreground" aria-hidden />
            Add to chat
          </button>
        </div>
      ) : null}
    </>
  );
}
