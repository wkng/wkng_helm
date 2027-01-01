// The page of a ticket. Follows boards 3 and 9 of the Paper page "Ting board · all states".
import { experimental_useRpcQuery, Markdown, useBbNavigate, useSdk } from "@get-bb/plugin-sdk/app";
import { useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { ticketSections } from "../board";
import { rpcContract } from "../rpc";
import { asks, canRequestChanges, startable, type Column } from "../states";
import { DeleteDialog, TicketForm, type Projects } from "./BacklogForms";
import { AnswerBox, RequestChanges } from "./ChangeRequests";
import { TicketCode } from "./CodeChanges";
import { TicketEvidence } from "./EvidencePages";
import { focus, Glyph, secondary } from "./Overview";
import { canAnswer, evidenceLabel, lowQuestion, phoneTicketActions, phoneTicketHeading, ticketCanWait, ticked, ticketActions, ticketEvents, ticketFiles, ticketHeading, ticketReason, type Action, type Spec, type Ticket } from "./page";
import { ActionButton, AskLow, Back, buttonLook, CheckMark, chevronRight, LinkRow, menuItems, MoreMenu, onDesktop, PageFrame, toneText, useReturnFocus, type MenuItem } from "./PageParts";
import { usePhone } from "./phone";
import { PANEL_PATH, type TicketView as View } from "./route";
import { effortText } from "./run";
import { ReviewTab, RunTab, useRun } from "./RunTabs";
import { sharedPath, ticketView } from "./shared";
import { useNow, useRefusal, useWork } from "./work";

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
    : <TicketPage key={t.id} {...page} t={t} requesting={view === "request"} toSpec={toSpec} toView={toView} />;
}

