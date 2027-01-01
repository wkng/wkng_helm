import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { experimental_threadDisplayTitle, experimental_usePluginId, experimental_useThread } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { CombinedDiffForEnvironment } from "./CombinedDiff";
import { closePopup, usePopupThreadId } from "./popup-store";

/**
 * The combined diff in a large dialog over the thread. It mounts from the
 * thread's own pane and portals to the page, so it keeps the thread context
 * that turns on bb's line selection "Add to chat" in the diffs.
 */
export function CombinedDiffPopup({ threadId }: { threadId: string }) {
  if (usePopupThreadId() !== threadId) return null;
  return createPortal(<PopupDialog threadId={threadId} />, document.body);
}

function PopupDialog({ threadId }: { threadId: string }) {
  const state = experimental_useThread(threadId);
  const pluginId = experimental_usePluginId();
  const dialogRef = useRef<HTMLDivElement>(null);

  // Focus stays in the dialog while it is open. bb's Add to chat focuses the
  // thread's message box, which sits hidden behind the dialog. Declared before
  // the restore below, so it is removed before focus goes back on close.
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      const dialog = dialogRef.current;
      const target = event.target;
      if (!dialog || !(target instanceof Element) || dialog.contains(target)) return;
      // bb's own overlays (the Add to chat pill, menus, toasts) live outside the dialog.
      if (target.closest("[data-bb-portaled-overlay], [data-radix-popper-content-wrapper], [data-sonner-toaster]")) return;
      dialog.focus({ preventScroll: true });
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, []);

  // Focus moves into the dialog and returns to where it was on close.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.focus();
    return () => previous?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        closePopup();
      } else if (event.key === "Tab" && !event.defaultPrevented) {
        trapTab(event, dialogRef.current);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const environmentId = state.status === "ready" ? state.thread.environmentId : null;
  const title = state.status === "ready" ? experimental_threadDisplayTitle(state.thread) : null;

  const heading = (
    <span className="flex min-w-0 shrink items-center gap-1.5 border-r border-border pr-2.5">
      <Icon name="FileDiff" aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="shrink-0 font-medium text-foreground">Combined diff</span>
      {title ? <span className="max-w-[24ch] truncate text-muted-foreground">{title}</span> : null}
    </span>
  );
  const closeButton = (
    <button
      type="button"
      aria-label="Close combined diff"
      title="Close (Esc)"
      data-testid="combined-diff-popup-close"
      onClick={closePopup}
      className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <Icon name="X" aria-hidden className="size-4" />
    </button>
  );

  return (
    <div
      // The plugin's styles are scoped to its own root; this portal sits
      // outside it, so it carries the same marker.
      data-bb-plugin={pluginId}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-[3vh]"
      onMouseDown={closePopup}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Combined diff"
        tabIndex={-1}
        data-testid="combined-diff-popup"
        className="flex h-full w-full max-w-[1800px] flex-col overflow-hidden rounded-lg border border-border bg-background text-foreground shadow-2xl outline-none"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="min-h-0 flex-1">
          {state.status === "ready" && environmentId !== null ? (
            <CombinedDiffForEnvironment environmentId={environmentId} active chrome={{ title: heading, end: closeButton }} />
          ) : (
            <div className="flex h-full flex-col">
              <div className="flex shrink-0 items-center gap-2 border-b border-border px-2 py-1.5 text-xs">
                {heading}
                <span className="flex-1" />
                {closeButton}
              </div>
              <p className="p-4 text-sm text-muted-foreground">
                {state.status === "loading"
                  ? "Loading thread…"
                  : state.status !== "ready"
                    ? "Couldn't read this thread."
                    : "This thread has no environment, so there is no diff."}
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Keeps Tab and Shift+Tab inside the dialog while it is open. */
function trapTab(event: KeyboardEvent, dialog: HTMLElement | null) {
  if (!dialog) return;
  const focusable = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
  if (focusable.length === 0) return;
  const first = focusable[0]!;
  const last = focusable.at(-1)!;
  const current = document.activeElement;
  const outside = !dialog.contains(current);
  if (event.shiftKey && (current === first || current === dialog || outside)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (current === last || outside)) {
    event.preventDefault();
    first.focus();
  }
}
