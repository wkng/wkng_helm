// What the page of a spec shows before the user approves it, and after its text changed.
// Follows board 6 of the Paper page "Ting board · all states".
import { experimental_Diff as Diff, Markdown } from "@get-bb/plugin-sdk/app";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { specBrief } from "../board";
import { textPatch } from "../text-patch";
import { focus, focusInside, Glyph, secondary } from "./Overview";
import type { Spec, Ticket } from "./page";
import { Back, chevronRight, PageFrame } from "./PageParts";

const body = "text-[var(--ting-text-body,var(--foreground))]";
const heading = "text-[14px] leading-5 font-semibold";
/** How many decisions show before the rest is left to the full spec. */
const SHOWN = 6;

function TicketRow({ spec, t, note, open }: { spec: Spec; t: Ticket; note: string; open(id: string): void }) {
  return (
    <li>
      <button type="button" onClick={() => open(`T-${t.id}`)} className={cn("flex min-h-12 w-full items-center gap-3 border-t border-border-hairline py-1 text-left hover:bg-accent/50", focusInside)}>
        <span className={cn("w-5 shrink-0 text-[13px] leading-4.5", secondary)}>{spec.tickets.indexOf(t) + 1}</span>
        <span className="min-w-0 flex-1 text-[14px] leading-5 font-medium wrap-anywhere">{t.title}</span>
        {note ? <span className={cn("shrink-0 text-[13px] leading-4.5", secondary)}>{note}</span> : null}
        <Glyph d={chevronRight} />
      </button>
    </li>
  );
}

/** The spec in short beside its tickets, because Approve covers both. */
export function ApprovalPage({ spec, openTicket, openText }: { spec: Spec; openTicket(id: string): void; openText(): void }) {
  const { lead, decided, notIncluded } = specBrief(spec.body);
  const note = (t: Ticket) => {
    const after = spec.tickets.findIndex(other => other.id === t.after);
    return [t.status === "todo" && "To do", after >= 0 && `After ${after + 1}`].filter(Boolean).join(" · ");
  };
  return (
    <div className="flex flex-col gap-10 @min-[1000px]:flex-row @min-[1000px]:items-start @min-[1000px]:gap-[clamp(40px,8.7cqw,120px)]">
      <div className="flex min-w-0 flex-col gap-7 @min-[1000px]:w-155 @min-[1000px]:shrink">
        {lead ? <Markdown content={lead} className={cn("text-[16px] leading-6.5", body)} /> : !decided.length && !notIncluded.length && <p className={cn("text-[14px] leading-5", secondary)}>This spec has no text yet.</p>}
        <Lines title="What we decided" lines={decided} />
        <Lines title="Not included" lines={notIncluded} />
        <button type="button" onClick={openText} className={cn("flex items-center gap-1.5 self-start rounded-sm text-[14px] leading-5 font-medium hover:underline", focus)}>
          Read the full spec <Glyph d={chevronRight} />
        </button>
      </div>
      <section className="flex min-w-0 flex-col @min-[1000px]:min-w-70 @min-[1000px]:flex-1">
        <h2 className={cn("pb-3.5", heading)}>Tickets</h2>
        <ul>{spec.tickets.map(t => <TicketRow key={t.id} spec={spec} t={t} note={note(t)} open={openTicket} />)}</ul>
      </section>
    </div>
  );
}

function Lines({ title, lines }: { title: string; lines: string[] }) {
  if (!lines.length) return null;
  return (
    <section className="flex flex-col gap-3">
      <h2 className={heading}>{title}</h2>
      <ul className="flex flex-col gap-3 text-[14px] leading-5">
        {lines.slice(0, SHOWN).map((line, i) => <li key={i} className="wrap-anywhere"><Markdown content={line} className={cn("text-[14px] leading-5", body)} /></li>)}
        {lines.length > SHOWN && <li className={secondary}>{lines.length - SHOWN} more in the full spec</li>}
      </ul>
    </section>
  );
}

/** The tickets that wait until the user continues with the changed text. */
export function TicketsLeft({ spec, openTicket, add }: { spec: Spec; openTicket(id: string): void; /** Null where tickets can't be written. */ add: (() => void) | null }) {
  const note = (t: Ticket) => t.state.mark === "needs you" ? "Needs you" : t.state.mark === "stopped" ? "Stopped" : t.state.column;
  return (
    <section className="flex max-w-215 flex-col">
      <h2 className={cn("pb-3.5", heading)}>Tickets that still have to run</h2>
      <ul>
        {spec.tickets.filter(t => !t.running && t.status !== "done").map(t => <TicketRow key={t.id} spec={spec} t={t} note={note(t)} open={openTicket} />)}
        {add ? <li>
          <button type="button" onClick={add} className={cn("flex min-h-12 w-full items-center border-t border-border-hairline text-left text-[14px] leading-5 font-medium hover:text-foreground", secondary, focusInside)}>Add a ticket</button>
        </li> : null}
      </ul>
    </section>
  );
}

export function SpecChanges({ spec, old, actions, onBack }: { spec: Spec; old: NonNullable<Spec["oldText"]>; actions: ReactNode; onBack(): void }) {
  const text = (s: { title: string; body: string }) => `${s.title}\n\n${s.body}`;
  const { title, body: before } = old;
  return (
    <PageFrame gap="@min-[1000px]:gap-7" title="What changed" back={<Back label={spec.title} onClick={onBack} />} actions={actions}>
      {title !== null && before !== null ? <Diff patch={textPatch(text({ title, body: before }), text(spec))} path="spec.md" /> : <>
        <p className={cn("text-[14px] leading-5", secondary)}>The text changed before Ting kept a copy of what you approved. This is the new text.</p>
        <Markdown content={spec.body} className={cn("max-w-155 text-[14px] leading-5.5", body)} />
      </>}
    </PageFrame>
  );
}
