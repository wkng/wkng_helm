// The five columns of a spec, with a card per ticket that can be dragged to another column.
// Follows boards 2 and 7 of the Paper page "Ting board · all states".
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { columns, type Column } from "../states";
import { focus, focusInside, Glyph, secondary, StateIcon } from "./Overview";
import { cardLine, dropOf, phoneSteps, withoutNumbers, type Drop, type Spec, type Ticket } from "./page";
import { chevronRight, toneText } from "./PageParts";
import { accentText } from "./ui";

/** Why a ticket went back to where it was. `thread`: where the user can do something about it. `seen`: the `standing` it is about. */
export type Refusal = { ticket: number; reason: string; thread: string | null; seen: string };
/** `ticket`: as it was when the user picked it up, so that the server can tell whether it changed since. */
type Drag = { ticket: Ticket; drop: Drop | null; x: number; y: number; over: Column | null };
/** Moving less than this is a click. */
const CLICK_PX = 6;

export function Steps({ spec, now, refusal, open, pickUp, move }: {
  spec: Spec; now: Date; refusal: Refusal | null; open(id: string): void;
  /** A card is being dragged. */
  pickUp(): void; move(t: Ticket, to: Column): void;
}) {
  const steps = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const end = useRef<(() => void) | null>(null);
  /** The browser sends a click after a drag too. */
  const dragged = useRef(false);
  useEffect(() => () => end.current?.(), []);

  /** The column at this place. Below a short column still counts, while the columns are next to each other. */
  function columnAt(x: number, y: number) {
    const found = [...steps.current!.querySelectorAll<HTMLElement>("[data-step]")].map(el => ({ name: el.dataset.step as Column, box: el.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && x >= box.left && x <= box.right && y >= box.top);
    return found.at(-1)?.name ?? null;
  }

  // Fingers scroll the page, so on a touch screen the buttons on the ticket's page do this.
  function press(e: PointerEvent, ticket: Ticket) {
    dragged.current = false;
    if (e.button !== 0 || e.pointerType === "touch") return;
    const from = { x: e.clientX, y: e.clientY }, drop = dropOf(spec, ticket);
    let last: Drag | null = null;
    // On the window, because the card can move to another column by itself meanwhile.
    const listening = new AbortController(), { signal } = listening;
    end.current = () => { listening.abort(); end.current = null; setDrag(null); };
    window.addEventListener("pointermove", e => {
      const x = e.clientX - from.x, y = e.clientY - from.y;
      if (!last && Math.hypot(x, y) < CLICK_PX) return;
      if (!last) pickUp();
      dragged.current = true;
      last = { ticket, drop, x, y, over: columnAt(e.clientX, e.clientY) };
      setDrag(last);
    }, { signal });
    window.addEventListener("pointerup", () => {
      end.current?.();
      if (last?.over && last.over !== ticket.state.column) move(ticket, last.over);
    }, { signal });
    window.addEventListener("pointercancel", () => end.current?.(), { signal });
    window.addEventListener("keydown", e => {
      if (e.key !== "Escape" || !last) return;
      e.preventDefault();
      e.stopPropagation();
      end.current?.();
    }, { signal, capture: true });
  }

  return (
    <div ref={steps} className={cn("flex flex-col gap-7 @min-[760px]:flex-row @min-[760px]:items-start @min-[760px]:gap-4", drag && "cursor-grabbing select-none")}>
      {columns.map(name => {
        const tickets = spec.tickets.filter(t => t.state.column === name);
        // The one that went back comes first, where the user looks for it.
        const back = tickets.filter(t => t.id === refusal?.ticket);
        return <Step key={name} name={name} spec={spec} now={now} drag={drag} refusal={refusal} tickets={[...back, ...tickets.filter(t => !back.includes(t))]} press={press}
          open={id => { if (!dragged.current) open(id); dragged.current = false; }} />;
      })}
    </div>
  );
}

/** Steps without tickets are left out where the steps are below each other, unless a card can be dropped there. */
function Step({ name, spec, now, tickets, drag, refusal, press, open }: {
  name: Column; spec: Spec; now: Date; tickets: Ticket[]; drag: Drag | null; refusal: Refusal | null; press(e: PointerEvent, t: Ticket): void; open(id: string): void;
}) {
  const zone = drag?.drop?.to === name ? drag.drop.zone : null;
  return (
    <section data-step={name} aria-label={name} className={cn("flex min-w-0 flex-col gap-2.5 @min-[760px]:flex-1", !tickets.length && !zone && "hidden @min-[760px]:flex")}>
      <h2 className="flex items-center gap-2 pb-1.5 text-[14px] leading-5">
        <StateIcon name={name} /><span className="font-semibold">{name}</span> <span className={secondary}>{tickets.length}</span>
      </h2>
      {zone ? <div className={cn("flex h-19.5 items-center justify-center rounded-lg border border-dashed border-[var(--ting-accent,var(--ring))] bg-[var(--ting-accent-surface,transparent)] px-4 text-center text-[13px] leading-4.5", accentText)}>{zone}</div> : null}
      {tickets.length > 0 && <ul className="flex flex-col gap-2.5">
        {tickets.map(t => <Card key={t.id} spec={spec} t={t} now={now} drag={drag?.ticket.id === t.id ? drag : null} refusal={refusal?.ticket === t.id ? refusal : null}
          press={e => press(e, t)} open={() => open(`T-${t.id}`)} />)}
      </ul>}
    </section>
  );
}

function Card({ spec, t, now, drag, refusal, press, open }: { spec: Spec; t: Ticket; now: Date; drag: Drag | null; refusal: Refusal | null; press(e: PointerEvent): void; open(): void }) {
  const navigate = useBbNavigate();
  const release = drag?.drop && [null, drag.drop.to, drag.ticket.state.column].includes(drag.over) ? drag.drop.release : null;
  const line = release ? { text: release, tone: "accent" as const } : refusal ? { text: refusal.reason, tone: "warning" as const } : cardLine(spec, t, now);
  return (
    <li className={cn("flex flex-col gap-2", drag && "relative z-10")}>
      <button type="button" onClick={open} onPointerDown={press} style={drag ? { transform: `translate(${drag.x}px, ${drag.y}px) rotate(2deg)` } : undefined}
        className={cn("flex w-full flex-col gap-1 rounded-lg border border-border bg-popover p-4 text-left hover:bg-accent", focus, refusal && "border-warning",
          drag && "cursor-grabbing border-[var(--ting-accent,var(--ring))] bg-[var(--ting-control-active,var(--secondary))] shadow-[0_12px_32px_#00000080] hover:bg-[var(--ting-control-active,var(--secondary))]")}>
        <span className="text-[14px] leading-5 font-medium wrap-anywhere">{t.title}</span>
        <span className={cn("line-clamp-4 text-[13px] leading-4.5 wrap-anywhere", secondary)}>
          <span className="whitespace-nowrap">T-{t.id}</span>{line ? <>
            {" · "}<span className={toneText[line.tone]}>{t.state.mark === "needs you" && !drag ? <span className="sr-only">Needs you: </span> : null}{line.text}</span>
          </> : null}
        </span>
      </button>
      {refusal?.thread ? <button type="button" onClick={() => navigate.toThread(refusal.thread!)} className={cn("self-start rounded-sm px-4 text-[13px] leading-4.5 font-medium hover:underline", focus)}>Open thread</button> : null}
    </li>
  );
}

/** The steps below each other, as on board 9. Moving a ticket is a button on its own page. */
export function PhoneSteps({ spec, now, open }: { spec: Spec; now: Date; open(id: string): void }) {
  return phoneSteps(spec).map(({ name, tickets, folded }) => (
    <PhoneStep key={name} name={name} count={tickets.length} folded={folded}>
      {tickets.map(t => {
        const line = cardLine(spec, t, now);
        return (
          <li key={t.id}>
            <button type="button" onClick={() => open(`T-${t.id}`)} className={cn("flex w-full items-center gap-3 border-t border-border-hairline py-[11px] text-left hover:bg-accent/50", focusInside)}>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-[15px] leading-5.5 font-medium wrap-anywhere">{t.title}</span>
                {line ? <span className={cn("line-clamp-4 text-[13px] leading-4.5 wrap-anywhere", toneText[line.tone])}>
                  {t.state.mark === "needs you" && <span className="sr-only">Needs you: </span>}{withoutNumbers(line.text)}
                </span> : null}
              </span>
              <Glyph d={chevronRight} />
            </button>
          </li>
        );
      })}
    </PhoneStep>
  ));
}

function PhoneStep({ name, count, folded, children }: { name: Column; count: number; folded: boolean; children: ReactNode }) {
  const [unfolded, setUnfolded] = useState(!folded);
  const id = useId();
  const title = <><StateIcon name={name} /><span className="font-semibold">{name}</span> <span className={secondary}>{count}</span></>;
  const line = "flex items-center gap-2 text-[15px] leading-5.5";
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="pb-2">
        {folded ? (
          <button type="button" aria-expanded={unfolded} onClick={() => setUnfolded(!unfolded)} className={cn(line, "rounded-sm", focus)}>
            {title}<Glyph d={unfolded ? "M3.5 5.5L7 9l3.5-3.5" : chevronRight} />
          </button>
        ) : <span className={line}>{title}</span>}
      </h2>
      {unfolded ? <ul>{children}</ul> : null}
    </section>
  );
}
