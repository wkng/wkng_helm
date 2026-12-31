// The page of a ticket. Follows board 3 of the Paper page "Ting board · all states".
import { experimental_useRpcQuery, Markdown, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { ticketSections } from "../board";
import { rpcContract } from "../rpc";
import { canRequestChanges, standing, startable, type Column } from "../states";
import { DeleteDialog, TicketForm, type Projects } from "./BacklogForms";
import { RequestChanges } from "./ChangeRequests";
import { TicketCode } from "./CodeChanges";
import { TicketEvidence } from "./EvidencePages";
import { focus, focusInside, Glyph, secondary } from "./Overview";
import { evidenceLabel, lowQuestion, ticketCanWait, ticked, ticketActions, ticketEvents, ticketFiles, ticketHeading, ticketReason, type Action, type Spec, type Ticket } from "./page";
import { ActionButton, AskLow, Back, buttonLook, chevronRight, MoreMenu, PageFrame, toneText, useReturnFocus, type MenuItem } from "./PageParts";
import { PANEL_PATH, type TicketView as View } from "./route";
import { effortText } from "./run";
import { ReviewTab, RunTab, useRun } from "./RunTabs";
import { sharedPath, ticketView } from "./shared";
import { useNow, useWork } from "./work";

type Props = { spec: Spec; project: string; projects: Projects; alert: ReactNode };
/** Code changes and evidence have pages of their own, and `request` is the ticket's page. */
type OtherView = Exclude<View, "code" | "evidence" | "request">;
type Key = { project: string; spec: string; ticket: string };
const viewNames: Record<OtherView, string> = { review: "Review", run: "Run details" };
const bodyText = "text-[var(--ting-text-body,var(--foreground))]";
const prose = cn("text-[16px] leading-6.5 [&_h1]:text-[14px] [&_h2]:text-[14px] [&_h3]:text-[14px] [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold", bodyText);

export function TicketView({ id, view, ...page }: Props & { id: string; view: View | null }) {
  const navigate = useBbNavigate();
  const t = page.spec.tickets.find(t => `T-${t.id}` === id);
  const path = sharedPath(page.project, String(page.spec.id), id);
  const toSpec = () => navigate.toPluginPanel(PANEL_PATH, { subPath: sharedPath(page.project, String(page.spec.id)) });
  const toView = (to: View | null) => navigate.toPluginPanel(PANEL_PATH, { subPath: to ? `${path}/${to}` : path });
  if (!t) return (
    <div className="flex flex-col gap-6 px-4 pt-6 xl:px-10">
      <Back label={page.spec.title} onClick={toSpec} />
      <p className={cn("text-[14px]", secondary)}>This ticket no longer exists.</p>
    </div>
  );
  if (view === "code") return <TicketCode {...page} t={t} toTicket={() => toView(null)} toSpecCode={() => navigate.toPluginPanel(PANEL_PATH, { subPath: `${sharedPath(page.project, String(page.spec.id))}/code` })} />;
  if (view === "evidence" && t.project) return <TicketEvidence t={t} alert={page.alert} input={{ project: t.project, spec: `S-${page.spec.id}`, ticket: id }} toTicket={() => toView(null)} />;
  return view && view !== "evidence" && view !== "request" && t.project
    ? <TodaysView {...page} t={t} input={{ project: t.project, spec: `S-${page.spec.id}`, ticket: id }} view={view} toTicket={() => toView(null)} />
    : <TicketPage {...page} t={t} requesting={view === "request"} toSpec={toSpec} toView={toView} />;
}

function TicketPage({ spec, project, projects, alert, t, requesting, toSpec, toView }: Props & { t: Ticket; requesting: boolean; toSpec(): void; toView(view: View | null): void }) {
  const navigate = useBbNavigate();
  const now = useNow();
  const work = useWork(spec);
  const [open, setOpen] = useState<"edit" | "delete" | null>(null);
  const [asking, setAsking] = useState(false);
  const [refusal, setRefusal] = useState<{ reason: string; thread: string | null; seen: string } | null>(null);
  const more = useRef<HTMLButtonElement>(null);
  const canRequest = canRequestChanges(spec, spec.pullRequests, t);
  useReturnFocus(open !== null, more);
  useReturnFocus(requesting && canRequest, more);
  const input = { project: t.project ?? project, spec: `S-${spec.id}`, ticket: `T-${t.id}` };
  const { data: runData, error: runError } = experimental_useRpcQuery({ contract: rpcContract, method: "run", input, enabled: !!t.project });
  const run = runData?.record ?? null;

  const canWait = ticketCanWait(spec, t);
  const low = startable(spec, t) ? lowQuestion([t], canWait, now) : null;
  /** The same moves as dragging the card on the spec's page. */
  function move(to: Column) {
    setRefusal(null);
    void work.move(t, to, moved => {
      if (moved.kind === "refused") setRefusal(moved);
      else if (moved.kind === "fewTokens") setAsking(true);
      else if (moved.kind === "requestChanges") toView("request");
    });
  }
  // A failed ticket is in Running or Review already, so starting it again moves nothing.
  const start = () => t.state.column === "Ready" ? move("Running") : low ? setAsking(true) : void work.startTicket(t);
  function act(action: Action) {
    switch (action.do) {
      case "run": case "retry": return start();
      case "stop": return move("Ready");
      case "markReady": return move("Ready");
      case "reReview": return void work.reviewTicket(t);
      case "approve": return void work.approve(action.tickets);
      case "edit": return setOpen("edit");
      case "view": return action.view && toView(action.view);
    }
  }
  if (open === "edit") return <TicketForm spec={spec} ticket={t} projects={projects} onClose={() => setOpen(null)} />;

  const actions = ticketActions(spec, t);
  const request = { label: "Request changes", text: "Sends it back with a note", choose: () => move("Running") };
  const items: MenuItem[] = [
    ...(canRequest && !requesting ? [request] : []),
    ...(actions.some(a => a.do === "reReview") && startable(spec, t)
      ? [{ label: "Retry", text: "Sends the ticket back to its implementer first", choose: start }] : []),
    { label: "Edit ticket", text: "Text, project, order and effort", disabled: t.running && "Stop the ticket first", choose: () => setOpen("edit") },
    ...(t.project ? [
      { label: "Reviews", text: "Every round in full", choose: () => toView("review") },
      { label: "Run details", text: "Steps, effort and what the agent says", choose: () => toView("run") },
      { label: "Evidence", text: "Collect, look through and publish", choose: () => toView("evidence") },
    ] : []),
    { label: "Delete", text: "Removes the ticket for good", danger: true, disabled: t.running && "Stop the ticket first", choose: () => setOpen("delete") },
  ];
  const reason = ticketReason(t, run, spec);
  const sections = ticketSections(t.body);
  const text = sections ? sections.whatToBuild : t.body.trim();
  const criteria = sections?.criteria.map(c => c.text) ?? [];
  const confirmed = ticked(criteria, run?.rounds ?? []);
  const events = ticketEvents(t, run, now);
  const files = ticketFiles(t, run, runData?.live?.files.length ?? null);

  return (
    <PageFrame gap={requesting && canRequest ? "@min-[1000px]:gap-7" : "@min-[1000px]:gap-11"} title={t.title} heading={ticketHeading(spec, t, now)}
      back={<Back label={spec.title} onClick={toSpec} />}
      alert={<>{alert}{(work.error ?? runError?.message) && <p role="alert" className="text-[14px] leading-5 text-destructive">{work.error ?? runError?.message}</p>}
        {refusal?.seen === standing(spec, t) && <div className="flex flex-wrap items-center gap-2.5">
          <p role="alert" className="text-[14px] leading-5 text-warning">{refusal.reason}.</p>
          {refusal.thread && <button type="button" onClick={() => navigate.toThread(refusal.thread!)} className={buttonLook()}>Open thread</button>}
        </div>}</>}
      actions={<>
        {actions.map(action => <ActionButton key={action.label} action={action} busy={work.busy} act={act} />)}
        {canRequest && !requesting && <button type="button" onClick={request.choose} className={cn(buttonLook(), "@min-[1000px]:hidden")}>{request.label}</button>}
        <MoreMenu items={items} trigger={more} />
      </>}>
      {asking && low && <AskLow question={low} busy={work.busy}
        wait={() => { setAsking(false); if (canWait) void work.runNext([t]); }} start={() => { setAsking(false); void work.startTicketAnyway(t); }} />}
      <div className="flex flex-col gap-10 @min-[1000px]:flex-row @min-[1000px]:items-start @min-[1000px]:gap-[clamp(40px,8.7cqw,120px)]">
        <div className="flex min-w-0 flex-col gap-7 @min-[1000px]:w-155 @min-[1000px]:shrink">
          {requesting && canRequest && <RequestChanges spec={spec} busy={work.busy} cancel={() => toView(null)} send={note => void work.requestChanges(t, note, () => toView(null))} />}
          {reason && (
            <section aria-label="Why it waits" className="flex flex-col gap-2 border-b border-border-hairline pb-7">
              <h2 className="text-xl leading-7 font-semibold tracking-[-0.01em] text-[var(--ting-text-strong,var(--foreground))] wrap-anywhere">{reason.title}</h2>
              {reason.text && <Markdown content={reason.text} className={cn("text-[14px] leading-5.5", secondary)} />}
            </section>
          )}
          {text ? <Markdown content={text} className={prose} /> : !criteria.length && <p className={cn("text-[14px] leading-5", secondary)}>No description</p>}
          {criteria.length > 0 && (
            <ul aria-label="Checklist" className="flex flex-col gap-3">
              {criteria.map((item, i) => (
                <li key={i} className="flex gap-3">
                  <CheckMark confirmed={confirmed[i]!} />
                  <div className="min-w-0 wrap-anywhere"><Markdown content={item} className={cn("text-[14px] leading-5", bodyText)} /></div>
                </li>
              ))}
            </ul>
          )}
          {sections?.rest && <Markdown content={sections.rest} className={cn(prose, "text-[14px] leading-5.5")} />}
          {t.project && t.pr && <Evidence input={input} open={() => toView("evidence")} />}
        </div>
        <div className="flex min-w-0 flex-col gap-7 @min-[1000px]:min-w-70 @min-[1000px]:flex-1">
          <section className="flex flex-col gap-3.5">
            <h2 className="text-[14px] leading-5 font-semibold">What happened</h2>
            <ol className="flex flex-col gap-3.5">
              {events.map((e, i) => (
                <li key={i} className="flex gap-4">
                  <span className={cn("w-11 shrink-0 text-[13px] leading-5", secondary)}>{e.at}</span>
                  <span className={cn("min-w-0 flex-1 text-[14px] leading-5 wrap-anywhere", e.tone ? toneText[e.tone] : bodyText)}>{e.text}</span>
                </li>
              ))}
            </ol>
          </section>
          {files && (
            <button type="button" onClick={() => toView("code")} className={cn("flex h-12 w-full items-center gap-2.5 border-t border-border-hairline text-left hover:bg-accent/50", focusInside)}>
              <span className="flex-1 text-[14px] leading-5">{files.label}</span>
              <span className={cn("shrink-0 text-[13px] leading-4", secondary)}>{files.files} {files.files === 1 ? "file" : "files"}</span>
              <Glyph d={chevronRight} />
            </button>
          )}
        </div>
      </div>
      {open === "delete" && <DeleteDialog project={project} spec={spec} ticket={t} onClose={() => setOpen(null)} />}
    </PageFrame>
  );
}

/** A tick only when a review confirmed the item. Otherwise a plain dot, which says nothing. */
function CheckMark({ confirmed }: { confirmed: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" {...(confirmed ? { role: "img", "aria-label": "Confirmed by a review" } : { "aria-hidden": true })}
      className={cn("mt-0.5 shrink-0", confirmed ? "text-success" : "text-muted-foreground")}>
      {confirmed ? <path d="M3.5 8.3l3 3 6-6.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /> : <circle cx="8" cy="8" r="2" fill="currentColor" />}
    </svg>
  );
}

function Evidence({ input, open }: { input: Key; open(): void }) {
  const { data } = experimental_useRpcQuery({ contract: rpcContract, method: "evidence", input });
  if (!data || data.status === "off") return null;
  const { label, tone } = evidenceLabel(data);
  const images = (["before", "after"] as const).flatMap(side => {
    const file = data.preview?.files.find(f => f.name === `${side}.png`);
    return file ? [{ side, src: `data:image/png;base64,${file.content}` }] : [];
  });
  return (
    <section className="flex flex-col gap-3.5 border-t border-border-hairline pt-5">
      <h2>
        <button type="button" onClick={open} className={cn("flex w-full items-center gap-2.5 rounded-sm text-left hover:underline", focus)}>
          <span className="flex-1 text-[14px] leading-5 font-semibold">Evidence</span>
          <span className={cn("text-[13px] leading-4", tone === "warning" ? toneText.warning : secondary)}>{label}</span>
          <Glyph d={chevronRight} />
        </button>
      </h2>
      {images.length > 0 && (
        <div className="flex gap-4">
          {images.map(({ side, src }) => (
            <figure key={side} className="flex min-w-0 flex-1 flex-col gap-2">
              <img src={src} alt={`The screen ${side} the change`} className="h-42.5 w-full rounded-md border border-border bg-card object-cover object-top" />
              <figcaption className={cn("text-[13px] leading-4", secondary)}>{side === "before" ? "Before" : "After"}</figcaption>
            </figure>
          ))}
        </div>
      )}
    </section>
  );
}

/** A view from before this page, until its own ticket replaces it. */
function TodaysView({ spec, projects, alert, t, input, view, toTicket }: Props & { t: Ticket; input: Key; view: OtherView; toTicket(): void }) {
  const { data } = useRun(input);
  const { status, note } = ticketView(spec, t, projects);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-col gap-3 border-b border-border-hairline px-4 pt-6 pb-4 xl:px-10">
        <Back label={t.title} onClick={toTicket} />
        <h1 className="text-xl leading-7 font-semibold tracking-[-0.01em]">{viewNames[view]}</h1>
        {alert}
        {view === "run" && data && <p className={cn("text-[13px] leading-4.5", secondary)}>
          Effort: {effortText(t.effort, data.implementerReasoning, data.record)}{t.specialists.length > 0 && ` · Specialists: ${t.specialists.join(", ")}`}
        </p>}
      </header>
      {view === "run" ? <RunTab input={input} canImplement={false} tracker="ting" effort={t.effort} />
        : <ReviewTab input={input} reviewable={t.run?.reviewable} synced={status === "review" || status === "done" || note === "Awaiting re-review" ? note : null}
            done={status === "done" && !t.unmerged} pr={null} canRetry={false} canResolve={false} onClose={toTicket} />}
    </div>
  );
}
