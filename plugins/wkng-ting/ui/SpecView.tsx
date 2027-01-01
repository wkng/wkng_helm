// The page of a spec. Follows boards 2, 2b and 9 of the Paper page "Ting board · all states".
import { experimental_useRpcMutation, experimental_useRpcQuery, Markdown, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { exportPlan } from "../backlog";
import { rpcContract } from "../rpc";
import { DEFAULT_GRILL, type GrillSkill } from "../skill-thread";
import { named, startable, type Column } from "../states";
import { DeleteDialog, EditSpec, field, PlanSpec, TicketForm, type Projects } from "./BacklogForms";
import { GithubComments, useGithubComments } from "./ChangeRequests";
import { focus, secondary } from "./Overview";
import { choosesAmount, hasCode, lowQuestion, phoneSpecActions, phoneSpecHeading, requestedPull, rewordedSpec, selection, specActions, specBanner, specHeading, ticketCanWait, tokensLeft, tokensLeftUntil, verified, type Action, type Spec, type Ticket } from "./page";
import { ActionButton, AskLow, Back, CheckMark, LinkRow, menuItems, MoreMenu, notice, onDesktop, PageFrame, Segmented, toneText, useReturnFocus, type MenuItem } from "./PageParts";
import { usePhone } from "./phone";
import { modelsInUse } from "./run";
import { ApprovalPage, SpecChanges, TicketsLeft } from "./PlanPages";
import { PANEL_PATH } from "./route";
import { sharedPath, specView } from "./shared";
import { SpecTab } from "./SpecDetails";
import { PhoneSteps, Steps } from "./Steps";
import { Button, keepEscape } from "./ui";
import { useNow, useRefusal, useWork } from "./work";

type Open = "edit" | "addTicket" | "text" | "changes" | null;
type Start = "run" | "resume" | "retry";
type Dialog = "review" | "delete" | "export" | "link" | null;

export function SpecView({ spec, project, projects, alert }: { spec: Spec; project: string; projects: Projects; alert: ReactNode }) {
  const navigate = useBbNavigate();
  const now = useNow();
  const phone = usePhone();
  const work = useWork(spec);
  const [amount, setAmount] = useState<"one" | "whole">("one");
  const [open, setOpen] = useState<Open>(null);
  /** The skill to plan with, while the user chooses who leads. */
  const [planning, setPlanning] = useState<GrillSkill | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [asking, setAsking] = useState<Start | null>(null);
  const [refusal, setRefusal] = useRefusal(spec);
  /** The ticket the user moved to Running with few tokens left. */
  const [moving, setMoving] = useState<number | null>(null);
  const github = useGithubComments(spec);
  const more = useRef<HTMLButtonElement>(null);
  useReturnFocus(open !== null || planning !== null, more);
  useReturnFocus(dialog !== null && dialog !== "review", more);

  const toSpec = () => setOpen(null);
  const toCode = () => navigate.toPluginPanel(PANEL_PATH, { subPath: `${sharedPath(project, String(spec.id))}/code` });
  const toEvidence = () => navigate.toPluginPanel(PANEL_PATH, { subPath: `${sharedPath(project, String(spec.id))}/evidence` });
  const toTicket = (id: string) => navigate.toPluginPanel(PANEL_PATH, { subPath: sharedPath(project, String(spec.id), id) });
  const chooses = choosesAmount(spec);
  const whole = chooses && amount === "whole";
  const isStart = (action: Action["do"]): action is Start => action === "run" || action === "resume" || action === "retry";
  /** Everything that is left, and not only the next ticket. */
  const all = (action: Start) => action === "retry" || whole || (action === "resume" && !chooses);
  const starting = (action: Start) => selection(spec, action, all(action));
  const start = (action: Start) => void (all(action) ? work.runAll : work.runNext)(starting(action));
  const startAnyway = (action: Start) => void (all(action) ? work.runAllAnyway : work.runNextAnyway)(starting(action));
  const move = (t: Ticket, to: Column) => void work.move(t, to, moved => {
    if (moved.kind === "refused") setRefusal({ ticket: t.id, reason: moved.reason, thread: moved.thread, seen: moved.seen });
    else if (moved.kind === "fewTokens") setMoving(t.id);
    else if (moved.kind === "requestChanges") navigate.toPluginPanel(PANEL_PATH, { subPath: `${sharedPath(project, String(spec.id), `T-${t.id}`)}/request` });
  });

  function act(action: Action) {
    switch (action.do) {
      case "run": case "resume": case "retry": return lowQuestion(starting(action.do), !!spec.thread, now) ? setAsking(action.do) : start(action.do);
      case "startAnyway": return void work.goOnAnyway();
      case "pause": return void work.pause();
      case "stop": return void work.stop();
      case "bringBack": return void work.bringBack();
      case "acceptSuggestion": return void work.acceptSuggestion(id => navigate.toPluginPanel(PANEL_PATH, { subPath: sharedPath(project, String(id)) }));
      case "declineSuggestion": return void work.declineSuggestion();
      case "approve": return void work.approve(action.tickets);
      case "continue": setOpen(null); return void work.approve([]);
      case "edit": return setOpen("edit");
      case "changes": return setOpen("changes");
      case "reReview": return void work.reviewTicket(spec.tickets.find(t => t.id === action.ticket)!);
      case "accept": case "finalReview": return void work.approveReview();
      case "fixComments": return github.fix ? void work.fixComments(github.fix) : undefined;
      case "plan": return setPlanning(DEFAULT_GRILL);
      case "readReview": return setDialog("review");
      case "code": return toCode();
      case "evidence": return toEvidence();
      case "view": return navigate.toPluginPanel(PANEL_PATH, { subPath: [sharedPath(project, String(spec.id), `T-${action.ticket}`), action.view].filter(Boolean).join("/") });
    }
  }

  if (planning && !spec.thread) return <PlanSpec spec={spec} project={projects.find(p => p.id === spec.planningProject)?.id ?? project} skill={planning} onClose={() => setPlanning(null)} />;
  if (open === "edit") return <EditSpec spec={spec} projects={projects} onClose={toSpec} />;
  if (open === "addTicket") return <TicketForm spec={spec} projects={projects} onClose={toSpec} />;
  if (open === "text") return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto px-4 pt-6 pb-12 xl:px-10">
      <Back label={spec.title} onClick={toSpec} />
      <SpecTab spec={specView(spec, projects)} source={null} input={{ project, spec: `S-${spec.id}` }} onOpenTicket={toTicket} />
    </div>
  );

  const actions = specActions(spec);
  if (open === "changes" && spec.oldText) return <SpecChanges spec={spec} old={spec.oldText} onBack={toSpec}
    actions={actions.filter(a => a.do === "continue").map(a => <ActionButton key={a.label} action={a} busy={work.busy} act={act} />)} />;

  const heading = phone ? phoneSpecHeading(spec, now) : specHeading(spec, now);
  const ready = phone && spec.state.state === "Ready to merge";
  const banner = ready ? null : specBanner(spec, now);
  const { bar, more: below } = phoneSpecActions(spec);
  const running = spec.tickets.some(t => t.running);
  const over = spec.state.state === "Merged" || spec.state.state === "Dropped";
  const linked = new Set(actions.flatMap(a => a.do === "link" ? [a.url] : []));
  const pulls = [...new Set([...spec.pullRequests.map(p => p.url), ...spec.pulls.map(p => `https://github.com/${p.repository}/pull/${p.number}`), ...(spec.docsPr ? [spec.docsPr] : [])])];
  const otherGrill = DEFAULT_GRILL === "grill-me" ? "grill-with-docs" : "grill-me";
  const items: MenuItem[] = [
    ...(phone ? menuItems(below, act, navigate) : []),
    ...(!phone && actions.some(a => a.do === "edit") ? [] : [{ label: "Edit spec", text: "Name, text and models", disabled: phone && onDesktop, choose: () => setOpen("edit") }]),
    ...(over ? [] : [{ label: "Add a ticket", text: spec.pullRequests.some(p => p.state === "open") ? "Joins this pull request" : "Becomes part of this spec", disabled: phone && onDesktop, choose: () => setOpen("addTicket") }]),
    ...(ready || !hasCode(spec) || (!phone && actions.some(a => a.do === "code")) ? [] : [{ label: "Code changes", text: "What all tickets changed together", choose: toCode }]),
    ...(hasCode(spec) && !ready ? [{ label: "Evidence", text: "Look through and publish", choose: toEvidence }] : []),
    { label: "Read spec", text: "The whole text, with its stories", choose: () => setOpen("text") },
    ...((running || (spec.manager && !spec.manager.paused)) && !actions.some(a => a.do === "stop")
      ? [{ label: "Stop now", text: "Ends running work, keeps the code", choose: () => void work.stop() }] : []),
    ...(spec.thread || over ? [] : [
      ...(actions.some(a => a.do === "plan") ? [] : [{ label: "Plan in chat", text: "Opens a planning thread", choose: () => setPlanning(DEFAULT_GRILL) }]),
      { label: otherGrill === "grill-with-docs" ? "Plan with docs" : "Plan without docs", text: otherGrill === "grill-with-docs" ? "Also updates the glossary and decisions" : "Leaves the glossary and decisions alone", choose: () => setPlanning(otherGrill) },
    ]),
    ...pulls.filter(url => !linked.has(url)).map(url => ({ label: `Open PR #${url.split("/").pop()}`, text: url.split("/").slice(3, 5).join("/"), choose: () => navigate.openUrl(url) })),
    ...(spec.pulls.some(p => p.project === project) ? [] : [{ label: "Link a pull request", text: "Tickets are published to it", disabled: phone && onDesktop, choose: () => setDialog("link") }]),
    { label: "Export Markdown", text: "The spec and its tickets as text", choose: () => setDialog("export") },
    ...(over ? [] : [{ label: "Drop", text: "Not doing it. You can bring it back", choose: () => void work.drop() }]),
    { label: "Delete", danger: true, disabled: running && "Stop the running tickets first", choose: () => setDialog("delete"),
      text: spec.tickets.length ? `Removes the spec and its ${spec.tickets.length === 1 ? "ticket" : `${spec.tickets.length} tickets`} for good` : "Removes the spec for good" },
  ];
  // The choice of how much to start sits before the button that starts it.
  const starts = actions.findIndex(a => a.do === "run" || a.do === "resume");
  const starter = actions.map(a => a.do).find(isStart);
  const left = starter && (phone ? tokensLeftUntil(starting(starter), now) : tokensLeft(starting(starter)));
  // Gone once the tokens are back, or when the button it belongs to is.
  const question = asking && asking === starter ? lowQuestion(starting(asking), !!spec.thread, now) : null;
  const moved = spec.tickets.find(t => t.id === moving && startable(spec, t));
  const refused = spec.tickets.find(t => t.id === refusal?.ticket);
  const canWait = !!moved && ticketCanWait(spec, moved);
  const moveQuestion = moved && !question ? lowQuestion([moved], canWait, now) : null;

  const howMuch = chooses && !question && <Segmented<"one" | "whole"> label="How much to run" value={amount} onChange={setAmount} options={[["one", "One ticket"], ["whole", "Whole spec"]]} />;
  const button = (action: Action) => <ActionButton key={action.label} action={action} busy={work.busy || (action.do === "fixComments" && !github.fix)} act={act} />;
  const menu = <MoreMenu items={items} trigger={more} />;

  return (
    <PageFrame
      phone={{ bar: bar.length > 0 && bar.map(button), menu }}
      back={<Back label="Specs" onClick={() => navigate.toPluginPanel(PANEL_PATH, { subPath: "" })} />}
      title={spec.title} heading={heading} gap={banner || question || moveQuestion || github.pull ? "@min-[1000px]:gap-7" : "@min-[1000px]:gap-8"}
      alert={<>{alert}{work.error ? <p role="alert" className="text-[14px] leading-5 text-destructive">{work.error}</p> : null}
        {!spec.docsPr && spec.docsCommit ? <p className={cn("text-[13px] leading-4.5", secondary)}>Planning docs pending · retry publish-docs in the spec thread</p> : null}</>}
      actions={<>
        {left ? <p className={cn("pr-1.5 text-[13px] leading-4.5", toneText[left.tone])}>{left.text}</p> : null}
        {actions.map((action, i) => (
          <div key={action.label} className="contents">
            {i === starts && howMuch}
            {button(action)}
          </div>
        ))}
        {menu}
      </>}>
      <Models spec={spec} />
      {phone && starts >= 0 ? howMuch : null}
      {phone && left ? <p className={cn("text-[13px] leading-4.5", toneText[left.tone])}>{left.text}</p> : null}
      {ready ? <Ready spec={spec} toEvidence={toEvidence} toCode={toCode} /> : null}
      {question && asking ? <AskLow question={question} busy={work.busy}
        wait={() => { setAsking(null); if (spec.thread) start(asking); }} start={() => { setAsking(null); startAnyway(asking); }} /> : null}
      {moveQuestion && moved ? <AskLow question={moveQuestion} busy={work.busy}
        wait={() => { setMoving(null); if (canWait) void work.runNext([moved]); }} start={() => { setMoving(null); void work.startTicketAnyway(moved); }} /> : null}
      <p role="status" className="sr-only">{refused ? `${named(refused)} stays in ${refused.state.column}. ${refusal!.reason}` : null}</p>
      {banner && !question && !moveQuestion ? (
        <section aria-label="Status" className={notice}>
          <div className="flex min-w-0 flex-col gap-0.5 text-[14px] leading-5">
            <p className={cn("font-semibold wrap-anywhere", banner.tone && toneText[banner.tone])}>{banner.title}</p>
            {banner.text ? <p className={cn("wrap-anywhere", secondary)}>{banner.text}</p> : null}
          </div>
          {banner.aside ? <p className="shrink-0 text-[13px] leading-4 font-medium">{banner.aside}</p> : null}
          {banner.choices ? <div className="flex flex-wrap gap-4">
            {banner.choices.map(action => <ActionButton key={action.label} action={action} busy={work.busy} act={act} />)}
          </div> : null}
          {banner.action ? <ActionButton action={banner.action} busy={work.busy} act={act} className={cn("shrink-0 rounded-sm text-[13px] leading-4 font-medium hover:underline", focus)} /> : null}
        </section>
      ) : null}
      {github.pull ? <GithubComments spec={spec} github={github} /> : null}
      {requestedPull(spec) && spec.tickets.every(t => t.status === "done") ? null : spec.state.state === "Waiting for approval" ? <ApprovalPage spec={spec} openTicket={toTicket} openText={() => setOpen("text")} />
        : rewordedSpec(spec) && !over ? <TicketsLeft spec={spec} openTicket={toTicket} add={phone ? null : () => setOpen("addTicket")} />
        : spec.tickets.length > 0 && phone ? <PhoneSteps spec={spec} now={now} open={toTicket} />
        : spec.tickets.length > 0 ? <Steps spec={spec} now={now} refusal={refusal} open={toTicket} pickUp={() => setRefusal(null)} move={move} /> : !over && (
        <div className="flex max-w-115 flex-col gap-2 pt-2">
          <h2 className="text-xl leading-7 font-semibold tracking-[-0.01em]">No tickets yet</h2>
          <p className={cn("text-[14px] leading-5.5", secondary)}>Plan it in chat. The agent asks what’s unclear, then the tickets show up here.</p>
        </div>
      )}
      {dialog === "delete" && <DeleteDialog project={project} spec={spec} onClose={() => setDialog(null)} />}
      {dialog === "review" && <Sheet title="Final review" onClose={() => setDialog(null)}>
        <Markdown content={spec.finalReview?.report ?? ""} className="text-[14px] leading-5.5" />
      </Sheet>}
      {dialog === "export" && <Sheet title="Export Markdown" onClose={() => setDialog(null)}>
        <textarea aria-label="Markdown" className={field} readOnly rows={16} onFocus={e => e.currentTarget.select()} value={exportPlan(spec)} />
      </Sheet>}
      {dialog === "link" && <Sheet title="Link a pull request" onClose={() => setDialog(null)}>
        <LinkPull spec={spec} project={project} name={projects.find(p => p.id === project)?.name} onDone={() => setDialog(null)} />
      </Sheet>}
    </PageFrame>
  );
}

