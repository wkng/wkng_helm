import { useEffect, useSyncExternalStore, type RefObject } from "react";

/** The same width as Tailwind's `max-md`, and where bb itself changes to its phone layout. A narrow pane on a computer is not a phone. */
const query = matchMedia("(width < 48rem)");
const subscribe = (changed: () => void) => {
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
};
export const usePhone = () => useSyncExternalStore(subscribe, () => query.matches);

/** bb makes the page shorter while the keyboard is open. What the user types in has to stay in sight then. */
export function useFieldInSight(frame: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      const field = document.activeElement;
      if (field instanceof HTMLTextAreaElement && frame.current!.contains(field)) field.scrollIntoView({ block: "nearest" });
    });
    observer.observe(frame.current!);
    return () => observer.disconnect();
  }, [frame]);
}
