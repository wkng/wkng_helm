import { experimental_useRpcMutation, experimental_useRpcQuery, useBbNavigate, type PluginNavPanelProps, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useState } from "react";
import { cn } from "@/lib/utils";
import { isDone } from "../board";
import { rpcContract } from "../rpc";
import { lastProject } from "./last-project";
import { PANEL_PATH, parseRoute, routePath } from "./route";
import { ForemanRoot, ProgressBar, SearchGlyph, accentText } from "./ui";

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
    <ForemanRoot className="flex h-full flex-col gap-3.5 bg-sidebar px-3 py-4 text-sidebar-foreground">
      <div className="relative flex items-center gap-2 rounded-md border border-border bg-popover py-2 pr-2.5 pl-3 focus-within:border-ring">
        <span aria-hidden className="flex size-4 shrink-0 items-center justify-center rounded-[4px] bg-[var(--foreman-accent-strong,var(--muted))]">
          <span className="size-1.5 rounded-xs bg-[var(--foreman-on-accent,var(--foreground))]" />
        </span>
        <label htmlFor={selectId} className="sr-only">
          Project
        </label>
        <select
          id={selectId}
          value={route.project ?? ""}
          onChange={(e) =>
            navigate.toPluginPanel(PANEL_PATH, { subPath: routePath({ project: e.target.value || null, spec: null, ticket: null }) })
          }
          className="min-w-0 flex-1 appearance-none bg-transparent pr-4 text-[13px] leading-4 font-medium outline-none"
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
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className="pointer-events-none absolute right-2.5 shrink-0 text-muted-foreground">
          <path d="M3.5 4.75L6 7.25l2.5-2.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
      {error && <p className="px-3 text-xs text-destructive">{error.message}</p>}
      {project?.tracker && <SpecList key={project.id} project={project.id} selected={route.spec} />}
      {project?.tracker && <NewIdea key={`idea-${project.id}`} project={project.id} />}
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
      className="mt-auto flex flex-col gap-1"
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

type Tab = "active" | "drafts" | "done";

function SpecList({ project, selected }: { project: string; selected: string | null }) {
  const navigate = useBbNavigate();
  const [tab, setTab] = useState<Tab>("active");
  const [query, setQuery] = useState("");
  const q = useDebounced(query.trim(), 250);
  const { data, error, isLoading } = experimental_useRpcQuery({ contract: rpcContract, method: "specs", input: { project } });
  const drafts = experimental_useRpcQuery({ contract: rpcContract, method: "drafts", input: { project } });
  const specs = data?.specs ?? [];
  const byTab = { active: specs.filter((s) => !isDone(s)), done: specs.filter(isDone) };
  const counts: Record<Tab, number | undefined> = {
    active: data && byTab.active.length,
    drafts: drafts.data?.length,
    done: data && byTab.done.length,
  };
  // GitHub counts every closed sub-issue as completed, merged or not.
  const doneWord = data?.kind === "local" ? "resolved" : "done";
  const open = (spec: string, ticket: string | null) => navigate.toPluginPanel(PANEL_PATH, { subPath: routePath({ project, spec, ticket }) });

  return (
    <>
      <label className="flex items-center gap-2 rounded-md border border-border bg-popover py-2 pr-2.5 pl-3 [box-shadow:var(--foreman-control-shadow,none)] focus-within:border-ring">
        <SearchGlyph />
        <span className="sr-only">Search specs and tickets</span>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search specs and tickets"
          maxLength={200}
          className="min-w-0 flex-1 bg-transparent text-[12.5px] leading-4 outline-none placeholder:text-muted-foreground"
        />
      </label>

      {q ? (
        <SearchResults project={project} query={q} selected={selected} onOpen={open} />
      ) : (
        <>
          <div role="tablist" aria-label="Specs" className="flex gap-0.5 rounded-md border border-border bg-popover p-[3px]">
            {(["active", "drafts", "done"] as const).map((t) => (
              <button
                key={t}
                role="tab"
                aria-selected={tab === t}
                onClick={() => setTab(t)}
                className={cn(
                  "flex-1 basis-0 rounded-[7px] py-[5px] text-xs leading-4 text-muted-foreground",
                  tab === t &&
                    "bg-[var(--foreman-control-active,var(--accent))] font-medium text-foreground [box-shadow:var(--foreman-control-shadow,none)]",
                )}
              >
                {{ active: "Active", drafts: "Drafts", done: "Done" }[t]} {counts[t] ?? ""}
              </button>
            ))}
          </div>

          {tab === "drafts" ? (
            <DraftList drafts={drafts.data} error={drafts.error} />
          ) : (
            <>
              {isLoading && <p className="px-3 text-xs text-muted-foreground">Loading specs…</p>}
              {error && <p className="px-3 text-xs text-destructive">{error.message}</p>}
              {data && byTab[tab].length === 0 && (
                <p className="px-3 text-xs text-muted-foreground">{tab === "active" ? `No open specs in ${data.source}.` : "No finished specs."}</p>
              )}
              <nav aria-label="Specs" className="-mx-0.5 flex min-h-0 flex-col gap-1 overflow-y-auto px-0.5">
                {byTab[tab].map((s) => (
                  <SpecRow key={s.id} spec={s} doneWord={doneWord} current={selected === s.id} onOpen={() => open(s.id, null)} />
                ))}
              </nav>
            </>
          )}
        </>
      )}
    </>
  );
}

