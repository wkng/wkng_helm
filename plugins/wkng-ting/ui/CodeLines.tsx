// One file's changed lines, with the reviewer's notes and a question to the agent between them.
// Follows board 4 of the Paper page "Ting board · all states".
import { useSdk } from "@get-bb/plugin-sdk/app";
import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { cn } from "@/lib/utils";
import { splitRows, type Note } from "./changes";
import { focusInside, control, secondary } from "./Overview";
import { buttonLook } from "./PageParts";
import { diffQuote, patchLines, rowOfLine, type PatchLine } from "./selection";
import { accentText } from "./ui";

const mono = "font-[Menlo,ui-monospace,monospace] text-[12px] leading-6";
const code = cn(mono, "text-[var(--ting-text-body,var(--foreground))] [tab-size:2]");
const signs = {
  "+": { sign: "+", tone: "text-success", fill: "bg-[color-mix(in_srgb,var(--success)_13%,transparent)]", type: "change-addition", says: "Added" },
  "-": { sign: "−", tone: "text-destructive", fill: "bg-[color-mix(in_srgb,var(--destructive)_13%,transparent)]", type: "change-deletion", says: "Removed" },
  " ": { sign: "", tone: "", fill: "", type: "context", says: "" },
} as const;
const chosen = "bg-[var(--ting-accent-strong,var(--accent))]";

export type View = "unified" | "split";
/** Sends a question about some lines, quoted as a small patch. */
export type Ask = (quote: string, question: string) => Promise<void>;

export function Notice({ children }: { children: ReactNode }) {
  return <p className={cn("px-4 py-3 text-[13px] leading-5", secondary)}>{children}</p>;
}

/** `patches`: one per run that touched the file, or two when it became a link. `ask` is missing where the page is read-only. */
export const CodeLines = memo(function CodeLines({ path, patches, notes, view, ask }: { path: string; patches: readonly string[]; notes: readonly Note[]; view: View; ask: Ask | undefined }) {
  const runs = useMemo(() => patches.map(patchLines), [patches]);
  // A note belongs to the newest lines that have its number.
  const placed = notes.map(note => ({ note, run: runs.map(lines => rowOfLine(lines, note.line) !== null).lastIndexOf(true) }));
  const lost = placed.filter(p => p.run < 0);
  return (
    <div data-rendered="" className="flex flex-col py-2">
      {lost.map(({ note }, i) => <ReviewerNote key={i}>Line {note.line}: {note.text}</ReviewerNote>)}
      {runs.map((lines, i) => (
        <div key={i}>
          {i > 0 && <p className={cn("px-4 pt-3 pb-1 text-[13px] leading-5", secondary)}>Another change to this file</p>}
          {lines.length ? <Lines path={path} lines={lines} notes={placed.filter(p => p.run === i).map(p => p.note)} view={view} ask={ask} /> : <Notice>No lines changed.</Notice>}
        </div>
      ))}
    </div>
  );
});

