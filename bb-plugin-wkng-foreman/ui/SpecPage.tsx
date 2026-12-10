import { Markdown, experimental_useRpcQuery, useBbNavigate, type PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { rpcContract } from "../rpc";
import { PANEL_PATH, parseRoute, routePath, type Route } from "./route";
import { groupTickets, statusDot, statusText, statusTone, type Group, type Ticket } from "./status";
import { Location, TicketPanel, type PanelTab } from "./TicketPanel";
import { TrackerForm } from "./TrackerForm";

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
          Tickets come from <span className="font-mono text-foreground">{t.kind === "github" ? `${t.repository} (as ${t.githubUser})` : t.directory}</span>.{" "}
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
  const { data, error, isLoading } = experimental_useRpcQuery({
    contract: rpcContract,
    method: "spec",
    input: { project: route.project, spec: route.spec },
  });
  const go = (r: Route) => navigate.toPluginPanel(PANEL_PATH, { subPath: routePath(r) });

  return (
    <div className="flex h-full min-h-0">
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 p-4 md:p-6">
          {isLoading && <p className="text-sm text-muted-foreground">Loading {route.spec}…</p>}
          {error && <p className="text-sm text-destructive">{error.message}</p>}
          {data && (
            <>
              <header className="flex items-start gap-3">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="font-mono text-xs text-muted-foreground">
                    {data.label} · {data.tickets.length} tickets{data.state === "closed" ? " · closed" : ""}
                  </span>
                  <h1 title={data.title} className="line-clamp-2 text-xl font-semibold tracking-tight text-balance">
                    {data.title}
                  </h1>
                </div>
                {/* A local spec's folder is already in the label above. */}
                {data.location.kind === "github" && <Location location={data.location} />}
              </header>

              <div role="tablist" aria-label="Spec views" className="flex gap-4 border-b border-border">
                {(
                  [
                    ["tickets", `Tickets ${data.tickets.length}`],
                    ["spec", "Spec"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    role="tab"
                    aria-selected={tab === id}
                    onClick={() => setTab(id)}
                    className={cn(
                      "-mb-px border-b-2 border-transparent pb-2 text-sm text-muted-foreground",
                      tab === id && "border-foreground font-medium text-foreground",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {tab === "tickets" ? (
                <Tickets tickets={data.tickets} selected={route.ticket} onSelect={(t) => go({ ...route, ticket: t })} />
              ) : data.body.trim() ? (
                <Markdown content={data.body} className="text-sm" />
              ) : (
                <p className="text-sm text-muted-foreground">This spec has no description.</p>
              )}
            </>
          )}
        </div>
      </div>
      {route.ticket !== null && (
        <TicketPanel
          key={route.ticket}
          input={{ project: route.project, spec: route.spec, ticket: route.ticket }}
          tab={panelTab}
          onTab={setPanelTab}
          onOpen={(ref) => go({ ...route, spec: ref.spec ?? route.spec, ticket: ref.id })}
          onClose={() => go({ ...route, ticket: null })}
        />
      )}
    </div>
  );
}

function Tickets({ tickets, selected, onSelect }: { tickets: Ticket[]; selected: string | null; onSelect: (id: string) => void }) {
  if (tickets.length === 0) return <p className="text-sm text-muted-foreground">No tickets yet.</p>;
  const counts = (s: Ticket["status"][]) => tickets.filter((t) => s.includes(t.status)).length;
  const segments = [
    { n: counts(["merged", "done", "closed"]), className: "bg-success", label: "done" },
    { n: counts(["review", "failed", "triage"]), className: "bg-warning", label: "need you" },
    { n: counts(["running"]), className: "bg-muted-foreground", label: "running" },
    { n: counts(["ready", "waiting", "human", "todo"]), className: "bg-muted", label: "to do" },
  ].filter((s) => s.n > 0);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <div className="flex h-1.5 gap-0.5" aria-hidden>
          {segments.map((s) => (
            <span key={s.label} className={cn("rounded-full", s.className)} style={{ flexGrow: s.n }} />
          ))}
        </div>
        <p className="flex flex-wrap gap-x-4 text-xs text-muted-foreground">
          {segments.map((s) => (
            <span key={s.label}>
              {s.n} {s.label}
            </span>
          ))}
        </p>
      </div>
      {groupTickets(tickets).map((g) => (
        <TicketGroup key={g.id} group={g} selected={selected} onSelect={onSelect} />
      ))}
    </div>
  );
}

function TicketGroup({ group, selected, onSelect }: { group: Group; selected: string | null; onSelect: (id: string) => void }) {
  const [open, setOpen] = useState(group.id !== "done");
  const id = `group-${group.id}`;
  return (
    <section className="rounded-lg border border-border" aria-labelledby={id}>
      <h2 id={id}>
        <button
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={cn(
            "flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide",
            group.id === "needs-you" ? "text-warning" : group.id === "done" ? "text-success" : "text-muted-foreground",
            open && "border-b border-border",
          )}
        >
          {group.title} · {group.tickets.length}
        </button>
      </h2>
      {open && (
        <ul>
          {group.tickets.map((t) => (
            <li key={t.id} className="border-b border-border/60 last:border-b-0">
              <button
                aria-current={selected === t.id ? "true" : undefined}
                onClick={() => onSelect(t.id)}
                className={cn(
                  "flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-accent",
                  selected === t.id && "bg-accent shadow-[inset_2px_0_0_var(--color-foreground)]",
                )}
              >
                <span className={cn("size-2 shrink-0 rounded-full", statusDot[t.status])} aria-hidden />
                <span className="w-10 shrink-0 font-mono text-xs text-muted-foreground">{t.label}</span>
                <span className="min-w-0 flex-1 truncate text-sm">{t.title}</span>
                <span className={cn("shrink-0 text-xs", statusTone[t.status])}>{statusText(t)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
