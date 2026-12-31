// F7 / Shift+F7 over the rendered combined diff. bb's diff renderer draws
// lines inside open shadow roots and marks each with `data-line-type`
// (`context`, `change-addition`, `change-deletion`, …); a change starts where a
// change line follows a non-change line.

function lineRoots(section: Element): ParentNode[] {
  const roots: ParentNode[] = [section];
  for (const el of section.querySelectorAll("*")) {
    if (el.shadowRoot) roots.push(el.shadowRoot);
  }
  return roots;
}

function changeStarts(section: Element): Element[] {
  const starts: Element[] = [];
  for (const root of lineRoots(section)) {
    let previousWasChange = false;
    for (const line of root.querySelectorAll("[data-line-type]")) {
      const isChange = (line.getAttribute("data-line-type") ?? "").startsWith("change");
      if (isChange && !previousWasChange) starts.push(line);
      previousWasChange = isChange;
    }
  }
  return starts;
}

/**
 * Scroll offset of the next (`direction` 1) or previous (-1) change, or null.
 * A section whose patch has not rendered yet counts as one change at its top,
 * so F7 walks into it and the lazy loader fills it in. `headerPx` is the height
 * of the sticky file header the change must stay clear of.
 */
export function nextChangeOffset(scroller: HTMLElement, direction: 1 | -1, headerPx: number): number | null {
  const scrollerTop = scroller.getBoundingClientRect().top;
  const offsets: number[] = [];
  for (const section of scroller.querySelectorAll<HTMLElement>("section[data-path]")) {
    if (section.dataset.collapsed === "true") continue;
    const starts = changeStarts(section);
    if (starts.length === 0) {
      if (!section.querySelector("[data-rendered]")) offsets.push(section.offsetTop);
      continue;
    }
    for (const start of starts) {
      offsets.push(start.getBoundingClientRect().top - scrollerTop + scroller.scrollTop - headerPx);
    }
  }
  const current = scroller.scrollTop;
  if (direction === 1) return offsets.find((offset) => offset > current + 2) ?? null;
  for (let i = offsets.length - 1; i >= 0; i -= 1) {
    if (offsets[i]! < current - 2) return offsets[i]!;
  }
  return null;
}