function Lines({ path, lines, notes, view, ask }: { path: string; lines: readonly PatchLine[]; notes: readonly Note[]; view: View; ask: Ask | undefined }) {
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [picked, setPicked] = useState<{ from: number; to: number } | null>(null);
  /** The line number that Tab lands on. */
  const [at, setAt] = useState(0);
  const range = picked && { start: Math.min(picked.from, picked.to), end: Math.max(picked.from, picked.to) };
  const rows = useMemo(() => view === "split" ? splitRows(lines) : lines.map((_, i) => ({ left: i, right: i })), [lines, view]);
  const after = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const { line, text } of notes) {
      const row = rowOfLine(lines, line)!;
      map.set(row, [...map.get(row) ?? [], text]);
    }
    return map;
  }, [lines, notes]);

  useEffect(() => {
    if (!dragging) return;
    const end = () => {
      setDragging(false);
      requestAnimationFrame(() => field.current?.focus({ preventScroll: true }));
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, [dragging]);

  const number = (i: number) => lines[i]!.newLine ?? lines[i]!.oldLine;
  const focusLine = (i: number) => {
    setAt(i);
    box.current?.querySelector<HTMLElement>(`[data-line="${i}"]`)?.focus();
  };
  function onKeyDown(e: KeyboardEvent, i: number) {
    const to = e.key === "ArrowDown" ? i + 1 : e.key === "ArrowUp" ? i - 1 : null;
    if (e.key === "Escape" && picked) setPicked(null);
    else if (to !== null && lines[to]) {
      if (e.shiftKey) setPicked(p => ({ from: p?.from ?? i, to }));
      focusLine(to);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }
  function gutter(i: number) {
    const look = cn(mono, "flex w-12 shrink-0 justify-end text-muted-foreground select-none");
    if (!ask) return <span className={look}>{number(i)}</span>;
    const label = `${signs[lines[i]!.prefix].says} line ${number(i)}`.trim();
    return (
      <button type="button" data-line={i} tabIndex={i === at ? 0 : -1} aria-pressed={!!range && i >= range.start && i <= range.end} aria-label={`Ask about ${label.toLowerCase()}`}
        className={cn(look, "touch-none cursor-pointer hover:text-foreground", focusInside)}
        onFocus={() => setAt(i)} onKeyDown={e => onKeyDown(e, i)}
        onPointerDown={e => {
          if (e.button !== 0) return;
          e.preventDefault();
          setDragging(true);
          setPicked(p => e.shiftKey && p ? { ...p, to: i } : { from: i, to: i });
        }}
        onClick={e => {
          // Enter and Space; the pointer has done its part by now.
          if (e.detail !== 0) return;
          setPicked(p => p ?? { from: i, to: i });
          requestAnimationFrame(() => field.current?.focus({ preventScroll: true }));
        }}>
        {number(i)}
      </button>
    );
  }
  function half(i: number | null, wrap: boolean) {
    if (i === null) return <div className="w-1/2 bg-muted/20" />;
    const { prefix, text } = lines[i]!;
    const { sign, tone, fill } = signs[prefix];
    return (
      <div className={cn("flex min-h-6", wrap ? "w-1/2 min-w-0" : "h-6 w-full", range && i >= range.start && i <= range.end ? chosen : fill)}
        onPointerEnter={() => dragging && setPicked(p => p && { ...p, to: i })}>
        {gutter(i)}
        <span className={cn(mono, "w-8 shrink-0 text-center select-none", tone)}>{sign}</span>
        <span className={cn(code, wrap ? "min-w-0 flex-1 pr-3 whitespace-pre-wrap wrap-anywhere" : "pr-4 whitespace-pre")}>{text}</span>
      </div>
    );
  }
  const close = () => {
    setPicked(null);
    focusLine(range!.end);
  };
  return (
    <div ref={box} className="@container overflow-x-auto">
      <div className={cn("flex flex-col", view === "unified" && "w-max min-w-full")}>
        {rows.map(({ left, right }, r) => {
          const here = [...new Set([left, right])].filter(i => i !== null);
          const type = here.map(i => signs[lines[i]!.prefix].type).find(t => t !== "context") ?? "context";
          return (
            <div key={r} className="contents">
              <div data-line-type={type} className="flex">{view === "split" ? <>{half(left, true)}{half(right, true)}</> : half(left, false)}</div>
              {here.flatMap(i => after.get(i) ?? []).map((text, n) => <ReviewerNote key={n}>{text}</ReviewerNote>)}
              {/* It would push the lines away from the pointer during a drag. */}
              {ask && range && !dragging && here.includes(range.end) ? (
                <AskRow field={field} onClose={close} send={question => ask(diffQuote(path, lines, range.start, range.end)!, question)}
                  about={range.start === range.end ? `line ${number(range.end)}` : `lines ${number(range.start)} to ${number(range.end)}`} />
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Stays in view while long lines scroll sideways. */
const across = "sticky left-0 w-[100cqw] pl-4 @min-[600px]:pl-20";

function ReviewerNote({ children }: { children: ReactNode }) {
  return (
    <div className={cn(across, "flex gap-2.5 bg-[var(--ting-accent-surface,var(--muted))] py-3 pr-4 text-[13px] leading-5 max-w-full")}>
      <span className={cn("shrink-0 font-semibold", accentText)}>Reviewer</span>
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </div>
  );
}

function AskRow({ field, about, send, onClose }: { field: RefObject<HTMLInputElement | null>; about: string; send(question: string): Promise<void>; onClose(): void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form className={cn(across, "flex flex-col gap-2 py-3 pr-3", control)}
      onKeyDown={e => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onClose();
      }}
      onSubmit={e => {
        e.preventDefault();
        if (!text.trim() || busy) return;
        setBusy(true);
        setError(null);
        send(text.trim()).then(onClose, (reason: unknown) => {
          setError(reason instanceof Error ? reason.message : String(reason));
          setBusy(false);
        });
      }}>
      <div className="flex items-center gap-2.5">
        <input ref={field} value={text} onChange={e => setText(e.target.value)} aria-label={`Question about ${about}`} placeholder={`Ask about ${about}`}
          className={cn("h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-[13px] leading-4.5 text-foreground placeholder:text-muted-foreground", focusInside)} />
        <button type="submit" disabled={busy || !text.trim()} className={buttonLook(true)}>Send to thread</button>
      </div>
      {error ? <p role="alert" className="text-[13px] leading-5 text-destructive">Couldn’t send it. {error}</p> : null}
    </form>
  );
}

/** Asks the agent in `thread`. The quote is fenced with more backticks than the code has. */
export function useAsk(thread: string | null, about: (path: string) => string) {
  const sdk = useSdk();
  return (path: string): Ask | undefined => thread ? async (quote, question) => {
    const fence = "`".repeat(Math.max(3, ...[...quote.matchAll(/`+/g)].map(m => m[0].length + 1)));
    await sdk.threads.send({ threadId: thread, mode: "auto", input: [{ type: "text", text: `About ${about(path)}:\n\n${fence}diff\n${quote}\n${fence}\n\n${question}`, mentions: [] }] });
  } : undefined;
}