function TicketPage({ spec, project, projects, alert, t, requesting, toSpec, toView }: Props & { t: Ticket; requesting: boolean; toSpec(): void; toView(view: View | null): void }) {
  const navigate = useBbNavigate();
  const now = useNow();
  const phone = usePhone();
  const work = useWork(spec);
  const [open, setOpen] = useState<"edit" | "delete" | null>(null);
  const [asking, setAsking] = useState(false);
  const [refusal, setRefusal] = useRefusal(spec);
  const more = useRef<HTMLButtonElement>(null);
  const sdk = useSdk();
  /** The question that the user answered here. It shows until the ticket goes on. */
  const [answered, setAnswered] = useState<string | null>(null);
  const question = `${t.run?.since} ${asks(t)?.text}`;
  // What the user types is kept here, because turning a phone replaces everything inside the frame.
  const [draft, setDraft] = useState({ question, answer: "" });
  const [note, setNote] = useState("");
  if (!requesting && note) setNote("");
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
      if (moved.kind === "refused") setRefusal({ ticket: t.id, ...moved });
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
      case "requestChanges": return move("Running");
    }
  }
  if (open === "edit") return <TicketForm spec={spec} ticket={t} projects={projects} onClose={() => setOpen(null)} />;

  const actions = ticketActions(spec, t);
  const { bar, more: below } = phoneTicketActions(spec, t, canRequest);
  const request = { label: "Request changes", text: "Sends it back with a note", choose: () => move("Running") };
  const items: MenuItem[] = [
    ...(phone ? menuItems(below, act, navigate) : canRequest && !requesting ? [request] : []),
    ...(actions.some(a => a.do === "reReview") && startable(spec, t)
      ? [{ label: "Retry", text: "Sends the ticket back to its implementer first", choose: start }] : []),
    { label: "Edit ticket", text: "Text, project, order and effort", disabled: phone ? onDesktop : t.running && "Stop the ticket first", choose: () => setOpen("edit") },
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

  const why = reason && (
    <section aria-label="Why it waits" className="flex flex-col gap-2 border-b border-border-hairline pb-7 max-md:border-0 max-md:pb-0">
      <h2 className="text-xl leading-7 font-semibold tracking-[-0.01em] text-[var(--ting-text-strong,var(--foreground))] wrap-anywhere max-md:text-[18px] max-md:leading-6.5">{reason.title}</h2>
      {reason.text ? <Markdown content={reason.text} className={cn("text-[14px] leading-5.5 max-md:text-[15px]", secondary)} /> : null}
    </section>
  );
  const what = text ? <Markdown content={text} className={prose} /> : !criteria.length && <p className={cn("text-[14px] leading-5", secondary)}>No description</p>;
  const checklist = criteria.length > 0 && (
    <ul aria-label="Checklist" className="flex flex-col gap-3 max-md:gap-2">
      {criteria.map((item, i) => (
        <li key={i} className="flex gap-3 max-md:gap-2.5">
          <CheckMark confirmed={confirmed[i] ? "Confirmed by a review" : null} />
          <div className="min-w-0 wrap-anywhere"><Markdown content={item} className={cn("text-[14px] leading-5 max-md:text-[15px] max-md:leading-5.5", bodyText)} /></div>
        </li>
      ))}
    </ul>
  );
  const rest = sections?.rest && <Markdown content={sections.rest} className={cn(prose, "text-[14px] leading-5.5")} />;
  const evidence = t.project && t.pr && <Evidence input={input} open={() => toView("evidence")} />;
  const happened = (
    <section className="flex flex-col gap-3.5">
      <h2 className="text-[14px] leading-5 font-semibold max-md:text-[15px] max-md:leading-5.5">What happened</h2>
      <ol className="flex flex-col gap-3.5">
        {events.map((e, i) => (
          <li key={i} className="flex gap-4">
            <span className={cn("w-11 shrink-0 text-[13px] leading-5 max-md:w-12 max-md:whitespace-nowrap", secondary)}>{e.at}</span>
            <span className={cn("min-w-0 flex-1 text-[14px] leading-5 wrap-anywhere", e.tone ? toneText[e.tone] : bodyText)}>{e.text}</span>
          </li>
        ))}
      </ol>
    </section>
  );
  const code = files && <LinkRow label={files.label} note={`${files.files} ${files.files === 1 ? "file" : "files"}`} open={() => toView("code")} />;
  const form = requesting && canRequest && <RequestChanges spec={spec} busy={work.busy} note={note} setNote={setNote} cancel={() => toView(null)} send={note => void work.requestChanges(t, note, () => toView(null))} />;
  const menu = <MoreMenu items={items} trigger={more} />;
  /** Fields and their buttons are apart on a phone, so that the buttons stay above the keyboard. */
  const submit = (form: string, label: string) => <button key={label} type="submit" form={form} disabled={work.busy} className={buttonLook(true)}>{label}</button>;
  const phoneBar = form ? <><button type="button" onClick={() => toView(null)} className={buttonLook()}>Cancel</button>{submit("request-changes", "Request changes")}</>
    : bar.length > 0 && bar.filter(a => a.do !== "answer" || answered !== question).map(a => a.do === "answer" ? submit("answer", a.label) : <ActionButton key={a.label} action={a} busy={work.busy} act={act} />);

  return (
    <PageFrame phone={{ bar: phoneBar, menu }} gap={requesting && canRequest ? "@min-[1000px]:gap-7" : "@min-[1000px]:gap-11"} title={t.title} heading={phone ? phoneTicketHeading(spec, t, now) : ticketHeading(spec, t, now)}
      back={<Back label={spec.title} onClick={toSpec} />}
      alert={<>{alert}{(work.error ?? runError?.message) ? <p role="alert" className="text-[14px] leading-5 text-destructive">{work.error ?? runError?.message}</p> : null}
        {refusal ? <div className="flex flex-wrap items-center gap-2.5">
          <p role="alert" className="text-[14px] leading-5 text-warning">{refusal.reason}.</p>
          {refusal.thread ? <button type="button" onClick={() => navigate.toThread(refusal.thread!)} className={buttonLook()}>Open thread</button> : null}
        </div> : null}</>}
      actions={<>
        {actions.map(action => <ActionButton key={action.label} action={action} busy={work.busy} act={act} />)}
        {canRequest && !requesting ? <button type="button" onClick={request.choose} className={cn(buttonLook(), "@min-[1000px]:hidden")}>{request.label}</button> : null}
        {menu}
      </>}>
      {asking && low ? <AskLow question={low} busy={work.busy}
        wait={() => { setAsking(false); if (canWait) void work.runNext([t]); }} start={() => { setAsking(false); void work.startTicketAnyway(t); }} /> : null}
      {phone ? <>
        {form}{why}
        {canAnswer(spec, t) ? (answered === question ? <p role="status" className={cn("text-[15px] leading-5.5", secondary)}>Answer sent. The ticket goes on by itself.</p>
          : <AnswerBox answer={draft.question === question ? draft.answer : ""} setAnswer={answer => setDraft({ question, answer })} send={text => void work.attempt(async () => {
            await sdk.threads.send({ threadId: t.run!.thread!, mode: "auto", input: [{ type: "text", text, mentions: [] }] });
            setAnswered(question);
          })} />) : null}
        {checklist}{evidence}{code}
        {what ? <section className="flex flex-col gap-2.5"><h2 className="text-[15px] leading-5.5 font-semibold">What to build</h2>{what}</section> : null}
        {rest}{happened}
      </> : (
        <div className="flex flex-col gap-10 @min-[1000px]:flex-row @min-[1000px]:items-start @min-[1000px]:gap-[clamp(40px,8.7cqw,120px)]">
          <div className="flex min-w-0 flex-col gap-7 @min-[1000px]:w-155 @min-[1000px]:shrink">{form}{why}{what}{checklist}{rest}{evidence}</div>
          <div className="flex min-w-0 flex-col gap-7 @min-[1000px]:min-w-70 @min-[1000px]:flex-1">{happened}{code}</div>
        </div>
      )}
      {open === "delete" && <DeleteDialog project={project} spec={spec} ticket={t} onClose={() => setOpen(null)} />}
    </PageFrame>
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
    <section className="flex flex-col gap-3.5 border-t border-border-hairline pt-5 max-md:gap-2.5 max-md:border-0 max-md:pt-0">
      <h2>
        <button type="button" onClick={open} className={cn("flex w-full items-center gap-2.5 rounded-sm text-left hover:underline max-md:gap-2", focus)}>
          <span className="flex-1 text-[14px] leading-5 font-semibold max-md:text-[15px] max-md:leading-5.5">Evidence</span>
          <span className={cn("text-[13px] leading-4", tone === "warning" ? toneText.warning : secondary)}>{label}</span>
          <Glyph d={chevronRight} />
        </button>
      </h2>
      {images.length > 0 && (
        <div className="flex gap-4 max-md:gap-2.5">
          {images.map(({ side, src }) => (
            <figure key={side} className="flex min-w-0 flex-1 flex-col gap-2 max-md:gap-1.5">
              <img src={src} alt={`The screen ${side} the change`} className="h-42.5 w-full rounded-md border border-border bg-card max-md:h-27.5 max-md:border-input max-md:bg-popover object-cover object-top" />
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
  const settings = experimental_useRpcQuery({ contract: rpcContract, method: "modelSettings", input: { project: null } });
  const { status, note } = ticketView(spec, t, projects);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-col gap-3 border-b border-border-hairline px-4 pt-6 pb-4 xl:px-10">
        <Back label={t.title} onClick={toTicket} />
        <h1 className="text-xl leading-7 font-semibold tracking-[-0.01em]">{viewNames[view]}</h1>
        {alert}
        {view === "run" && data && settings.data ? <p className={cn("text-[13px] leading-4.5", secondary)}>
          Effort: {effortText(t, spec.builder, settings.data.builder, data.record)}{t.specialists.length > 0 && ` · Specialists: ${t.specialists.join(", ")}`}
        </p> : null}
      </header>
      {view === "run" ? <RunTab input={input} canImplement={false} tracker="ting" effort={t.effort ?? spec.builder?.reasoningLevel ?? null} reviewEffort={spec.reviewer?.reasoningLevel ?? null} />
        : <ReviewTab input={input} reviewable={t.run?.reviewable} synced={status === "review" || status === "done" || note === "Awaiting re-review" ? note : null}
            done={status === "done" && !t.unmerged} pr={null} canRetry={false} canResolve={false} onClose={toTicket} />}
    </div>
  );
}
