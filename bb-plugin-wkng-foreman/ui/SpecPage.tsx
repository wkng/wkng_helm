import { Markdown, experimental_useRpcMutation, experimental_useRpcQuery, useBbNavigate, type PluginNavPanelProps, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { rpcContract } from "../rpc";
import { PANEL_PATH, parseRoute, routePath, type Route } from "./route";
import { ago, groupTickets, isQuiet, statusDot, statusText, statusTone, type Group, type Status, type Ticket } from "./status";
import { LocationButton, TicketPanel, type PanelTab } from "./TicketPanel";
import { TrackerForm } from "./TrackerForm";
import { runNote, type Run } from "./run";
import { isActive } from "./RunTabs";
import { Chevron, SectionLabel, Tabs, outlineButton, primaryButton } from "./ui";

// Layout and type follow the Paper designs "B1 · Spec tickets" and "B2 · Spec details", in bb's own colours.

type SpecData = PluginRpcResult<(typeof rpcContract)["spec"]>;

export function SpecPage({ subPath }: PluginNavPanelProps) {
  const route = parseRoute(subPath);
  if (route.project === null) return <Empty>Pick a project on the left.</Empty>;
  return <ProjectPage key={route.project} route={{ ...route, project: route.project }} />;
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
  const [tab, setTab] = useState<"tickets" | "spec">("tickets");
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
  const remaining = canRun ? (data?.tickets ?? []).filter((t) => t.status === "ready" && !isActive(runs.get(t.id))).map((t) => t.id) : [];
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
              {tab === "tickets" &&
                (remaining.length > 0 ? (
                  <button onClick={() => runIt(remaining)} disabled={implement.isPending} className={cn(primaryButton, "shrink-0")}>
                    Implement remaining {remaining.length}
                  </button>
                ) : (
                  <button onClick={() => setTab("spec")} className={cn(outlineButton, "shrink-0")}>
                    Read spec
                  </button>
                ))}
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
              ]}
            />

            {tab === "tickets" ? (
              <Tickets tickets={data.tickets} doneWord={doneWord} selected={route.ticket} onOpen={open} actions={actions} />
            ) : (
              <SpecText spec={data} source={list?.source ?? null} />
            )}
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

type Segment = { n: number; label: string; bar: string; text: string };

/** What the rows need to show and start foreman runs. */
type RowActions = { runs: Map<string, Run>; canRun: boolean; onImplement: (id: string) => void };

function Tickets({
  tickets,
  doneWord,
  selected,
  onOpen,
  actions,
}: {
  tickets: Ticket[];
  doneWord: string;
  selected: string | null;
  onOpen: (id: string, as: PanelTab) => void;
  actions: RowActions;
}) {
  if (tickets.length === 0) return <p className="text-sm text-muted-foreground">No tickets yet.</p>;
  const n = (...s: Status[]) => tickets.filter((t) => s.includes(t.status)).length;
  const segments: Segment[] = [
    { n: n("merged", "done"), label: doneWord, bar: "bg-success", text: "text-success" },
    { n: n("closed"), label: "closed", bar: "bg-muted-foreground/45", text: "text-muted-foreground" },
    { n: n("review", "triage"), label: "need you", bar: "bg-warning", text: "text-warning" },
    { n: n("failed"), label: "failed", bar: "bg-destructive", text: "text-destructive" },
    { n: n("running"), label: "running", bar: "bg-muted-foreground", text: "text-muted-foreground" },
    { n: n("ready"), label: "ready", bar: "bg-muted-foreground/45", text: "text-muted-foreground" },
    { n: n("human"), label: "for a human", bar: "bg-muted-foreground/45", text: "text-muted-foreground" },
    { n: n("waiting", "todo"), label: "waiting", bar: "bg-muted", text: "text-muted-foreground/70" },
  ].filter((s) => s.n > 0);

  return (
    <div className="flex flex-col gap-4.5">
      <div className="flex flex-col gap-2">
        <div className="flex h-1.5 shrink-0 gap-0.5" aria-hidden>
          {segments.map((s) => (
            <span key={s.label} className={cn("basis-0 rounded-[3px]", s.bar)} style={{ flexGrow: s.n }} />
          ))}
        </div>
        <p className="flex flex-wrap gap-x-4 text-xs">
          {segments.map((s) => (
            <span key={s.label} className={s.text}>
              {s.n} {s.label}
            </span>
          ))}
        </p>
      </div>
      <div className="flex flex-col gap-3.5">
        {groupTickets(tickets).map((g) =>
          g.id === "done" ? (
            <DoneGroup key={g.id} group={g} doneWord={doneWord} selected={selected} onOpen={onOpen} actions={actions} />
          ) : (
            <section key={g.id} aria-label={g.title} className="flex flex-col rounded-lg border border-border">
              <GroupHeader tone={g.id === "needs-you" ? "text-warning" : "text-muted-foreground"}>
                {g.title}
                {g.id === "next" ? "" : ` · ${g.tickets.length}`}
              </GroupHeader>
              <TicketRows group={g} selected={selected} onOpen={onOpen} actions={actions} />
            </section>
          ),
        )}
      </div>
    </div>
  );
}

