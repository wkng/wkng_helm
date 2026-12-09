// Resizable, persisted tree width, after Orca's
// use-combined-diff-file-tree-resize.ts and combined-diff-file-tree-width.ts.
import { useCallback, useEffect, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";

export const MIN_WIDTH = 200;
export const DEFAULT_WIDTH = 256;
const MAX_WIDTH = 640;
const MIN_DIFF_WIDTH = 200;
export const RESIZE_STEP = 16;
/** Shift multiplies the keyboard step, as in Orca. */
const SHIFT_MULTIPLIER = 2;

export function widthBounds(containerWidth: number): { min: number; max: number } {
  // A hidden pane measures 0: treat it as unknown so the stored width survives.
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return { min: MIN_WIDTH, max: MAX_WIDTH };
  const fittedMax = Math.min(MAX_WIDTH, containerWidth - MIN_DIFF_WIDTH);
  if (fittedMax >= MIN_WIDTH) return { min: MIN_WIDTH, max: fittedMax };
  const shared = Math.max(0, Math.floor(containerWidth / 2));
  return { min: shared, max: shared };
}

export function clampWidth(width: number, containerWidth: number): number {
  const { min, max } = widthBounds(containerWidth);
  return Math.min(max, Math.max(min, width));
}

function readStored(key: string): number {
  const raw = Number(localStorage.getItem(key));
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_WIDTH;
}

export function useTreeWidth(storageKey: string, container: HTMLElement | null) {
  const [stored, setStored] = useState(() => readStored(storageKey));
  const [containerWidth, setContainerWidth] = useState(0);

  useEffect(() => {
    if (!container) return;
    const measure = () => setContainerWidth(container.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [container]);

  const commit = useCallback(
    (next: number) => {
      setStored(next);
      localStorage.setItem(storageKey, String(Math.round(next)));
    },
    [storageKey],
  );

  // Clamp only what renders, so a narrow pane never overwrites the user's choice.
  const width = clampWidth(stored, containerWidth);
  const { min, max } = widthBounds(containerWidth);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const handle = event.currentTarget;
      handle.setPointerCapture(event.pointerId);
      const startX = event.clientX;
      const startWidth = width;
      const onMove = (move: PointerEvent) => {
        commit(clampWidth(startWidth + move.clientX - startX, containerWidth));
      };
      const onUp = () => {
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onUp);
        handle.removeEventListener("pointercancel", onUp);
      };
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onUp);
      handle.addEventListener("pointercancel", onUp);
    },
    [commit, containerWidth, width],
  );

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      event.stopPropagation();
      const direction = event.key === "ArrowLeft" ? -1 : 1;
      const step = RESIZE_STEP * (event.shiftKey ? SHIFT_MULTIPLIER : 1);
      commit(clampWidth(width + direction * step, containerWidth));
    },
    [commit, containerWidth, width],
  );

  return { width, min, max, onPointerDown, onKeyDown };
}
