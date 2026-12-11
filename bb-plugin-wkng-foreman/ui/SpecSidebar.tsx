import { experimental_useRpcMutation, experimental_useRpcQuery, useBbNavigate, type PluginNavPanelProps, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useState } from "react";
import { cn } from "@/lib/utils";
import { rpcContract } from "../rpc";
import { lastProject } from "./last-project";
import { PANEL_PATH, parseRoute, routePath } from "./route";
import { ForemanRoot, ProgressBar, SearchGlyph, accentText } from "./ui";

type Tab = "open" | "closed";
type Spec = PluginRpcResult<(typeof rpcContract)["specs"]>["specs"][number];

// Layout and type follow the Paper design "B1 · Spec tickets · Buildable".
export function SpecSidebar({ subPath }: PluginNavPanelProps) {
  const navigate = useBbNavigate();
  const route = parseRoute(subPath);
  const selectId = useId();
  const { data: projects, error } = experimental_useRpcQuery({ contract: rpcContract, method: "projects", input: null });
  const project = projects?.find((p) => p.id === route.project);

  // Opened with no project picked: start in the project the user was just working in.
  useEffect(() => {
    if (route.project || !projects) return;
    const last = lastProject();
    if (last && projects.some((p) => p.id === last)) {
      navigate.toPluginPanel(PANEL_PATH, { subPath: routePath({ project: last, spec: null, ticket: null }), replace: true });
    }
  }, [route.project, projects, navigate]);

  return (
    <ForemanRoot className="flex h-full flex-col gap-2.5 bg-sidebar px-2.5 py-3 text-sidebar-foreground">
      <label htmlFor={selectId} className="sr-only">
        Project
      </label>
      <select
        id={selectId}
        value={route.project ?? ""}
        onChange={(e) =>
          navigate.toPluginPanel(PANEL_PATH, { subPath: routePath({ project: e.target.value || null, spec: null, ticket: null }) })
        }
        className="h-8 rounded-lg border border-border bg-transparent px-2 text-[13px]"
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
      {error && <p className="px-2 text-xs text-destructive">{error.message}</p>}
      {project?.tracker && <NewIdea key={`idea-${project.id}`} project={project.id} />}
      {project?.tracker && <SpecList key={project.id} project={project.id} selected={route.spec} />}
    </ForemanRoot>
  );
}

/** Start a thread that grills an idea; its header row then turns it into a spec and tickets. */
function NewIdea({ project }: { project: string }) {
  const navigate = useBbNavigate();
  const [idea, setIdea] = useState("");
  const [withDocs, setWithDocs] = useState(false);
  const start = experimental_useRpcMutation({ contract: rpcContract, method: "newIdea" });
  const submit = async () => {
    const { threadId } = await start.mutate({ project, idea: idea.trim(), skill: withDocs ? "grill-with-docs" : "grill-me" });
    setIdea("");
    navigate.toThread(threadId);
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (idea.trim()) submit().catch(() => undefined);
      }}
      className="flex flex-col gap-1"
    >
      <label className="flex items-center gap-2 rounded-lg border border-border px-2.5 py-1.5 focus-within:border-ring">
        <span className="sr-only">New idea</span>
        <input
          value={idea}
          onChange={(e) => setIdea(e.target.value)}
          placeholder="New idea… (Enter to grill it)"
          disabled={start.isPending}
          maxLength={4000}
          className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
        />
      </label>
      <label className="flex items-center gap-1.5 px-1 text-[11px] text-muted-foreground">
        <input type="checkbox" checked={withDocs} onChange={(e) => setWithDocs(e.target.checked)} />
        with docs (glossary, ADRs)
      </label>
      {start.error && <p className="px-2 text-xs text-destructive">{start.error.message}</p>}
    </form>
  );
}