function GroupHeader({ tone, children }: { tone: string; children: ReactNode }) {
  return (
    <h2 className={cn("border-b border-border px-3 py-2 text-[11px] leading-3.5 font-semibold tracking-[0.06em] uppercase", tone)}>{children}</h2>
  );
}

/** Done tickets fold into one line listing them, as in the design; it opens on click. */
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
    <section aria-label={word} className="flex flex-col rounded-lg border border-border">
      <button aria-expanded={open} onClick={() => setOpen(!open)} className={cn("flex items-center gap-2.5 px-3 py-2.25 text-left", open && "border-b border-border")}>
        <Chevron open={open} />
        <span className="shrink-0 text-[11px] leading-3.5 font-semibold tracking-[0.06em] text-success uppercase">
          {word} · {group.tickets.length}
        </span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{group.tickets.map((t) => t.label).join(" ")}</span>
        {last && <span className="shrink-0 text-[11px] text-muted-foreground">last {ago(last)}</span>}
      </button>
      {open && <TicketRows group={group} selected={selected} onOpen={onOpen} actions={actions} />}
    </section>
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
  return (
    <ul>
      {group.tickets.map((t) => {
        const current = selected === t.id;
        const run = actions.runs.get(t.id);
        const note = run ? runNote(run) : null;
        // Opening a running ticket shows its run; a failed one, its review (designs B6, B5).
        const view: PanelTab = t.status === "failed" ? "review" : t.status === "running" || isActive(run) ? "run" : "details";
        return (
          <li
            key={t.id}
            className={cn(
              "flex items-center gap-2.5 border-b border-border/60 pr-3 last:border-b-0",
              current ? "bg-accent shadow-[inset_2px_0_0_var(--color-foreground)]" : "hover:bg-accent/50",
            )}
          >
            <button
              aria-current={current ? "true" : undefined}
              onClick={() => onOpen(t.id, view)}
              className={cn("flex min-w-0 flex-1 items-center gap-2.5 py-1.75 pl-3 text-left", group.id === "needs-you" && "py-2")}
            >
              <span className={cn("size-1.75 shrink-0 rounded-sm", statusDot[t.status])} aria-hidden />
              <span className={cn("min-w-8 shrink-0 font-mono text-xs text-muted-foreground", isQuiet(t.status) && "opacity-70")}>{t.label}</span>
              <span className={cn("min-w-0 flex-1 truncate text-[13px]", isQuiet(t.status) ? "text-muted-foreground" : "text-foreground/90")}>{t.title}</span>
              <span className={cn("shrink-0 text-[11px]", note ? "text-muted-foreground" : statusTone[t.status])}>{note ?? statusText(t)}</span>
            </button>
            {t.status === "review" && t.pr && (
              <button
                onClick={() => onOpen(t.id, "code")}
                className="shrink-0 rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground hover:bg-primary/90"
              >
                Review PR #{t.pr.number}
              </button>
            )}
            {actions.canRun && t.status === "ready" && !isActive(run) && (
              <button onClick={() => actions.onImplement(t.id)} className="shrink-0 rounded-md px-1.5 py-0.5 text-xs font-medium text-foreground hover:bg-accent">
                Implement
              </button>
            )}
            {(t.status === "failed" || t.status === "triage") && (
              <button onClick={() => onOpen(t.id, view)} className="shrink-0 rounded-md border border-border px-2.5 py-1 text-xs hover:bg-accent">
                Open
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
