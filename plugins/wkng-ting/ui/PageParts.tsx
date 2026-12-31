// What the page of a spec and the page of a ticket share: the frame, the buttons and the "⋯" menu.
// Sizes follow boards 2, 3 and 8 of the Paper page "Ting board · all states".
import { UrlLink, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { cn } from "@/lib/utils";
import { control, focus, Glyph, secondary } from "./Overview";
import type { Action, Heading, LowQuestion, Tone } from "./page";
import { accentText } from "./ui";

export const toneText: Record<Tone, string> = {
  plain: "text-foreground", secondary, accent: accentText, success: "text-success", warning: "text-warning", danger: "text-destructive",
};
const strong = "text-[var(--ting-text-strong,var(--foreground))]";
const raised = "bg-[var(--ting-control-active,var(--secondary))]";
export const chevronRight = "M5.5 3.5L9 7l-3.5 3.5";

export function Back({ label, onClick }: { label: string; onClick(): void }) {
  return (
    <button type="button" onClick={onClick} className={cn("flex max-w-full items-center gap-1.5 self-start rounded-sm text-[13px] leading-4 hover:text-foreground", secondary, focus)}>
      <Glyph d="M8.5 3.5L5 7l3.5 3.5" />
      <span className="truncate">{label}</span>
    </button>
  );
}

export function PageHeader({ back, title, sub, actions, alert }: { back: ReactNode; title: string; sub?: ReactNode; actions?: ReactNode; alert?: ReactNode }) {
  return (
    <header className="flex flex-col gap-3.5">
      {back}
      <div className="flex flex-col items-start gap-5 @min-[1000px]:flex-row @min-[1000px]:justify-between @min-[1000px]:gap-10">
        <div className="flex min-w-0 flex-col gap-2">
          <h1 className={cn("text-[32px] leading-9.5 font-semibold tracking-[-0.028em] wrap-anywhere", strong)}>{title}</h1>
          {sub && <p className={cn("text-[14px] leading-5", secondary)}>{sub}</p>}
        </div>
        {actions && <div className="relative flex w-full flex-wrap items-center gap-2.5 @min-[1000px]:w-auto @min-[1000px]:shrink-0">{actions}</div>}
      </div>
      {alert}
    </header>
  );
}

export function PageFrame({ heading, gap, children, ...header }: {
  back: ReactNode; title: string; heading?: Heading; actions?: ReactNode; alert?: ReactNode;
  /** Between the header and what follows, on a wide screen. */
  gap: string; children: ReactNode;
}) {
  return (
    <div className="@container h-full overflow-y-auto">
      <div className={cn("flex min-h-full flex-col gap-7 px-4 pt-6 pb-12 @min-[1000px]:px-10 @min-[1000px]:pt-7", gap)}>
        <PageHeader {...header} sub={heading && <>
          <span className={cn("font-medium", toneText[heading.tone])}>{heading.label}</span>
          {heading.details.map(detail => ` · ${detail}`)}
        </>} />
        {children}
      </div>
    </div>
  );
}

const button = cn("shrink-0 rounded-md px-4 py-[9px] text-[13px] leading-4 disabled:opacity-50", focus);
export const buttonLook = (primary?: true) => primary
  ? cn(button, "bg-primary font-semibold text-primary-foreground hover:bg-primary/90")
  : cn(button, raised, "font-medium text-foreground hover:bg-accent");

/** `act` does what this page has to do itself; links and threads open from here. */
export function ActionButton({ action, busy, act, className }: { action: Action; busy: boolean; act(action: Action): void; className?: string }) {
  const navigate = useBbNavigate();
  if (action.do === "link") return <UrlLink href={action.url} className={className ?? buttonLook(action.primary)}>{action.label}</UrlLink>;
  const opens = action.do === "thread" || action.do === "view" || action.do === "code" || action.do === "evidence" || action.do === "readReview" || action.do === "edit" || action.do === "changes";
  return (
    <button type="button" disabled={busy && !opens} className={className ?? buttonLook(action.primary)}
      onClick={() => action.do === "thread" ? navigate.toThread(action.thread) : act(action)}>
      {action.label}
    </button>
  );
}

export const notice = "flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg bg-popover px-4.5 py-3.5";

/** Asks before work starts by hand with few tokens left. It takes focus, since the button that opened it is above, and gives it back. */
export function AskLow({ question, busy, wait, start }: { question: LowQuestion; busy: boolean; wait(): void; start(): void }) {
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    box.current?.focus();
    return () => opener?.focus();
  }, []);
  return (
    <section ref={box} tabIndex={-1} role="group" aria-label={question.title} className={cn(notice, "outline-none")}>
      <div className="flex min-w-0 flex-col gap-0.5 text-[14px] leading-5">
        <p className="font-semibold wrap-anywhere">{question.title}</p>
        <p className={cn("wrap-anywhere", secondary)}>{question.text}</p>
      </div>
      <div className="flex flex-wrap gap-2.5">
        <button type="button" disabled={busy} onClick={wait} className={buttonLook()}>{question.wait}</button>
        <button type="button" disabled={busy} onClick={start} className={buttonLook(true)}>Start anyway</button>
      </div>
    </section>
  );
}

