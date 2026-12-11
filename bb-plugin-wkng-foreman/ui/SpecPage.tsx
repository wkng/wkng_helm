import { Markdown, experimental_useRpcMutation, experimental_useRpcQuery, useBbNavigate, type PluginNavPanelProps, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { rpcContract } from "../rpc";
import { PANEL_PATH, parseRoute, routePath, type Route } from "./route";
import { ago, changeNote, groupTickets, implementable, isQuiet, statusText, statusTone, type Group, type Status, type Ticket } from "./status";
import { LocationButton, TicketPanel, type PanelTab } from "./TicketPanel";
import { TrackerForm } from "./TrackerForm";
import { isActive, runNote, type Run } from "./run";
import { Button, Card, CardHeader, Chevron, ForemanRoot, ProgressBar, Row, SectionLabel, StatusIcon, Tabs, accentText, type Segment } from "./ui";

// Layout and type follow the Paper designs "B1 · Spec tickets" and "B2 · Spec details" (Buildable).

type SpecData = PluginRpcResult<(typeof rpcContract)["spec"]>;

export function SpecPage({ subPath }: PluginNavPanelProps) {
  const route = parseRoute(subPath);
  return (
    <ForemanRoot className="h-full bg-background text-foreground">
      {route.project === null ? <Empty>Pick a project on the left.</Empty> : <ProjectPage key={route.project} route={{ ...route, project: route.project }} />}
    </ForemanRoot>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">{children}</div>;
}

function ProjectPage({ route }: { route: Route & { project: string } }) {
  const [editing, setEditing] = useState(false);
  const { data: projects, error } = experimental_useRpcQuery({ contract: rpcContract, method: "projects", input: null });
  if (error) return <Empty>{error.message}</Empty>;
  if (!projects) return <Empty>Loading…</Empty>;
  const project = projects.find((p) => p.id === route.project);
  if (!project) return <Empty>That project no longer exists.</Empty>;

  if (!project.tracker || editing) {
    return (
      <div className="mx-auto w-full max-w-xl p-6">
        <TrackerForm project={project} onDone={project.tracker ? () => setEditing(false) : undefined} />
      </div>
    );
  }
  if (route.spec === null) {
    const t = project.tracker;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-sm text-muted-foreground">
        <p>Pick a spec on the left.</p>
        <p>
          Tickets come from{" "}
          <span className="font-mono text-foreground">{t.kind === "github" ? `${t.repository} (as ${t.githubUser})` : t.directory}</span>
          {t.kind === "github" && t.nightly && ", run nightly at 02:00"}.{" "}
          <button onClick={() => setEditing(true)} className="text-foreground underline underline-offset-2">
            Change
          </button>
        </p>
      </div>
    );
  }
  return <Spec key={route.spec} route={{ ...route, spec: route.spec }} />;
}

function Spec({ route }: { route: Route & { project: string; spec: string } }) {
  const navigate = useBbNavigate();
  const [tab, setTab] = useState<"tickets" | "spec" | "grilling">("tickets");
  // Kept here so moving between tickets stays on the same panel tab.
  const [panelTab, setPanelTab] = useState<PanelTab>("details");
  const { data, error, isLoading } = experimental_useRpcQuery({ contract: rpcContract, method: "spec", input: { project: route.project, spec: route.spec } });
  const { data: list } = experimental_useRpcQuery({ contract: rpcContract, method: "specs", input: { project: route.project } });
  const go = (r: Route) => navigate.toPluginPanel(PANEL_PATH, { subPath: routePath(r) });
  const open = (ticket: string, as: PanelTab) => {
    setPanelTab(as);
    go({ ...route, ticket });
  };
  const doneWord = list?.kind === "local" ? "resolved" : "merged";
  // The foreman runs GitHub issues only; markdown tickets get no run actions.
  const canRun = list?.kind === "github";
  const { data: runList } = experimental_useRpcQuery({ contract: rpcContract, method: "runs", input: { project: route.project }, enabled: canRun });
  const runs = new Map((runList ?? []).map((r) => [String(r.issue), r]));
  const implement = experimental_useRpcMutation({ contract: rpcContract, method: "implement" });
  const runIt = (tickets: string[]) => implement.mutate({ project: route.project, spec: route.spec, tickets }).catch(() => undefined);
  const remaining = canRun ? implementable(data?.tickets ?? [], runs) : [];
  // Slots are the foreman's, shared by every project; markdown trackers have no runs to slot.
  const { data: slots } = experimental_useRpcQuery({ contract: rpcContract, method: "slots", input: null, enabled: canRun });
  const actions: RowActions = { runs, canRun, onImplement: (id) => runIt([id]) };

  const panel =
    route.ticket === null ? null : (
      <TicketPanel
        key={route.ticket}
        input={{ project: route.project, spec: route.spec, ticket: route.ticket }}
        specLabel={data?.label ?? route.spec}
        tab={panelTab}
        onTab={setPanelTab}
        onOpen={(ref) => go({ ...route, spec: ref.spec ?? route.spec, ticket: ref.id })}
        onClose={() => go({ ...route, ticket: null })}
      />
    );
  // Reviewing code takes the whole page (design B4); details sit beside the spec (design B3).
  if (panel && panelTab === "code") return <div className="flex h-full min-h-0">{panel}</div>;

  return (
    <div className="flex h-full min-h-0">
      <div className={cn("flex min-w-0 flex-1 flex-col gap-4.5 overflow-y-auto py-7", panel ? "px-8" : "px-8 xl:px-14")}>
        {isLoading && <p className="text-sm text-muted-foreground">Loading {route.spec}…</p>}
        {error && <p className="text-sm text-destructive">{error.message}</p>}
        {data && (
          <>
            <header className="flex items-start gap-4">
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <span className="font-mono text-[11px] text-muted-foreground">
                  {data.label} · {data.tickets.length} tickets{data.state === "closed" ? " · closed" : ""}
                </span>
                <h1 title={data.title} className="line-clamp-2 text-[22px] leading-7 font-semibold tracking-[-0.01em] text-balance">
                  {data.title}
                </h1>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {tab !== "spec" && (
                  <Button variant="secondary" onClick={() => setTab("spec")}>
                    Read spec
                  </Button>
                )}
                {remaining.length > 0 && (
                  <Button variant="primary" onClick={() => runIt(remaining)} disabled={implement.isPending}>
                    Implement remaining {remaining.length}
                  </Button>
                )}
              </div>
            </header>

            {implement.error && (
              <p role="alert" className="text-xs text-destructive">
                {implement.error.message}
              </p>
            )}
            <Tabs
              label="Spec views"
              value={tab}
              onChange={setTab}
              className="gap-4.5"
              tabs={[
                ["tickets", `Tickets ${data.tickets.length}`],
                ["spec", "Spec"],
                // Drafts publish GitHub specs only, so markdown trackers have no grilling log.
                ...(canRun ? ([["grilling", "Grilling log"]] as const) : []),
              ]}
            />

            {tab === "tickets" && <Tickets tickets={data.tickets} doneWord={doneWord} selected={route.ticket} onOpen={open} actions={actions} slots={slots ?? null} />}
            {tab === "spec" && <SpecText spec={data} source={list?.source ?? null} />}
            {tab === "grilling" && <GrillingLog project={route.project} spec={route.spec} />}
          </>
        )}
      </div>
      {panel}
    </div>
  );
}

/** Spec text with the source beside it (design B2). */
function SpecText({ spec, source }: { spec: SpecData; source: string | null }) {
  return (
    <div className="flex gap-10">
      <div className="flex max-w-170 min-w-0 flex-1 flex-col">
        {spec.body.trim() ? (
          <Markdown
            content={spec.body}
            className="text-sm leading-5.5 text-foreground/80 [&_h1]:text-[15px] [&_h1]:font-semibold [&_h1]:text-foreground [&_h2]:text-[15px] [&_h2]:font-semibold [&_h2]:text-foreground [&_h3]:text-sm [&_h3]:font-semibold [&_h3]:text-foreground"
          />
        ) : (
          <p className="text-sm text-muted-foreground">This spec has no description.</p>
        )}
      </div>
      <aside className="flex w-55 shrink-0 flex-col gap-3.5">
        <div className="flex flex-col gap-1">
          <SectionLabel>Source</SectionLabel>
          <span className="font-mono text-xs break-all text-foreground/80">
            {spec.location.kind === "github" ? `${spec.label.replace(/^spec /, "issue ")}${source ? ` · ${source}` : ""}` : spec.location.path}
          </span>
        </div>
        <LocationButton location={spec.location} className="justify-center" />
      </aside>
    </div>
  );
}

/** Where the spec's idea was grilled: the New idea thread that published it. */
function GrillingLog({ project, spec }: { project: string; spec: string }) {
  const navigate = useBbNavigate();
  const { data: d, error, isLoading } = experimental_useRpcQuery({ contract: rpcContract, method: "specDraft", input: { project, spec } });
  if (error) return <p className="text-sm text-destructive">{error.message}</p>;
  if (isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (!d) return <p className="text-sm text-muted-foreground">This spec wasn't grilled from New idea in Foreman, so there is no grilling log.</p>;
  return (
    <div className="flex max-w-170 flex-col gap-3.5">
      <div className="flex flex-col gap-1">
        <SectionLabel>Idea · {ago(d.createdAt)}</SectionLabel>
        <p className="text-sm leading-5.5 whitespace-pre-wrap text-foreground/80">{d.idea}</p>
      </div>
      <div>
        <Button variant="secondary" onClick={() => navigate.toThread(d.threadId)}>
          Open grilling thread
        </Button>
      </div>
    </div>
  );
}

/** A progress segment with its legend. */
type Legend = Segment & { label: string; text: string };

/** What the rows need to show and start foreman runs. */
type RowActions = { runs: Map<string, Run>; canRun: boolean; onImplement: (id: string) => void };

/** The foreman's run slots in use, of its limit; null for markdown trackers. */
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
  const slotText = slots ? `${slots.used} / ${slots.max} slots` : null;
  const segments: Legend[] = [
    { key: "done", n: n("merged", "done"), label: doneWord, className: "bg-success", text: "text-success" },
    { key: "closed", n: n("closed"), label: "closed", className: "bg-muted-foreground/45", text: "text-muted-foreground" },
    { key: "needs-you", n: n("review", "failed", "triage"), label: "need you", className: "bg-warning", text: "text-warning" },
    { key: "running", n: n("running"), label: slotText ? `running (${slotText})` : "running", className: "bg-[var(--foreman-accent,var(--muted-foreground))]", text: accentText },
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
        {last && <span className="shrink-0 text-xs text-muted-foreground">Last {word} {ago(last)}</span>}
        <span className="flex shrink-0 items-center gap-1 pl-2.5 text-xs font-medium text-foreground/75">
          {open ? "Hide" : "Show all"} <Chevron open={open} />
        </span>
      </button>
      {open && <TicketRows group={group} selected={selected} onOpen={onOpen} actions={actions} />}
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
        const view: PanelTab = t.status === "failed" ? "review" : t.status === "running" || isActive(run) ? "run" : "details";
        const size = changeNote(t, run);
        // Actions sit in one fixed-width lane, so the notes before them line up down the card.
        const action =
          t.status === "review" && t.pr ? (
            <Button variant="primary" size="sm" onClick={() => onOpen(t.id, "code")}>
              Review PR #{t.pr.number}
            </Button>
          ) : actions.canRun && t.status === "ready" && !isActive(run) ? (
            <Button variant="secondary" size="sm" onClick={() => actions.onImplement(t.id)} className="pr-2.75 pl-2.25">
              <PlayGlyph />
              Implement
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
              icon={<StatusIcon status={t.status} />}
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
                      <span className={note ? "text-muted-foreground" : statusTone[t.status]}>{note ?? statusText(t)}</span>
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