function SpecList({ project, selected }: { project: string; selected: string | null }) {
  const navigate = useBbNavigate();
  const [tab, setTab] = useState<Tab>("open");
  const [query, setQuery] = useState("");
  const { data, error, isLoading } = experimental_useRpcQuery({ contract: rpcContract, method: "specs", input: { project } });
  const specs = data?.specs ?? [];
  const q = query.trim().toLowerCase();
  const shown = specs.filter((s) => s.state === tab && (!q || s.title.toLowerCase().includes(q) || s.id.toLowerCase().includes(q)));
  const count = (state: Tab) => specs.filter((s) => s.state === state).length;
  // GitHub counts every closed sub-issue as completed, merged or not.
  const doneWord = data?.kind === "local" ? "resolved" : "done";

  return (
    <>
      <label className="flex items-center gap-2 rounded-lg border border-border px-2.5 py-1.5 focus-within:border-ring">
        <SearchGlyph />
        <span className="sr-only">Search specs</span>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search specs"
          className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
        />
      </label>

      <div role="tablist" aria-label="Specs" className="flex gap-0.5 rounded-lg bg-muted p-0.5">
        {(["open", "closed"] as const).map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={cn("flex-1 rounded-md py-1 text-xs text-muted-foreground", tab === t && "bg-accent font-medium text-foreground")}
          >
            {t === "open" ? "Active" : "Done"} {data ? count(t) : ""}
          </button>
        ))}
      </div>

      {isLoading && <p className="px-2.5 text-xs text-muted-foreground">Loading specs…</p>}
      {error && <p className="px-2.5 text-xs text-destructive">{error.message}</p>}
      {data && shown.length === 0 && (
        <p className="px-2.5 text-xs text-muted-foreground">
          {q ? "No spec matches." : tab === "open" ? `No open specs in ${data.source}.` : "No finished specs."}
        </p>
      )}

      <nav aria-label="Specs" className="-mx-0.5 flex min-h-0 flex-col gap-0.5 overflow-y-auto px-0.5">
        {shown.map((s) => (
          <SpecRow
            key={s.id}
            spec={s}
            doneWord={doneWord}
            current={selected === s.id}
            onOpen={() => navigate.toPluginPanel(PANEL_PATH, { subPath: routePath({ project, spec: s.id, ticket: null }) })}
          />
        ))}
      </nav>
    </>
  );
}

function SpecRow({ spec: s, doneWord, current, onOpen }: { spec: Spec; doneWord: string; current: boolean; onOpen: () => void }) {
  const flag =
    s.needsYou > 0
      ? { text: `${s.needsYou} need you`, tone: "text-warning" }
      : s.failed > 0
        ? { text: `${s.failed} failed`, tone: "text-destructive" }
        : s.total === 0
          ? { text: "no tickets", tone: "text-muted-foreground" }
          : s.running > 0
            ? { text: "running", tone: accentText }
            : s.ready > 0
              ? { text: "ready", tone: "text-muted-foreground" }
              : null;
  return (
    <button
      aria-current={current ? "page" : undefined}
      onClick={onOpen}
      className={cn("flex flex-col gap-1.5 rounded-lg px-2.5 py-2.25 text-left hover:bg-accent/60", current && "bg-accent")}
    >
      <span className="flex items-baseline justify-between gap-2">
        <span className={cn("truncate text-[13px]", current ? "font-semibold" : "font-medium")}>{s.title}</span>
        {flag && <span className={cn("shrink-0 text-[11px]", flag.tone)}>{flag.text}</span>}
      </span>
      <ProgressBar
        total={s.total}
        className="h-0.75 gap-0 overflow-hidden rounded-xs [&>span]:rounded-none"
        segments={[
          { key: "done", n: s.completed, className: "bg-success" },
          { key: "running", n: s.running, className: "bg-[var(--foreman-accent,var(--muted-foreground))]" },
          { key: "needs-you", n: s.needsYou, className: "bg-warning" },
          { key: "failed", n: s.failed, className: "bg-destructive" },
        ]}
      />
      <span className="text-[11px] text-muted-foreground">
        {s.total === 0
          ? "Spec written · make tickets"
          : `${s.completed} / ${s.total} ${doneWord}${s.running ? ` · ${s.running} running` : ""}`}
      </span>
    </button>
  );
}
