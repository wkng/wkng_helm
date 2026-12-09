// Which thread the combined-diff popup is open for. The header button and the
// palette command write it; the app overlay reads it.
import { useSyncExternalStore } from "react";

let openThreadId: string | null = null;
const listeners = new Set<() => void>();

function set(next: string | null) {
  if (next === openThreadId) return;
  openThreadId = next;
  listeners.forEach((listener) => listener());
}

export const openPopup = (threadId: string) => set(threadId);
export const closePopup = () => set(null);
export const togglePopup = (threadId: string) => set(openThreadId === threadId ? null : threadId);

export function usePopupThreadId(): string | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => openThreadId,
  );
}
