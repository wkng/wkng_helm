// The page of a spec. Follows boards 2 and 2b of the Paper page "Ting board · all states".
import { experimental_useRpcMutation, Markdown, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { exportPlan } from "../backlog";
import { rpcContract } from "../rpc";
import { DEFAULT_GRILL } from "../skill-thread";
import { columns, type Column } from "../states";
import { DeleteDialog, EditSpec, field, TicketForm, type Projects } from "./BacklogForms";
import { GithubComments, useGithubComments } from "./ChangeRequests";
import { focus, secondary, StateIcon } from "./Overview";
import { cardLine, choosesAmount, hasCode, lowQuestion, rewordedSpec, selection, specActions, specBanner, specHeading, tokensLeft, type Action, type Spec, type Ticket } from "./page";
import { ActionButton, AskLow, Back, MoreMenu, notice, PageFrame, Segmented, toneText, useReturnFocus, type MenuItem } from "./PageParts";
import { ApprovalPage, SpecChanges, TicketsLeft } from "./PlanPages";
import { PANEL_PATH } from "./route";
import { sharedPath, specView } from "./shared";
import { SpecTab } from "./SpecDetails";
import { Button, keepEscape } from "./ui";
import { useNow, useWork } from "./work";

type Open = "edit" | "addTicket" | "text" | "changes" | null;
type Start = "run" | "resume" | "retry";
type Dialog = "review" | "delete" | "export" | "link" | null;

export function SpecView({ spec, project, projects, alert }: { spec: Spec; project: string; projects: Projects; alert: ReactNode }) {
  const navigate = useBbNavigate();
  const now = useNow();
  const work = useWork(spec);
  const plan = experimental_useRpcMutation({ contract: rpcContract, method: "planSpec" });
  const [amount, setAmount] = useState<"one" | "whole">("one");
  const [open, setOpen] = useState<Open>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [asking, setAsking] = useState<Start | null>(null);
  const github = useGithubComments(spec);
  const more = useRef<HTMLButtonElement>(null);
  useReturnFocus(open !== null, more);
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
  const planWith = (skill: typeof DEFAULT_GRILL) => work.attempt(async () =>
    navigate.toThread(await plan.mutate({ id: spec.id, project: projects.find(p => p.id === spec.planningProject)?.id ?? project, skill })));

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
      case "plan": return void planWith(DEFAULT_GRILL);
      case "readReview": return setDialog("review");
      case "code": return toCode();
      case "evidence": return toEvidence();
      case "view": return navigate.toPluginPanel(PANEL_PATH, { subPath: [sharedPath(project, String(spec.id), `T-${action.ticket}`), action.view].filter(Boolean).join("/") });
    }
  }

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

  const heading = specHeading(spec, now);
  const banner = specBanner(spec, now);
  const running = spec.tickets.some(t => t.running);
  const over = spec.state.state === "Merged" || spec.state.state === "Dropped";
  const linked = new Set(actions.flatMap(a => a.do === "link" ? [a.url] : []));
  const pulls = [...new Set([...spec.pullRequests.map(p => p.url), ...spec.pulls.map(p => `https://github.com/${p.repository}/pull/${p.number}`), ...(spec.docsPr ? [spec.docsPr] : [])])];
  const otherGrill = DEFAULT_GRILL === "grill-me" ? "grill-with-docs" : "grill-me";
  const items: MenuItem[] = [
    ...(actions.some(a => a.do === "edit") ? [] : [{ label: "Edit spec", text: "Name and text", choose: () => setOpen("edit") }]),
    ...(over ? [] : [{ label: "Add a ticket", text: spec.pullRequests.some(p => p.state === "open") ? "Joins this pull request" : "Becomes part of this spec", choose: () => setOpen("addTicket") }]),
    ...(hasCode(spec) && !actions.some(a => a.do === "code") ? [{ label: "Code changes", text: "What all tickets changed together", choose: toCode }] : []),
    ...(hasCode(spec) ? [{ label: "Evidence", text: "Look through and publish", choose: toEvidence }] : []),
    { label: "Read spec", text: "The whole text, with its stories", choose: () => setOpen("text") },
    ...((running || (spec.manager && !spec.manager.paused)) && !actions.some(a => a.do === "stop")
      ? [{ label: "Stop now", text: "Ends running work, keeps the code", choose: () => void work.stop() }] : []),
    ...(spec.thread || over ? [] : [
      ...(actions.some(a => a.do === "plan") ? [] : [{ label: "Plan in chat", text: "Opens a planning thread", choose: () => void planWith(DEFAULT_GRILL) }]),
      { label: otherGrill === "grill-with-docs" ? "Plan with docs" : "Plan without docs", text: otherGrill === "grill-with-docs" ? "Also updates the glossary and decisions" : "Leaves the glossary and decisions alone", choose: () => void planWith(otherGrill) },
    ]),
    ...pulls.filter(url => !linked.has(url)).map(url => ({ label: `Open PR #${url.split("/").pop()}`, text: url.split("/").slice(3, 5).join("/"), choose: () => navigate.openUrl(url) })),
    ...(spec.pulls.some(p => p.project === project) ? [] : [{ label: "Link a pull request", text: "Tickets are published to it", choose: () => setDialog("link") }]),
    { label: "Export Markdown", text: "The spec and its tickets as text", choose: () => setDialog("export") },
    ...(over ? [] : [{ label: "Drop", text: "Not doing it. You can bring it back", choose: () => void work.drop() }]),
    { label: "Delete", danger: true, disabled: running && "Stop the running tickets first", choose: () => setDialog("delete"),
      text: spec.tickets.length ? `Removes the spec and its ${spec.tickets.length === 1 ? "ticket" : `${spec.tickets.length} tickets`} for good` : "Removes the spec for good" },
  ];
  // The choice of how much to start sits before the button that starts it.
  const starts = actions.findIndex(a => a.do === "run" || a.do === "resume");
  const starter = actions.map(a => a.do).find(isStart);
  const left = starter && tokensLeft(starting(starter));
  // Gone once the tokens are back, or when the button it belongs to is.
  const question = asking && asking === starter ? lowQuestion(starting(asking), !!spec.thread, now) : null;

  return (
    <PageFrame
      back={<Back label="Specs" onClick={() => navigate.toPluginPanel(PANEL_PATH, { subPath: "" })} />}
      title={spec.title} heading={heading} gap={banner || question || github.pull ? "@min-[1000px]:gap-7" : "@min-[1000px]:gap-8"}
      alert={<>{alert}{work.error && <p role="alert" className="text-[14px] leading-5 text-destructive">{work.error}</p>}
        {!spec.docsPr && spec.docsCommit && <p className={cn("text-[13px] leading-4.5", secondary)}>Planning docs pending · retry publish-docs in the spec thread</p>}</>}
      actions={<>
        {left && <p className={cn("pr-1.5 text-[13px] leading-4.5", toneText[left.tone])}>{left.text}</p>}
        {actions.map((action, i) => (
          <div key={action.label} className="contents">
            {i === starts && chooses && !question && <Segmented<"one" | "whole"> label="How much to run" value={amount} onChange={setAmount} options={[["one", "One ticket"], ["whole", "Whole spec"]]} />}
            <ActionButton action={action} busy={work.busy || (action.do === "fixComments" && !github.fix)} act={act} />
          </div>
        ))}
        <MoreMenu items={items} trigger={more} />
      </>}>
      {question && asking && <AskLow question={question} busy={work.busy}
        wait={() => { setAsking(null); if (spec.thread) start(asking); }} start={() => { setAsking(null); startAnyway(asking); }} />}
      {banner && !question && (
        <section aria-label="Status" className={notice}>
          <div className="flex min-w-0 flex-col gap-0.5 text-[14px] leading-5">
            <p className={cn("font-semibold wrap-anywhere", banner.tone && toneText[banner.tone])}>{banner.title}</p>
            {banner.text && <p className={cn("wrap-anywhere", secondary)}>{banner.text}</p>}
          </div>
          {banner.aside && <p className="shrink-0 text-[13px] leading-4 font-medium">{banner.aside}</p>}
          {banner.choices && <div className="flex flex-wrap gap-4">
            {banner.choices.map(action => <ActionButton key={action.label} action={action} busy={work.busy} act={act} />)}
          </div>}
          {banner.action && <ActionButton action={banner.action} busy={work.busy} act={act} className={cn("shrink-0 rounded-sm text-[13px] leading-4 font-medium hover:underline", focus)} />}
        </section>
      )}
      {github.pull && <GithubComments spec={spec} github={github} />}
      {github.pull && spec.tickets.every(t => t.status === "done") ? null : spec.state.state === "Waiting for approval" ? <ApprovalPage spec={spec} openTicket={toTicket} openText={() => setOpen("text")} />
        : rewordedSpec(spec) && !over ? <TicketsLeft spec={spec} openTicket={toTicket} add={() => setOpen("addTicket")} />
        : spec.tickets.length > 0 ? <Steps spec={spec} now={now} open={toTicket} /> : !over && (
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

function Steps({ spec, now, open }: { spec: Spec; now: Date; open(id: string): void }) {
  return (
    <div className="flex flex-col gap-7 @min-[760px]:flex-row @min-[760px]:items-start @min-[760px]:gap-4">
      {columns.map(name => <Step key={name} name={name} spec={spec} now={now} tickets={spec.tickets.filter(t => t.state.column === name)} open={open} />)}
    </div>
  );
}

/** Steps without tickets are left out where the steps are below each other. */
function Step({ name, spec, now, tickets, open }: { name: Column; spec: Spec; now: Date; tickets: Ticket[]; open(id: string): void }) {
  return (
    <section aria-label={name} className={cn("flex min-w-0 flex-col gap-2.5 @min-[760px]:flex-1", !tickets.length && "hidden @min-[760px]:flex")}>
      <h2 className="flex items-center gap-2 pb-1.5 text-[14px] leading-5">
        <StateIcon name={name} /><span className="font-semibold">{name}</span> <span className={secondary}>{tickets.length}</span>
      </h2>
      {tickets.length > 0 && <ul className="flex flex-col gap-2.5">
        {tickets.map(t => {
          const line = cardLine(spec, t, now);
          return (
            <li key={t.id}>
              <button type="button" onClick={() => open(`T-${t.id}`)}
                className={cn("flex w-full flex-col gap-1 rounded-lg border border-border bg-popover p-4 text-left hover:bg-accent", focus)}>
                <span className="text-[14px] leading-5 font-medium wrap-anywhere">{t.title}</span>
                <span className={cn("line-clamp-4 text-[13px] leading-4 wrap-anywhere", secondary)}>
                  <span className="whitespace-nowrap">T-{t.id}</span>{line && <>
                    {" · "}<span className={toneText[line.tone]}>{t.state.mark === "needs you" && <span className="sr-only">Needs you: </span>}{line.text}</span>
                  </>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>}
    </section>
  );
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
      {link.error && <p role="alert" className="text-[14px] text-destructive">{link.error.message}</p>}
      <Button variant="primary" className="self-start" type="submit" disabled={link.isPending}>Link PR</Button>
    </form>
  );
}
