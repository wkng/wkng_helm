import { useEffect, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { TingIcon } from "./TingIcon";
import { accentText } from "./ui";

// Delay only the placeholder. A fast read unmounts it before it ever paints.
export function Delayed({ children }: { children: ReactNode }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), 200);
    return () => clearTimeout(timer);
  }, []);
  return visible ? children : null;
}

export function BoardLoading({ children }: { children: ReactNode }) {
  return (
    <Delayed>
      <div role="status" className="flex h-full flex-col items-center justify-center gap-5 text-sm text-muted-foreground">
        <div className="flex items-center gap-3.5 text-[44px] leading-none font-semibold tracking-[-0.05em] text-foreground">
          <TingIcon className="size-[52px] text-[var(--ting-on-accent,#3C315B)]" center="var(--ting-accent,#7863DB)" />
          Ting
        </div>
        <div aria-hidden className="mt-3 h-0.5 w-50 max-w-full rounded-full bg-[var(--ting-accent-border,var(--border))]">
          <div className={cn("h-full bg-linear-to-r from-transparent via-current to-transparent motion-safe:animate-pulse", accentText)} />
        </div>
        {children}
      </div>
    </Delayed>
  );
}

export function SpecSkeleton() {
  return (
    <Delayed>
      <div role="status" className="min-h-0 overflow-hidden">
        <span className="sr-only">Loading specs…</span>
        <div aria-hidden className="motion-safe:animate-pulse">
          {[60, 42, 68, 51, 56].map((width, index) => (
            <div key={width} className="flex flex-col gap-3 px-3 py-4" style={{ opacity: 1 - index * 0.15 }}>
              <div className="flex justify-between">
                <div className="h-2.5 rounded bg-foreground/10" style={{ width: width + "%" }} />
                <div className="h-2 w-9 rounded bg-foreground/5" />
              </div>
              <div className="h-0.75 rounded bg-foreground/5" />
              <div className="h-2 w-2/5 rounded bg-foreground/5" />
            </div>
          ))}
        </div>
      </div>
    </Delayed>
  );
}

export function ReadStatus({ children }: { children: ReactNode }) {
  return (
    <Delayed>
      <span role="status" className={cn("flex min-w-0 items-center gap-1.5 pb-2 text-xs", accentText)}>
        <SpinnerGlyph />
        <span className="truncate">{children}</span>
      </span>
    </Delayed>
  );
}

export function SpinnerGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden className={cn("shrink-0 animate-spin motion-reduce:animate-none", accentText)}>
      <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="1.6" />
      <path d="M8 2.5a5.5 5.5 0 0 1 5.5 5.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}