/** One of a few choices, as on the "One ticket | Whole spec" control. */
export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange(value: T): void }) {
  return (
    <div role="group" aria-label={label} className={cn("flex shrink-0 gap-0.5 rounded-md p-[3px]", control)}>
      {options.map(([id, text]) => (
        <button key={id} type="button" aria-pressed={value === id} onClick={() => onChange(id)}
          className={cn("rounded-[7px] px-3 py-1.5 text-[13px] leading-4", focus,
            value === id ? "bg-[var(--ting-control-active,var(--background))] font-medium text-foreground" : cn(secondary, "hover:text-foreground"))}>
          {text}
        </button>
      ))}
    </div>
  );
}

/** `disabled`: why it can't be chosen now, shown instead of `text`. */
export type MenuItem = { label: string; text: string; danger?: true; disabled?: string | false; choose(): void };

/** The "⋯" button. Arrow keys move through the menu, Escape closes it. */
export function MoreMenu({ items, trigger }: { items: MenuItem[]; trigger: RefObject<HTMLButtonElement | null> }) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const choices = () => [...menu.current!.querySelectorAll<HTMLButtonElement>("[role=menuitem]")];
  useEffect(() => {
    if (open) choices()[0]?.focus();
  }, [open]);
  function onKeyDown(e: KeyboardEvent) {
    const all = choices();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = e.key === "ArrowDown" ? (at + 1) % all.length : e.key === "ArrowUp" ? (at - 1 + all.length) % all.length
      : e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : null;
    if (to !== null) {
      e.preventDefault();
      all[to]?.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    } else if (e.key === "Tab") setOpen(false);
  }
  return (
    <div className="@min-[1000px]:relative" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <button ref={trigger} type="button" aria-label="More actions" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)} onKeyDown={e => { if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); } }} className={buttonLook()}>⋯</button>
      {open && (
        <div ref={menu} id={id} role="menu" aria-label="More actions" onKeyDown={onKeyDown}
          className={cn("absolute top-full left-0 z-20 mt-2.5 flex w-75 max-w-[calc(100vw-2rem)] flex-col rounded-lg border border-input p-1.5 shadow-[0_16px_40px_#00000099] @min-[1000px]:right-0 @min-[1000px]:left-auto", control)}>
          {items.map(item => (
            <div key={item.label} className="contents">
              {item.danger && <div role="separator" className="h-px shrink-0 bg-input" />}
              <button type="button" role="menuitem" tabIndex={-1} aria-disabled={!!item.disabled}
                onClick={() => {
                  if (item.disabled) return;
                  setOpen(false);
                  trigger.current?.focus();
                  item.choose();
                }}
                className={cn("flex flex-col gap-0.5 rounded-sm px-3 py-2.5 text-left outline-none hover:bg-[var(--ting-control-active,var(--accent))] focus-visible:bg-[var(--ting-control-active,var(--accent))] focus-visible:ring-2 focus-visible:ring-ring", item.disabled && "opacity-50")}>
                <span className={cn("text-[13px] leading-4 font-medium", item.danger && "text-destructive")}>{item.label}</span>
                <span className={cn("text-[12px] leading-4", secondary)}>{item.disabled || item.text}</span>
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Gives focus back to the "⋯" button when the form it opened closes. */
export function useReturnFocus(away: boolean, target: RefObject<HTMLButtonElement | null>) {
  const was = useRef(false);
  useEffect(() => {
    if (was.current && !away) target.current?.focus();
    was.current = away;
  }, [away]);
}