/** Who leads, builds and reviews. */
function Models({ spec }: { spec: Spec }) {
  const { data } = experimental_useRpcQuery({ contract: rpcContract, method: "modelSettings", input: { project: null } });
  const boss = experimental_useRpcQuery({ contract: rpcContract, method: "boss", input: { thread: spec.thread ?? "" }, enabled: !!spec.thread });
  return data && <p className={cn("text-[13px] leading-4.5 wrap-anywhere", secondary)}>{modelsInUse(spec, data, boss.data).join(" · ")}</p>;
}

/** What was checked before a spec could be merged, and what there is to look at. */
function Ready({ spec, toEvidence, toCode }: { spec: Spec; toEvidence(): void; toCode(): void }) {
  const { data } = experimental_useRpcQuery({ contract: rpcContract, method: "specChanges", input: { spec: spec.id, ignoreWhitespace: false } });
  const files = data && new Set(data.groups.flatMap(g => g.files.map(f => `${g.repository}/${f.path}`))).size;
  const evidence = spec.unpublishedEvidence.length;
  return <>
    <ul aria-label="Checks" className="flex flex-col gap-2">
      {verified(spec).map(line => <li key={line} className="flex gap-2.5 text-[15px] leading-5.5 text-[var(--ting-text-body,var(--foreground))]"><CheckMark confirmed="Checked" />{line}</li>)}
    </ul>
    <div>
      <LinkRow label="Evidence" note={evidence ? `${evidence} ready to publish` : ""} tone="warning" open={toEvidence} />
      <LinkRow label="Code changes" note={files ? `${files} ${files === 1 ? "file" : "files"}` : ""} open={toCode} />
    </div>
  </>;
}

