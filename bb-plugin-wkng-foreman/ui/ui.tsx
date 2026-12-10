// Small pieces the Foreman views share, sized as in the Paper "B · Spec-first" designs.
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Uppercase section label: "WHAT TO BUILD", "LINKS", "SOURCE · 34". */
export function SectionLabel({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn("text-[11px] leading-3.5 font-semibold tracking-[0.06em] text-muted-foreground uppercase", className)}>{children}</div>;
}

/** Outlined chip beside a ticket's title: its status and labels. */
export function Chip({ children }: { children: ReactNode }) {
  return <span className="rounded-sm border border-border px-1.75 py-px text-[11px] leading-3.5 text-muted-foreground">{children}</span>;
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

export const outlineButton = "inline-flex items-center rounded-lg border border-border px-3 py-1.75 text-[13px] leading-4 hover:bg-accent disabled:opacity-50";
export const primaryButton = "inline-flex items-center rounded-lg bg-primary px-3 py-1.75 text-[13px] leading-4 font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50";
