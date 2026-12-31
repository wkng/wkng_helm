// The pieces every Ting view is built from, sized as in the Paper "B · Spec-first" Buildable designs.
// Colours are bb's semantic variables, which TingRoot sets to the Paper tokens in dark mode.
// The --ting-* variables exist only in dark mode; each use names its light-mode fallback.
import { experimental_useCodeTheme } from "@get-bb/plugin-sdk/app";
import type { ButtonHTMLAttributes, KeyboardEvent, ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { Status } from "./status";
import { tingThemeVars } from "./theme";

/** Uppercase section label: "WHAT TO BUILD", "LINKS", "SOURCE · 34". */
export function SectionLabel({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn("text-[11px] leading-3.5 font-semibold tracking-[0.06em] text-muted-foreground uppercase", className)}>{children}</div>;
}

/** Chip beside a ticket's title (design B3): its status or a label; `className` styles the text. */
export function Chip({ icon, className, children }: { icon?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <span className="flex shrink-0 items-center gap-1.5 rounded-[7px] border border-[var(--ting-control-border,var(--border))] bg-[var(--ting-control,transparent)] py-0.75 pr-2.25 pl-1.75 text-foreground/80">
      {icon}
      <span className={cn("inline-block text-[11.5px] leading-3.5 font-medium", className)}>{children}</span>
    </span>
  );
}

/** Underlined tab row. */
export function Tabs<T extends string>({
  label,
  value,
  onChange,
  tabs,
  className,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  tabs: ReadonlyArray<readonly [T, string]>;
  className?: string;
}) {
  return (
    <div role="tablist" aria-label={label} className={cn("flex shrink-0 gap-4 border-b border-border", className)}>
      {tabs.map(([id, text]) => (
        <button
          key={id}
          role="tab"
          aria-selected={value === id}
          onClick={() => onChange(id)}
          className={cn(
            "-mb-px border-b-2 border-transparent pb-2 text-[13px] leading-4 text-muted-foreground hover:text-foreground",
            value === id && "border-foreground font-medium text-foreground",
          )}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/** Grill again / Grill this ticket (designs B2, B3). */
export function RegrillGlyph({ className }: { className?: string }) {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden className={cn("shrink-0 text-muted-foreground", className)}>
      <g fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2.5 8a5.5 5.5 0 0 1 9.6-3.7M13.5 8a5.5 5.5 0 0 1-9.6 3.7" />
        <path d="M12.5 1.8v2.8H9.7M3.5 14.2v-2.8h2.8" />
      </g>
    </svg>
  );
}

/** The design's 10px chevron, pointing right or down. */
export function Chevron({ open, className }: { open: boolean; className?: string }) {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden className={cn("shrink-0 text-muted-foreground", className)}>
      <path d={open ? "M2 3l3 4 3-4" : "M3 2l4 3-4 3"} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function SearchGlyph({ className }: { className?: string }) {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden className={cn("shrink-0 text-muted-foreground", className)}>
      <circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M11 11l3 3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function CloseGlyph({ className }: { className?: string }) {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden className={cn("shrink-0", className)}>
      <path d="M3 3l8 8M11 3l-8 8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** Root of every Ting surface: in dark mode it lays the Paper tokens over bb's colours. */
export function TingRoot({ className, children }: { className?: string; children: ReactNode }) {
  const { mode } = experimental_useCodeTheme();
  return (
    <div style={tingThemeVars(mode)} className={className}>
      {children}
    </div>
  );
}

/** For a dialog's `onKeyDown`: bb leaves the page on Escape, which should only close the dialog. */
export function keepEscape(e: KeyboardEvent) {
  if (e.key === "Escape") e.stopPropagation();
}

type ButtonLook = { variant: "primary" | "secondary" | "ghost"; size?: "md" | "sm" };

/** A button's classes, for links that look like buttons. */
export function buttonClass({ variant, size = "md" }: ButtonLook, className?: string) {
  return cn(
    "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap disabled:opacity-50",
    size === "md" ? "rounded-md px-3.5 py-2 text-[13px] leading-4" : "rounded-sm px-3 py-1 text-xs leading-4",
    variant === "primary"
      ? "bg-primary font-medium text-primary-foreground [box-shadow:var(--ting-primary-shadow,none)] hover:bg-primary/90"
      : variant === "ghost"
        ? "px-2.5 font-medium text-foreground/70 hover:bg-accent hover:text-foreground"
        : "border border-[var(--ting-control-border,var(--border))] bg-[var(--ting-control,transparent)] [box-shadow:var(--ting-control-shadow,none)] hover:bg-accent",
    className,
  );
}

export function Button({ variant, size, className, type = "button", ...rest }: ButtonLook & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type={type} className={buttonClass({ variant, size }, className)} {...rest} />;
}

const cardTone = {
  default: { card: "border-border bg-[var(--ting-card,transparent)] [box-shadow:var(--ting-card-shadow,none)]", divider: "border-border-hairline" },
  accent: {
    card: "border-[var(--ting-accent-border,var(--border))] bg-[var(--ting-accent-surface,transparent)] [box-shadow:var(--ting-accent-card-shadow,none)]",
    divider: "border-[var(--ting-accent-divider,var(--border-hairline))]",
  },
} as const;
export type CardTone = keyof typeof cardTone;

/** Text in the purple of running work (bb's muted text in light mode). */
export const accentText = "text-[var(--ting-accent,var(--muted-foreground))]";

/** A rounded group of rows; the accent tone marks running work. */
export function Card({ tone = "default", label, className, children }: { tone?: CardTone; label?: string; className?: string; children: ReactNode }) {
  return (
    <section aria-label={label} className={cn("flex flex-col overflow-clip rounded-lg border", cardTone[tone].card, className)}>
      {children}
    </section>
  );
}

/** A card's uppercase heading, in the card's tone unless given one. */
export function CardHeader({ tone = "text-muted-foreground", children }: { tone?: string; children: ReactNode }) {
  return <h2 className={cn("px-4 pt-3.5 pb-2.5 text-[10.5px] leading-3.5 font-semibold tracking-[0.09em] uppercase", tone)}>{children}</h2>;
}

/**
 * One row of a card: fixed icon, number, title and trailing slots, so columns line up across rows.
 * With onOpen, icon, number and title open the row; trailing stays outside that button.
 */
export function Row({
  tone = "default",
  icon,
  number,
  title,
  trailing,
  quiet,
  current,
  onOpen,
  className,
}: {
  tone?: CardTone;
  icon: ReactNode;
  number?: ReactNode;
  title: ReactNode;
  trailing?: ReactNode;
  quiet?: boolean;
  current?: boolean;
  onOpen?: () => void;
  className?: string;
}) {
  const body = (
    <>
      <span className="flex size-4 shrink-0 items-center justify-center">{icon}</span>
      {number !== undefined && <span className={cn("w-9 shrink-0 truncate font-mono text-xs leading-4", quiet ? "text-subtle-foreground" : "text-muted-foreground")}>{number}</span>}
      <span className={cn("min-w-0 flex-1 truncate text-[13px] leading-4", quiet ? "text-muted-foreground" : "text-foreground/90")}>{title}</span>
    </>
  );
  return (
    <div
      className={cn(
        "flex h-11.5 shrink-0 items-center gap-3 border-t pr-4",
        cardTone[tone].divider,
        current ? "bg-accent shadow-[inset_2px_0_0_var(--foreground)]" : onOpen && "hover:bg-accent/50",
        className,
      )}
    >
      {onOpen ? (
        <button aria-current={current ? "true" : undefined} onClick={onOpen} className="flex h-full min-w-0 flex-1 items-center gap-3 pl-4 text-left">
          {body}
        </button>
      ) : (
        <span className="flex min-w-0 flex-1 items-center gap-3 pl-4">{body}</span>
      )}
      {trailing}
    </div>
  );
}

const ring = (stroke: string, extra?: Record<string, string>) => <circle cx="8" cy="8" r="6.25" fill="none" stroke={stroke} strokeWidth="1.4" {...extra} />;

type Mark = "alert" | "cross" | "tick";

/** A tinted ring around a mark, in the current colour. */
function ringMark(mark: Mark) {
  return (
    <>
      <circle cx="8" cy="8" r="6.25" fill="currentColor" fillOpacity="0.14" stroke="currentColor" strokeWidth="1.4" />
      {mark === "alert" ? (
        <>
          <path d="M8 4.75v3.75" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="8" cy="11" r="0.9" fill="currentColor" />
        </>
      ) : (
        <path
          d={mark === "cross" ? "M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2" : "M5.3 8.2l1.8 1.8 3.6-3.8"}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </>
  );
}

/** Decorative 16px ringed mark (failed callout, review verdicts); size it with `className`. */
export function RingGlyph({ mark, className }: { mark: Mark; className?: string }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden className={cn("shrink-0", className)}>
      {ringMark(mark)}
    </svg>
  );
}

/** The 16px mark in front of a ticket, one per status (design B1 Buildable). */
export function StatusIcon({ status, className }: { status: Status; className?: string }) {
  const svg = (tone: string, children: ReactNode) => (
    <svg width="16" height="16" viewBox="0 0 16 16" role="img" aria-label={status} className={cn("shrink-0", tone, className)}>
      {children}
    </svg>
  );
  const check = (tone: string, onFill: string) =>
    svg(
      tone,
      <>
        <circle cx="8" cy="8" r="7" fill="currentColor" />
        <path d="M5 8.2l2 2 4-4.2" fill="none" stroke={onFill} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </>,
    );
  const alert = (tone: string) => svg(tone, ringMark("alert"));
  switch (status) {
    case "merged":
    case "done":
      return check("text-success", "var(--background)");
    case "closed":
      return check("text-muted-foreground", "var(--background)");
    case "review":
      return svg(
        "text-success",
        <g fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="4.5" cy="3.5" r="1.75" />
          <circle cx="4.5" cy="12.5" r="1.75" />
          <circle cx="11.5" cy="12.5" r="1.75" />
          <path d="M4.5 5.25v5.5M11.5 10.75V6.5a2 2 0 0 0-2-2H7.5M8.75 3l-1.5 1.5 1.5 1.5" />
        </g>,
      );
    case "failed":
      return alert("text-destructive");
    case "triage":
      return alert("text-warning");
    case "running":
      // shortcut: a fixed 40% wedge; the design fills it with the run's progress, add once runs report one.
      return svg(
        accentText,
        <>
          {ring("currentColor")}
          <circle cx="8" cy="8" r="1.75" transform="rotate(-90 8 8)" fill="none" stroke="currentColor" strokeWidth="3.5" strokeDasharray="4.4 11" />
        </>,
      );
    case "ready":
      return svg("text-muted-foreground", ring("currentColor"));
    case "human":
      return svg(
        "text-muted-foreground",
        <>
          {ring("currentColor")}
          <circle cx="8" cy="6.5" r="1.6" fill="currentColor" />
          <path d="M5.2 11.2a2.9 2.9 0 0 1 5.6 0" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </>,
      );
    case "waiting":
    case "todo":
      return svg("text-subtle-foreground", ring("currentColor", { strokeLinecap: "round", strokeDasharray: "2.2 2.7" }));
  }
}

export type Segment = { key: string; n: number; className: string };

/** Segments sized by count; whatever `total` leaves over shows as track. */
export function ProgressBar({ segments, total, className }: { segments: readonly Segment[]; total: number; className?: string }) {
  // With no tickets yet the whole bar is track.
  const rest = total ? total - segments.reduce((sum, s) => sum + s.n, 0) : 1;
  return (
    <span aria-hidden className={cn("flex h-1 shrink-0 gap-0.75", className)}>
      {segments
        .filter((s) => s.n > 0)
        .map((s) => (
          <span key={s.key} className={cn("basis-0 rounded-xs", s.className)} style={{ flexGrow: s.n }} />
        ))}
      {rest > 0 && <span className="basis-0 rounded-xs bg-muted" style={{ flexGrow: rest }} />}
    </span>
  );
}
