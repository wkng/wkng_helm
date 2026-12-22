import { cn } from "@/lib/utils";

export function DocsToggle({ withDocs, onChange }: { withDocs: boolean; onChange: (enabled: boolean) => void }) {
  return (
    <button
      type="button"
      aria-pressed={withDocs}
      title={withDocs ? "Grill with docs · Update the glossary and ADRs. Turn off for /grill-me." : "Plain /grill-me · Turn on to include the glossary and ADRs."}
      onClick={() => onChange(!withDocs)}
      className={cn(
        "flex h-6 shrink-0 items-center gap-1.25 rounded-[7px] border pr-2 pl-1.5 text-[11.5px] leading-3.5 font-medium",
        withDocs
          ? "border-[var(--ting-accent-border,var(--input))] bg-[var(--ting-accent-surface,var(--accent))] text-[var(--ting-accent,var(--foreground))]"
          : "border-[var(--ting-control-border,var(--border))] bg-[var(--ting-control,transparent)] text-foreground/70 hover:text-foreground",
      )}
    >
      {withDocs ? <TickGlyph /> : <DocGlyph />}
      Docs
    </button>
  );
}

function DocGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden className="shrink-0">
      <g fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 2.75h7.5L13 5.25v8H3z" />
        <path d="M5.5 8h5M5.5 10.5h3.5" />
      </g>
    </svg>
  );
}

function TickGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden className="shrink-0">
      <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
