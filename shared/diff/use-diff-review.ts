// How a long diff behaves: sections load near the viewport, the current file
// follows the scroll, jumps stay on target, viewed files fold, and the
// keyboard walks files and changes. Each plugin draws its own sections.
//
// The page draws one `<section data-path={fileId} data-collapsed>` per file in
// the scroller, with `data-section-toggle` on the control Tab should land on.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { nextChangeOffset } from "./change-navigation";
import { fileId, type ListedFile } from "./tree-model";

/** Patches load for sections within this distance of the viewport. */
const PRELOAD_MARGIN = "1500px 0px";
/** How long a jump keeps its target pinned while sections above it load. */
const ANCHOR_HOLD_MS = 1500;
const TABBABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]';

export function useDiffReview<F extends ListedFile>({
  ordered,
  viewedIds,
  setViewed,
  headerPx,
}: {
  ordered: readonly F[];
  viewedIds: ReadonlySet<string>;
  setViewed: (file: F, viewed: boolean) => void;
  /** Height of a section's sticky header. */
  headerPx: number;
}) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const [nearIds, setNearIds] = useState<ReadonlySet<string>>(() => new Set());
  const [expandOverride, setExpandOverride] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [activeId, setActiveId] = useState<string | null>(null);
  const anchorRef = useRef<{ id: string; until: number } | null>(null);
  /**
   * While a jump's target is loading, sections that come near wait here: each
   * new key restarts the in-flight patch read, which kept the target blank.
   */
  const heldRef = useRef<{ target: string; ids: Set<string> } | null>(null);
  const addNear = useCallback((ids: Iterable<string>) => {
    setNearIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.add(id);
      return next.size === prev.size ? prev : next;
    });
  }, []);
  const releaseHeld = useCallback(() => {
    const held = heldRef.current;
    heldRef.current = null;
    if (held) addNear(held.ids);
  }, [addNear]);
  const onBodySettled = useCallback(
    (id: string) => {
      if (heldRef.current?.target === id) releaseHeld();
    },
    [releaseHeld],
  );

  const onToggleViewed = useCallback(
    (file: F, nowViewed: boolean) => {
      // A viewed file collapses; un-viewing reopens it.
      setExpandOverride((prev) => {
        const next = new Map(prev);
        next.delete(fileId(file));
        return next;
      });
      setViewed(file, nowViewed);
    },
    [setViewed],
  );

  const isCollapsed = useCallback(
    (id: string) => {
      const override = expandOverride.get(id);
      return override === undefined ? viewedIds.has(id) : !override;
    },
    [expandOverride, viewedIds],
  );
  const onToggleCollapsed = useCallback(
    (id: string) => setExpandOverride((prev) => new Map(prev).set(id, isCollapsed(id))),
    [isCollapsed],
  );

  // Lazy sections: a section's patch loads once it comes near the viewport.
  useEffect(() => {
    if (!scroller) return;
    const observer = new IntersectionObserver(
      (records) => {
        const entering = records.filter((r) => r.isIntersecting).map((r) => (r.target as HTMLElement).dataset.path!);
        if (entering.length === 0) return;
        const held = heldRef.current;
        if (held) entering.forEach((id) => held.ids.add(id));
        else addNear(entering);
      },
      { root: scroller, rootMargin: PRELOAD_MARGIN },
    );
    scroller.querySelectorAll("section[data-path]").forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [scroller, ordered, addNear]);

  const sectionElement = useCallback(
    (id: string) => scroller?.querySelector<HTMLElement>(`section[data-path="${CSS.escape(id)}"]`) ?? null,
    [scroller],
  );

  const scrollToFile = useCallback(
    (id: string) => {
      const el = sectionElement(id);
      if (!scroller || !el) return;
      scroller.scrollTop = el.offsetTop;
    },
    [scroller, sectionElement],
  );

  // Scroll sync: the current file is the last section whose top has passed the viewport top.
  const updateActive = useCallback(() => {
    if (!scroller) return;
    const anchor = anchorRef.current;
    if (anchor && anchor.until > performance.now()) {
      scrollToFile(anchor.id);
      setActiveId(anchor.id);
      return;
    }
    const sections = scroller.querySelectorAll<HTMLElement>("section[data-path]");
    const top = scroller.scrollTop + 4;
    let lo = 0;
    let hi = sections.length - 1;
    let found = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (sections[mid]!.offsetTop <= top) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    setActiveId(sections[found]?.dataset.path ?? null);
  }, [scroller, scrollToFile]);

  useEffect(() => {
    if (!scroller) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(updateActive);
    };
    // A user scroll releases a jump's pinned target.
    const release = () => {
      anchorRef.current = null;
      releaseHeld();
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    scroller.addEventListener("wheel", release, { passive: true });
    scroller.addEventListener("touchstart", release, { passive: true });
    scroller.addEventListener("pointerdown", release, { passive: true });
    // Sections above a jump target change height as their patches load.
    const content = scroller.firstElementChild;
    const resizeObserver = new ResizeObserver(onScroll);
    if (content) resizeObserver.observe(content);
    updateActive();
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", onScroll);
      scroller.removeEventListener("wheel", release);
      scroller.removeEventListener("touchstart", release);
      scroller.removeEventListener("pointerdown", release);
      resizeObserver.disconnect();
    };
  }, [scroller, updateActive, releaseHeld]);

  const navigateToFile = useCallback(
    (id: string) => {
      setExpandOverride((prev) => (isCollapsed(id) ? new Map(prev).set(id, true) : prev));
      if (!nearIds.has(id)) {
        releaseHeld();
        heldRef.current = { target: id, ids: new Set() };
        addNear([id]);
      }
      anchorRef.current = { id, until: performance.now() + ANCHOR_HOLD_MS };
      setActiveId(id);
      requestAnimationFrame(() => scrollToFile(id));
    },
    [isCollapsed, scrollToFile, nearIds, releaseHeld, addNear],
  );

  // Tab between the tree and the current file. The browser's own order would
  // land on the first rendered file and scroll the diff away from the reader.
  const onTab = (event: ReactKeyboardEvent<HTMLElement>) => {
    const focused = document.activeElement;
    if (!root || !scroller || !(focused instanceof HTMLElement)) return;
    const activeToggle = activeId
      ? sectionElement(activeId)?.querySelector<HTMLElement>("[data-section-toggle]")
      : null;
    if (event.shiftKey) {
      if (focused !== activeToggle) return;
      const treeRow = root.querySelector<HTMLElement>('[role="tree"] [tabindex="0"]');
      if (!treeRow) return;
      event.preventDefault();
      treeRow.focus();
      return;
    }
    if (!activeToggle || scroller.contains(focused)) return;
    const tabbable = [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter(
      (el) => el.tabIndex >= 0 && el.getClientRects().length > 0,
    );
    const next = tabbable[tabbable.indexOf(focused) + 1];
    if (!next || !scroller.contains(next)) return;
    event.preventDefault();
    activeToggle.focus({ preventScroll: true });
  };

  /** Jumps to the next (or previous) file not marked Viewed, wrapping around. */
  const goToUnviewed = (direction: 1 | -1) => {
    const from = activeId ? ordered.findIndex((file) => fileId(file) === activeId) : -1;
    for (let step = 1; step <= ordered.length; step++) {
      const file = ordered[(((from + direction * step) % ordered.length) + ordered.length) % ordered.length]!;
      if (!viewedIds.has(fileId(file))) return navigateToFile(fileId(file));
    }
  };

  // F7 / Shift+F7: next / previous change across the whole combined diff.
  // N / Shift+N: next / previous file not marked Viewed.
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key === "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey) return onTab(event);
    const typing = event.target instanceof HTMLElement && event.target.closest("input, textarea, select, [contenteditable]");
    if ((event.key === "n" || event.key === "N") && !typing && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      goToUnviewed(event.shiftKey ? -1 : 1);
      return;
    }
    if (event.key !== "F7" || event.metaKey || event.ctrlKey || event.altKey || !scroller) return;
    event.preventDefault();
    anchorRef.current = null;
    const offset = nextChangeOffset(scroller, event.shiftKey ? -1 : 1, headerPx);
    if (offset !== null) scroller.scrollTop = offset;
  };

  const viewedCount = useMemo(() => ordered.filter((file) => viewedIds.has(fileId(file))).length, [ordered, viewedIds]);

  return {
    root,
    setRoot,
    setScroller,
    nearIds,
    activeId,
    viewedCount,
    isCollapsed,
    onToggleCollapsed,
    onToggleViewed,
    onBodySettled,
    navigateToFile,
    goToUnviewed,
    onKeyDown,
  };
}
