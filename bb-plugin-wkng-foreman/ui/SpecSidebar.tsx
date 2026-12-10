import { experimental_useRpcQuery, useBbNavigate, type PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { useId, useState } from "react";
import { cn } from "@/lib/utils";
import { rpcContract } from "../rpc";
import { PANEL_PATH, parseRoute, routePath } from "./route";

type Tab = "open" | "closed";

export function SpecSidebar({ subPath }: PluginNavPanelProps) {
  const navigate = useBbNavigate();
  const route = parseRoute(subPath);
  const selectId = useId();
  const { data: projects, error } = experimental_useRpcQuery({ contract: rpcContract, method: "projects", input: null });
  const project = projects?.find((p) => p.id === route.project);

  return (
    <div className="flex h-full flex-col gap-2 p-2">
      <label htmlFor={selectId} className="sr-only">
        Project
      </label>
      <select
        id={selectId}
        value={route.project ?? ""}
        onChange={(e) =>
          navigate.toPluginPanel(PANEL_PATH, { subPath: routePath({ project: e.target.value || null, spec: null, ticket: null }) })
        }
        className="h-8 rounded-lg border border-border bg-background px-2 text-sm"
      >
        <option value="" disabled>
          {projects ? "Pick a project" : "Loading projects…"}
        </option>
        {projects?.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      {error && <p className="px-2 py-1 text-xs text-destructive">{error.message}</p>}
      {project?.tracker && <SpecList key={project.id} project={project.id} selected={route.spec} />}
    </div>
  );
}

function SpecList({ project, selected }: { project: string; selected: string | null }) {
  const navigate = useBbNavigate();
  const [tab, setTab] = useState<Tab>("open");
  const { data, error, isLoading } = experimental_useRpcQuery({ contract: rpcContract, method: "specs", input: { project } });
  const specs = data?.specs ?? [];
  const shown = specs.filter((s) => s.state === tab);
  const count = (state: Tab) => specs.filter((s) => s.state === state).length;

  return (
    <>
      <div role="tablist" aria-label="Specs" className="flex gap-0.5 rounded-lg bg-muted p-0.5">
        {(["open", "closed"] as const).map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={cn(
              "flex-1 rounded-md py-1 text-xs text-muted-foreground",
              tab === t && "bg-background font-medium text-foreground shadow-xs",
            )}
          >
            {t === "open" ? "Active" : "Done"} {data ? count(t) : ""}
          </button>
        ))}
      </div>

      {isLoading && <p className="px-2 py-1 text-xs text-muted-foreground">Loading specs…</p>}
      {error && <p className="px-2 py-1 text-xs text-destructive">{error.message}</p>}
      {data && shown.length === 0 && (
        <p className="px-2 py-1 text-xs text-muted-foreground">
          {tab === "open" ? `No open specs in ${data.source}.` : "No finished specs."}
        </p>
      )}

      <nav aria-label="Specs" className="flex min-h-0 flex-col gap-0.5 overflow-y-auto">
        {shown.map((s) => {
          const pct = s.total ? (s.completed / s.total) * 100 : 0;
          const current = selected === s.id;
          return (
            <button
              key={s.id}
              aria-current={current ? "page" : undefined}
              onClick={() => navigate.toPluginPanel(PANEL_PATH, { subPath: routePath({ project, spec: s.id, ticket: null }) })}
              className={cn("flex flex-col gap-1.5 rounded-lg px-2.5 py-2 text-left hover:bg-accent", current && "bg-accent")}
            >
              <span className="flex items-baseline justify-between gap-2">
                <span className={cn("truncate text-sm", current ? "font-semibold" : "font-medium")}>{s.title}</span>
                {s.needsYou > 0 && <span className="shrink-0 text-xs text-warning">{s.needsYou} need you</span>}
              </span>
              <span className="h-1 overflow-hidden rounded-full bg-muted" aria-hidden>
                <span className="block h-full bg-success" style={{ width: `${pct}%` }} />
              </span>
              <span className="text-xs text-muted-foreground">
                {s.completed} / {s.total} done{s.running ? ` · ${s.running} running` : ""}
              </span>
            </button>
          );
        })}
      </nav>
    </>
  );
}