function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

const rowClass = (current: boolean) =>
  cn(
    "flex flex-col gap-2 rounded-md px-3 py-[11px] text-left hover:bg-accent/60",
    current && "bg-accent [box-shadow:inset_0_0_0_1px_var(--input),var(--foreman-control-shadow,none)]",
  );

/** Specs and tickets from the tracker; a ticket opens under its spec. */
function SearchResults({
  project,
  query,
  selected,
  onOpen,
}: {
  project: string;
  query: string;
  selected: string | null;
  onOpen: (spec: string, ticket: string | null) => void;
}) {
  const { data, error, isLoading } = experimental_useRpcQuery({ contract: rpcContract, method: "search", input: { project, query } });
  return (
    <>
      {isLoading && <p className="px-3 text-xs text-muted-foreground">Searching…</p>}
      {error && <p className="px-3 text-xs text-destructive">{error.message}</p>}
      {data?.length === 0 && <p className="px-3 text-xs text-muted-foreground">Nothing matches “{query}”.</p>}
      <nav aria-label="Search results" className="-mx-0.5 flex min-h-0 flex-col gap-1 overflow-y-auto px-0.5">
        {data?.map((hit) => (
          <button
            key={`${hit.kind}:${hit.spec?.id ?? ""}:${hit.id}`}
            onClick={() => (hit.spec ? onOpen(hit.spec.id, hit.id) : onOpen(hit.id, null))}
            className={rowClass(hit.kind === "spec" && selected === hit.id)}
          >
            <span className="flex items-baseline gap-2">
              <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{hit.kind === "spec" ? "spec" : hit.label}</span>
              <span className="truncate text-[13px] font-medium">{hit.title}</span>
            </span>
            {hit.spec && <span className="truncate text-[11px] text-muted-foreground">in {hit.spec.title}</span>}
          </button>
        ))}
      </nav>
    </>
  );
}

type DraftItem = PluginRpcResult<(typeof rpcContract)["drafts"]>[number];
const stageText: Record<DraftItem["stage"], string> = {
  grilling: "grilling",
  "writing-spec": "writing spec",
  spec: "spec written",
  "writing-tickets": "making tickets",
  tickets: "tickets",
};

/** New idea threads that haven't reached tickets; each opens its thread. */
function DraftList({ drafts, error }: { drafts: DraftItem[] | undefined; error: Error | null }) {
  const navigate = useBbNavigate();
  return (
    <>
      {error && <p className="px-3 text-xs text-destructive">{error.message}</p>}
      {drafts?.length === 0 && <p className="px-3 text-xs text-muted-foreground">No ideas being grilled. Start one with New idea.</p>}
      <nav aria-label="Drafts" className="-mx-0.5 flex min-h-0 flex-col gap-1 overflow-y-auto px-0.5">
        {drafts?.map((d) => (
          <button key={d.threadId} onClick={() => navigate.toThread(d.threadId)} className={rowClass(false)}>
            <span className="flex items-baseline justify-between gap-2">
              <span className="truncate text-[13px] font-medium">{d.idea}</span>
              <span className={cn("shrink-0 text-[11px]", accentText)}>{stageText[d.stage]}</span>
            </span>
            <span className="text-[11px] text-muted-foreground">
              {d.spec === null ? "Idea" : `Spec #${d.spec}`} · started {new Date(d.createdAt).toLocaleDateString()}
            </span>
          </button>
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
      className={rowClass(current)}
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
