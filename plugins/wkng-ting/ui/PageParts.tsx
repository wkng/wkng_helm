// What the page of a spec and the page of a ticket share: the frame, the buttons and the "⋯" menu.
// Sizes follow boards 2, 3 and 8 of the Paper page "Ting board · all states", and board 9 on a phone.
import { UrlLink, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { cn } from "@/lib/utils";
import { control, focus, focusInside, Glyph, secondary } from "./Overview";
import type { Action, Heading, LowQuestion, Tone } from "./page";
import { useFieldInSight, usePhone } from "./phone";
import { accentText } from "./ui";

export const toneText: Record<Tone, string> = {
  plain: "text-foreground", secondary, accent: accentText, success: "text-success", warning: "text-warning", danger: "text-destructive",
};
const strong = "text-[var(--ting-text-strong,var(--foreground))]";
const raised = "bg-[var(--ting-control-active,var(--secondary))]";
export const chevronRight = "M5.5 3.5L9 7l-3.5 3.5";

export function Back({ label, onClick }: { label: string; onClick(): void }) {
  return (
    <button type="button" onClick={onClick} className={cn("flex min-w-0 max-w-full items-center gap-1.5 self-start rounded-sm text-[13px] leading-4 hover:text-foreground", secondary, focus)}>
      <Glyph d="M8.5 3.5L5 7l3.5 3.5" />
      <span className="truncate">{label}</span>
    </button>
  );
}

/** A page on a phone: what scrolls, and the buttons below it. `scroller`: gets the part that scrolls. */
export function PhoneFrame({ bar, scroller, children }: { bar?: ReactNode; scroller?(el: HTMLElement | null): void; children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  useFieldInSight(frame);
  return (
    <div ref={frame} className="@container flex h-full flex-col">
      <div ref={scroller} className="relative min-h-0 flex-1 overflow-y-auto">
        <div className="flex flex-col gap-5.5 px-5 pt-2 pb-8">{children}</div>
      </div>
      {/* 34px below the buttons is where the home bar is. bb keeps what the phone needs of it free itself, and the page above the keyboard. */}
      {bar ? <footer className="flex shrink-0 flex-wrap gap-2.5 border-t border-border-hairline px-5 pt-3 pb-[max(0px,calc(34px-var(--bb-content-bottom-inset,0px)))] *:flex-1 *:rounded-lg *:px-3 *:py-[13px] *:text-center *:text-[15px] *:leading-5 *:whitespace-nowrap">
        {bar}
      </footer> : null}
    </div>
  );
}

export function PhoneHeader({ back, title, sub, menu, alert }: { back: ReactNode; title: string; sub?: ReactNode; menu?: ReactNode; alert?: ReactNode }) {
  return (
    <header className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-4">{back}{menu ? <div className="-my-2 shrink-0">{menu}</div> : null}</div>
      <h1 className={cn("text-[26px] leading-8 font-semibold tracking-[-0.024em] wrap-anywhere", strong)}>{title}</h1>
      {sub ? <p className={cn("text-[14px] leading-5", secondary)}>{sub}</p> : null}
      {alert}
    </header>
  );
}

/** What a phone shows in place of a page for editing or settings. */
export function ForDesktop({ title, back }: { title: string; back: ReactNode }) {
  return (
    <PhoneFrame>
      <PhoneHeader back={back} title={title} />
      <p className={cn("text-[15px] leading-5.5", secondary)}>This is for desktop. Open Ting on your computer to change it.</p>
    </PhoneFrame>
  );
}
/** The same for a choice in the "⋯" menu. */
export const onDesktop = "Only on desktop";

export function PageHeader({ back, title, sub, actions, alert }: { back: ReactNode; title: string; sub?: ReactNode; actions?: ReactNode; alert?: ReactNode }) {
  return (
    <header className="flex flex-col gap-3.5">
      {back}
      <div className="flex flex-col items-start gap-5 @min-[1000px]:flex-row @min-[1000px]:justify-between @min-[1000px]:gap-10">
        <div className="flex min-w-0 flex-col gap-2">
          <h1 className={cn("text-[32px] leading-9.5 font-semibold tracking-[-0.028em] wrap-anywhere", strong)}>{title}</h1>
          {sub ? <p className={cn("text-[14px] leading-5", secondary)}>{sub}</p> : null}
        </div>
        {actions ? <div className="relative flex w-full flex-wrap items-center gap-2.5 @min-[1000px]:w-auto @min-[1000px]:shrink-0">{actions}</div> : null}
      </div>
      {alert}
    </header>
  );
}

export function PageFrame({ heading, gap, phone, children, ...header }: {
  back: ReactNode; title: string; heading?: Heading; actions?: ReactNode; alert?: ReactNode;
  /** Between the header and what follows, on a wide screen. */
  gap: string; children: ReactNode;
  /** The buttons at the bottom of a phone, when they are others than `actions`, and the "⋯" menu. */
  phone?: { bar: ReactNode; menu: ReactNode };
}) {
  const sub = heading && <>
    <span className={cn("font-medium", toneText[heading.tone])}>{heading.label}</span>
    {heading.details.map(detail => ` · ${detail}`)}
  </>;
  if (usePhone()) return (
    <PhoneFrame bar={phone ? phone.bar : header.actions}>
      <PhoneHeader back={header.back} title={header.title} alert={header.alert} sub={sub} menu={phone?.menu} />
      {children}
    </PhoneFrame>
  );
  return (
    <div className="@container h-full overflow-y-auto">
      <div className={cn("flex min-h-full flex-col gap-7 px-4 pt-6 pb-12 @min-[1000px]:px-10 @min-[1000px]:pt-7", gap)}>
        <PageHeader {...header} sub={sub} />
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
    <div role="group" aria-label={label} className={cn("flex shrink-0 gap-0.5 rounded-md p-[3px] max-md:w-full max-md:rounded-lg", control)}>
      {options.map(([id, text]) => (
        <button key={id} type="button" aria-pressed={value === id} onClick={() => onChange(id)}
          className={cn("rounded-[7px] px-3 py-1.5 text-[13px] leading-4 max-md:flex-1 max-md:rounded-[9px] max-md:p-[9px] max-md:text-[14px] max-md:leading-5", focus,
            value === id ? "bg-[var(--ting-control-active,var(--background))] font-medium text-foreground" : cn(secondary, "hover:text-foreground"))}>
          {text}
        </button>
      ))}
    </div>
  );
}

/** `disabled`: why it can't be chosen now, shown instead of `text`. */
export type MenuItem = { label: string; text: string; danger?: true; disabled?: string | false; choose(): void };

const menuText: Partial<Record<Action["do"], string>> = {
  thread: "The chat with the agent", link: "On GitHub", pause: "Running tickets finish, no new ones start", stop: "Ends running work, keeps the code",
  run: "Starts what you approved", resume: "Starts what is left", retry: "Goes on from where it stopped",
};
/** The buttons that a phone has no room for. */
export function menuItems(actions: Action[], act: (action: Action) => void, navigate: ReturnType<typeof useBbNavigate>): MenuItem[] {
  return actions.map(action => ({ label: action.label, text: menuText[action.do] ?? "",
    choose: () => action.do === "thread" ? navigate.toThread(action.thread) : action.do === "link" ? navigate.openUrl(action.url) : act(action) }));
}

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
    <div className="max-md:relative @min-[1000px]:relative" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <button ref={trigger} type="button" aria-label="More actions" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)} onKeyDown={e => { if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); } }} className={cn(buttonLook(), "max-md:-mr-4 max-md:bg-transparent")}>⋯</button>
      {open ? (
        <div ref={menu} id={id} role="menu" aria-label="More actions" onKeyDown={onKeyDown}
          className={cn("absolute top-full left-0 z-20 mt-2.5 flex w-75 max-w-[calc(100vw-2rem)] flex-col rounded-lg border border-input p-1.5 shadow-[0_16px_40px_#00000099] max-md:right-0 max-md:left-auto max-md:max-h-[60dvh] max-md:overflow-y-auto @min-[1000px]:right-0 @min-[1000px]:left-auto", control)}>
          {items.map(item => (
            <div key={item.label} className="contents">
              {item.danger ? <div role="separator" className="h-px shrink-0 bg-input" /> : null}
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
      ) : null}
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

/** A row that opens another page. `note`: what is there. */
export function LinkRow({ label, note, tone, open }: { label: string; note: string; tone?: "warning"; open(): void }) {
  return (
    <button type="button" onClick={open} className={cn("flex h-12 w-full items-center gap-2.5 border-t border-border-hairline text-left hover:bg-accent/50", focusInside)}>
      <span className="flex-1 text-[14px] leading-5 max-md:text-[15px] max-md:leading-5.5">{label}</span>
      <span className={cn("shrink-0 text-[13px] leading-4", tone ? toneText[tone] : secondary)}>{note}</span>
      <Glyph d={chevronRight} />
    </button>
  );
}

/** A tick only for what is `confirmed`, with who said so. Otherwise a plain dot, which says nothing. */
export function CheckMark({ confirmed }: { confirmed: string | null }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" {...(confirmed ? { role: "img", "aria-label": confirmed } : { "aria-hidden": true })}
      className={cn("mt-0.5 shrink-0 max-md:mt-[3px]", confirmed ? "text-success" : "text-muted-foreground")}>
      {confirmed ? <path d="M3.5 8.3l3 3 6-6.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /> : <circle cx="8" cy="8" r="2" fill="currentColor" />}
    </svg>
  );
}
