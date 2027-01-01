import { experimental_useRpcMutation, experimental_useRpcQuery, useBbNavigate, type PluginNavPanelProps, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { useEffect, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { rpcContract } from "../rpc";
import { BoardLoading, ReadStatus } from "./Loading";
import { useProject } from "./useProject";
import { Overview } from "./Overview";
import { Back, ForDesktop } from "./PageParts";
import { usePhone } from "./phone";
import { SharedBoard } from "./SharedBoard";
import { SkillsPage } from "./SkillsPage";
import { sharedView, PANEL_PATH, routePath, type Route } from "./route";
import { requestedChanges } from "../run-record";
import { ago, changeNote, groupTickets, implementable, isQuiet, statusText, statusTone, type Group, type Status, type Ticket } from "./status";
import { TicketPanel, type PanelTab } from "./TicketPanel";
import { GrillingLogTab, SpecTab } from "./SpecDetails";
import { TrackerForm } from "./TrackerForm";
import { isActive, runNote, runsOnSpec, type Run } from "./run";
import { Button, Card, CardHeader, Chevron, TingRoot, ProgressBar, Row, StatusIcon, Tabs, accentText, type Segment } from "./ui";

// Layout and type follow the Paper designs "B1 · Spec tickets" and "B2 · Spec details" (Buildable); the Spec and Grilling log tabs are in SpecDetails.

export function SpecPage({ subPath }: PluginNavPanelProps) {
  const { route, projects, project, error } = useProject(subPath);
  return (
    <TingRoot className="h-full bg-background text-foreground">
      {!route.project ? (
        <Overview />
      ) : project ? (
        sharedView(subPath, project.tracker?.kind)
          ? <SharedBoard key={subPath.split("/").slice(0, 3).join("/")} path={subPath} project={project.id} projects={projects ?? []} />
          : <ProjectPage key={project.id} project={project} route={{ ...route, project: project.id }} />
      ) : error ? (
        <Empty>{error.message}</Empty>
      ) : !projects ? (
        <BoardLoading>Loading projects…</BoardLoading>
      ) : (
        <Empty>That project no longer exists.</Empty>
      )}
    </TingRoot>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">{children}</div>;
}

type Project = PluginRpcResult<(typeof rpcContract)["projects"]>[number];

/** Project settings (design B11), opened from the sidebar's settings button. Esc goes back when there is somewhere to go. */
function SettingsPage({ project, onDone }: { project: Project; onDone?: () => void }) {
  useEffect(() => {
    if (!onDone) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) onDone();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDone]);
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[640px] flex-col gap-6 px-6 pt-9 pb-12">
        <header className="flex items-end justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-1.5">
            <p className="text-[10.5px] leading-3.5 font-semibold tracking-[0.09em] text-muted-foreground uppercase">Project settings</p>
            <h1 className="truncate text-xl leading-6 font-semibold tracking-[-0.028em]">{project.name}</h1>
          </div>
          {onDone ? (
            <button onClick={onDone} className="flex shrink-0 items-center gap-1.5 rounded-sm px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground">
              Back to specs
              <kbd className="rounded-[5px] border border-[var(--ting-control-border,var(--border))] px-1.25 py-px font-mono text-[10px] leading-3 text-subtle-foreground">esc</kbd>
            </button>
          ) : null}
        </header>
        <TrackerForm project={project} onDone={onDone} />
      </div>
    </div>
  );
}

function ProjectPage({ project, route }: { project: Project; route: Route & { project: string } }) {
  const navigate = useBbNavigate();
  const phone = usePhone();
  // Share the sidebar read across spec changes, including when the sidebar is collapsed.
  const list = experimental_useRpcQuery({
    contract: rpcContract,
    method: "specs",
    input: { project: project.id },
    enabled: !!project.tracker && project.tracker.kind !== "ting" && !route.settings,
  });
  const toSpecs = () => navigate.toPluginPanel(PANEL_PATH, { subPath: routePath({ project: project.id, spec: null, ticket: null }) });
  const toSettings = () => navigate.toPluginPanel(PANEL_PATH, { subPath: routePath({ project: project.id, spec: null, ticket: null, settings: true }) });

  // With no tracker yet there are no specs to go back to: settings is the page until one is saved.
  if (!project.tracker || route.settings) {
    const notice = phone && <ForDesktop title="Project settings" back={<Back label="Specs" onClick={() => navigate.toPluginPanel(PANEL_PATH, { subPath: "" })} />} />;
    const skills = !!project.tracker && !!route.skills;
    return <>
      {notice}
      {/* Stays behind the skills page and the notice on a phone, so what is not saved yet is still there on the way back. */}
      <div className={skills || phone ? "hidden" : "h-full"}><SettingsPage project={project} onDone={skills || phone ? undefined : toSpecs} /></div>
      {skills && !phone ? <SkillsPage project={project} onBack={toSettings} /> : null}
    </>;
  }
  if (route.spec === null) {
    if (!list.data && list.error) return <Empty>{list.error.message}</Empty>;
    if (!list.data) return <BoardLoading>Loading specs and tickets…</BoardLoading>;
    const t = project.tracker;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-sm text-muted-foreground">
        <p>{list.data.specs.length ? "Pick a spec on the left." : "No specs found."}</p>
        <p>
          Tickets come from{" "}
          <span className="font-mono text-foreground">{t.kind === "github" ? `${t.repository} (as ${t.githubUser})` : t.kind === "local" ? t.directory : "Ting"}</span>
          {t.kind === "github" && t.nightly ? ", run nightly at 02:00" : null}
          {t.pullRequests === "spec" && ", one PR per spec"}.{" "}
          <button onClick={toSettings} className="text-foreground underline underline-offset-2">
            Change
          </button>
        </p>
      </div>
    );
  }
  return <Spec key={route.spec} list={list.data} route={{ ...route, spec: route.spec }} />;
}