function Sheet({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog ref={dialog} aria-label={title} onClose={onClose} onKeyDown={keepEscape}
      className="m-auto w-[640px] max-w-[90vw] rounded-xl border border-border bg-popover p-5 text-foreground shadow-xl backdrop:bg-black/40">
      <div className="flex flex-col gap-4">
        <h2 className="text-[16px] font-semibold">{title}</h2>
        <div className="max-h-[60vh] overflow-y-auto">{children}</div>
        <Button variant="secondary" className="self-end" onClick={() => dialog.current?.close()}>Close</Button>
      </div>
    </dialog>
  );
}

function LinkPull({ spec, project, name, onDone }: { spec: Spec; project: string; name?: string; onDone(): void }) {
  const link = experimental_useRpcMutation({ contract: rpcContract, method: "linkSpecPr" });
  return (
    <form className="flex flex-col gap-3 p-px" onSubmit={e => {
      e.preventDefault();
      const url = String(new FormData(e.currentTarget).get("url"));
      link.mutate({ id: spec.id, revision: spec.revision, project, url }).then(onDone).catch(() => undefined);
    }}>
      <label className="text-[14px]">{spec.strategy === "stacked" ? "Use this PR as the spec PR" : "Publish tickets to this PR"} in {name}.
        <input required type="url" name="url" placeholder="https://github.com/owner/repo/pull/123" className={cn(field, "mt-2")} />
      </label>
      {link.error ? <p role="alert" className="text-[14px] text-destructive">{link.error.message}</p> : null}
      <Button variant="primary" className="self-start" type="submit" disabled={link.isPending}>Link PR</Button>
    </form>
  );
}
