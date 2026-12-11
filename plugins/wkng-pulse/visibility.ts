export type Mode = "always" | "auto" | "hidden";

export function visible(mode: Mode, running: boolean, highest: number) {
  return mode === "always" || (mode === "auto" && (running || highest >= 70));
}

const key = "wkng-pulse:visibility";
const changed = "wkng-pulse:changed";
const toggle = "wkng-pulse:toggle";

export function getMode(): Mode {
  const saved = localStorage.getItem(key);
  return saved === "auto" || saved === "hidden" ? saved : "always";
}

export function setMode(mode: Mode) {
  localStorage.setItem(key, mode);
  window.dispatchEvent(new Event(changed));
}

export function subscribe(listener: () => void) {
  window.addEventListener(changed, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(changed, listener);
    window.removeEventListener("storage", listener);
  };
}

// The focused pane knows whether Auto is currently expanded.
export function toggleThread(threadId: string | null) {
  window.dispatchEvent(new CustomEvent(toggle, { detail: threadId }));
}

export function onToggle(threadId: string, callback: () => void) {
  function handle(event: Event) {
    if ((event as CustomEvent).detail === threadId) callback();
  }
  window.addEventListener(toggle, handle);
  return () => window.removeEventListener(toggle, handle);
}