function Spec({ route, list }: {
  route: Route & { project: string; spec: string };
  list: PluginRpcResult<(typeof rpcContract)["specs"]> | undefined;
}) {
  const navigate = useBbNavigate();
  const [tab, setTab] = useState<"tickets" | "spec" | "grilling">("tickets");
  // Kept here so moving between tickets stays on the same panel tab.
  const [panelTab, setPanelTab] = useState<PanelTab>("details");
  const { data, error, isFetching } = experimental_useRpcQuery({ contract: rpcContract, method: "spec", input: { project: route.project, spec: route.spec } });
  const heading = data ?? list?.specs.find((s) => s.id === route.spec);
  const go = (r: Route) => navigate.toPluginPanel(PANEL_PATH, { subPath: routePath(r) });
  const open = (ticket: string, as: PanelTab) => {
    setPanelTab(as);
    go({ ...route, ticket });
  };
  const doneWord = list?.kind === "local" ? "resolved" : "merged";
  const { data: runList } = experimental_useRpcQuery({ contract: rpcContract, method: "runs", input: { project: route.project } });
  // GitHub runs are keyed by issue number alone; a markdown ticket's `NN` only within its spec.
  const runs = list ? runsOnSpec(runList ?? [], list.kind === "github" ? null : route.spec) : new Map<string, Run>();
  const tickets = data?.tickets ?? [];
  const implement = experimental_useRpcMutation({ contract: rpcContract, method: "implement" });
  const runIt = (ids: string[]) => implement.mutate({ project: route.project, spec: route.spec, tickets: ids }).catch(() => undefined);
  const remaining = implementable(tickets, runs);
  // Slots are Ting's, shared by every project.
  const { data: slots } = experimental_useRpcQuery({ contract: rpcContract, method: "slots", input: null });
  const canImplement = data?.location.kind === "github" || (!!data?.specThreadId && ![...runs.values()].some(isActive));
  const actions: RowActions = { runs, queue: !!slots && slots.used >= slots.max, onImplement: canImplement ? (id) => runIt([id]) : undefined };

  const panel =
    route.ticket === null ? null : (
      <TicketPanel
        key={route.ticket}
        input={{ project: route.project, spec: route.spec, ticket: route.ticket }}
        specLabel={data?.label ?? route.spec}
        canImplement={canImplement}
        tab={panelTab}
        onTab={setPanelTab}
        onOpen={(ref) => go({ ...route, spec: ref.spec ?? route.spec, ticket: ref.id })}
        onOpenSpec={(spec) => (spec === route.spec ? setTab("spec") : go({ ...route, spec, ticket: null }))}
        onClose={() => go({ ...route, ticket: null })}
      />
    );
  // Reviewing code takes the whole page (design B4); details sit beside the spec (design B3).
  if (panel && panelTab === "code") return <div className="flex h-full min-h-0">{panel}</div>;

  return (
    <div className="flex h-full min-h-0">
      <div className={cn("flex min-w-0 flex-1 flex-col gap-4.5 overflow-y-auto py-7", panel ? "px-8" : "px-8 xl:px-14")}>
        {error ? <p role="alert" className="text-sm text-destructive">{error.message}</p> : null}
        {!heading && !error ? <BoardLoading>Loading specs and tickets…</BoardLoading> : null}
        {heading ? (
          <header className="flex items-start gap-4">
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <span className="font-mono text-[11px] text-muted-foreground">
                {"tickets" in heading
                  ? `${heading.label} · ${heading.tickets.length} tickets`
                  : `${heading.total} tickets`}
                {heading.state === "closed" && " · closed"}
              </span>
              <h1 title={heading.title} className="line-clamp-2 text-[22px] leading-7 font-semibold tracking-[-0.01em] text-balance">
                {heading.title}
              </h1>
            </div>
            {data ? (
              <div className="flex shrink-0 items-center gap-2">
                {data.specThreadId ? (
                  <Button variant="secondary" onClick={() => navigate.toThread(data.specThreadId!)}>
                    Open spec thread
                  </Button>
                ) : null}
                {tab !== "spec" && (
                  <Button variant="secondary" onClick={() => setTab("spec")}>
                    Read spec
                  </Button>
                )}
                {data.location.kind === "github" && remaining.length > 0 ? (
                  <Button variant="primary" onClick={() => runIt(remaining)} disabled={implement.isPending}>
                    {actions.queue ? "Queue" : "Implement"} remaining {remaining.length}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </header>
        ) : null}
        {heading && !data && !error ? <ReadStatus>Loading tickets…</ReadStatus> : null}
        {data ? (
          <>
            {implement.error ? (
              <p role="alert" className="text-xs text-destructive">
                {implement.error.message}
              </p>
            ) : null}
            <div className="flex items-center gap-3 border-b border-border">
              <Tabs
                label="Spec views"
                value={tab}
                onChange={setTab}
                className="flex-1 gap-4.5 border-b-0"
                tabs={[
                  ["tickets", `Tickets ${data.tickets.length}`],
                  ["spec", "Spec"],
                  // Drafts publish GitHub specs only, so markdown trackers have no grilling log.
                  ...(list?.kind === "github" ? ([["grilling", "Grilling log"]] as const) : []),
                ]}
              />
              {isFetching ? <ReadStatus>{data.location.kind === "github" ? "Refreshing from GitHub" : "Refreshing…"}</ReadStatus> : null}
            </div>

            {tab === "tickets" && <Tickets tickets={tickets} doneWord={doneWord} selected={route.ticket} onOpen={open} actions={actions} slots={slots ?? null} />}
            {tab === "spec" && <SpecTab spec={data} source={list?.source ?? null} input={{ project: route.project, spec: route.spec }} onOpenTicket={(id) => open(id, "details")} />}
            {tab === "grilling" && <GrillingLogTab input={{ project: route.project, spec: route.spec }} />}
          </>
        ) : null}
      </div>
      {panel}
    </div>
  );
}

/** A progress segment with its legend. */
type Legend = Segment & { label: string; text: string };

/** What the rows need to show and start Ting runs. */
type RowActions = { queue: boolean; runs: Map<string, Run>; onImplement?: (id: string) => void };

/** Ting's run slots in use, of its limit; null until loaded. */
type Slots = { used: number; max: number } | null;

function Tickets({
  tickets,
  doneWord,
  selected,
  onOpen,
  actions,
  slots,
}: {
  tickets: Ticket[];
  doneWord: string;
  selected: string | null;
  onOpen: (id: string, as: PanelTab) => void;
  actions: RowActions;
  slots: Slots;
}) {
  if (tickets.length === 0) return <p className="text-sm text-muted-foreground">No tickets yet.</p>;
  const n = (...s: Status[]) => tickets.filter((t) => s.includes(t.status)).length;
  const slotText = slots ? `${slots.used} / ${slots.max} global slots` : null;
  const segments: Legend[] = [
    { key: "done", n: n("merged", "done"), label: doneWord, className: "bg-success", text: "text-success" },
    { key: "closed", n: n("closed"), label: "closed", className: "bg-muted-foreground/45", text: "text-muted-foreground" },
    { key: "needs-you", n: n("review", "failed", "triage"), label: "need you", className: "bg-warning", text: "text-warning" },
    { key: "running", n: n("running"), label: "running", className: "bg-[var(--ting-accent,var(--muted-foreground))]", text: accentText },
    { key: "ready", n: n("ready"), label: "ready", className: "bg-muted-foreground/45", text: "text-muted-foreground" },
    { key: "human", n: n("human"), label: "for a human", className: "bg-muted-foreground/45", text: "text-muted-foreground" },
    { key: "waiting", n: n("waiting", "todo"), label: "waiting", className: "bg-muted", text: "text-subtle-foreground" },
  ].filter((s) => s.n > 0);

  return (
    <div className="flex flex-col gap-4.5">
      <div className="flex flex-col gap-3">
        <ProgressBar segments={segments} total={tickets.length} />
        <p className="flex flex-wrap gap-x-5.5 text-xs leading-4">
          {segments.map((s) => (
            <span key={s.key} className={s.text}>
              {s.n} {s.label}
            </span>
          ))}
          {!n("running") && slotText ? <span className="text-muted-foreground">{slotText}</span> : null}
        </p>
      </div>
      <div className="flex flex-col gap-4">
        {groupTickets(tickets).map((g) =>
          g.id === "done" ? (
            <DoneGroup key={g.id} group={g} doneWord={doneWord} selected={selected} onOpen={onOpen} actions={actions} />
          ) : (
            <Card key={g.id} label={g.title} tone={g.id === "running" ? "accent" : "default"}>
              <CardHeader tone={g.id === "needs-you" ? "text-warning" : g.id === "running" ? accentText : "text-muted-foreground"}>
                {g.title}
                {g.id === "next" ? "" : g.id === "running" && slotText ? ` · ${slotText}` : ` · ${g.tickets.length}`}
              </CardHeader>
              <TicketRows group={g} selected={selected} onOpen={onOpen} actions={actions} />
            </Card>
          ),
        )}
      </div>
    </div>
  );
}

/** Done tickets fold into one line, as in the design; it opens on click. */
function DoneGroup({
  group,
  doneWord,
  selected,
  onOpen,
  actions,
}: {
  group: Group;
  doneWord: string;
  selected: string | null;
  onOpen: (id: string, as: PanelTab) => void;
  actions: RowActions;
}) {
  const [open, setOpen] = useState(false);
  const last = group.tickets.map((t) => t.closedAt).filter((c): c is string => c !== null).sort().pop();
  // Issues closed without a merged PR sit here too; then "merged" would be wrong.
  const word = group.tickets.some((t) => t.status === "closed") ? "done" : doneWord;
  return (
    <Card label={word}>
      <button aria-expanded={open} onClick={() => setOpen(!open)} className="flex h-12 items-center gap-3 px-4 text-left">
        <StatusIcon status={word === "done" ? "done" : "merged"} />
        <span className="shrink-0 text-[13px] leading-4 font-medium text-foreground/90 capitalize">{word}</span>
        <span className="shrink-0 rounded-full bg-muted px-1.75 py-px text-[11px] leading-4 font-medium text-muted-foreground">{group.tickets.length}</span>
        <span className="flex-1" />
        {last ? <span className="shrink-0 text-xs text-muted-foreground">Last {word} {ago(last)}</span> : null}
        <span className="flex shrink-0 items-center gap-1 pl-2.5 text-xs font-medium text-foreground/75">
          {open ? "Hide" : "Show all"} <Chevron open={open} />
        </span>
      </button>
      {open ? <TicketRows group={group} selected={selected} onOpen={onOpen} actions={actions} /> : null}
    </Card>
  );
}

function TicketRows({
  group,
  selected,
  onOpen,
  actions,
}: {
  group: Group;
  selected: string | null;
  onOpen: (id: string, as: PanelTab) => void;
  actions: RowActions;
}) {
  const tone = group.id === "running" ? "accent" : "default";
  return (
    <ul>
      {group.tickets.map((t) => {
        const run = actions.runs.get(t.id);
        const note = run ? runNote(run) : null;
        // Opening a running ticket shows its run; a failed one, its review (designs B6, B5).
        const approved = t.status === "triage" && t.note === "Approved";
        const findings = t.status === "failed" && requestedChanges(run?.outcome ?? null);
        const view: PanelTab = t.status === "failed" || (t.status === "triage" && !!run) ? "review" : t.status === "running" || isActive(run) ? "run" : "details";
        const size = changeNote(t, run);
        // Actions sit in one fixed-width lane, so the notes before them line up down the card.
        const action =
          t.status === "review" && t.pr ? (
            <Button variant="primary" size="sm" onClick={() => onOpen(t.id, "code")}>
              Review PR #{t.pr.number}
            </Button>
          ) : t.status === "ready" && actions.onImplement && !isActive(run) ? (
            <Button variant="secondary" size="sm" onClick={() => actions.onImplement?.(t.id)} className="pr-2.75 pl-2.25">
              <PlayGlyph />
              {actions.queue ? "Queue" : "Implement"}
            </Button>
          ) : t.status === "failed" || t.status === "triage" ? (
            <Button variant="secondary" size="sm" onClick={() => onOpen(t.id, view)}>
              Open
            </Button>
          ) : null;
        return (
          <li key={t.id}>
            <Row
              tone={tone}
              icon={<StatusIcon status={approved ? "done" : findings ? "triage" : t.status} />}
              number={t.label}
              title={t.title}
              quiet={isQuiet(t.status)}
              current={selected === t.id}
              onOpen={() => onOpen(t.id, view)}
              trailing={
                <>
                  <span className="min-w-0 shrink truncate text-right text-[11px] leading-3.5">
                    {size && (size.tooBig || t.status === "review") ? (
                      <Size size={size} />
                    ) : (
                      <span className={note ? "text-muted-foreground" : approved ? "text-success" : statusTone[findings ? "triage" : t.status]}>{note ?? (findings ? "Changes requested" : statusText(t))}</span>
                    )}
                  </span>
                  <span className="flex w-31 shrink-0 justify-end">{action}</span>
                </>
              }
            />
          </li>
        );
      })}
    </ul>
  );
}

/** "9 files +142 −18", or "106 files · too big, split?" (design B1). */
function Size({ size }: { size: NonNullable<ReturnType<typeof changeNote>> }) {
  const files = `${size.files} ${size.files === 1 ? "file" : "files"}`;
  if (size.tooBig) return <span className="text-warning">{files} · too big, split?</span>;
  return (
    <span className="font-mono whitespace-pre text-muted-foreground">
      {files}
      {size.additions !== null && <span className="text-success"> +{size.additions}</span>}
      {size.deletions !== null && <span className="text-destructive"> −{size.deletions}</span>}
    </span>
  );
}

function PlayGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className={cn("shrink-0", accentText)}>
      <path d="M3.5 2.4v7.2a.6.6 0 0 0 .9.5l5.6-3.6a.6.6 0 0 0 0-1L4.4 1.9a.6.6 0 0 0-.9.5z" fill="currentColor" />
    </svg>
  );
}
