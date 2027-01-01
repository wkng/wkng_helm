import { DocsToggle } from "./DocsToggle";
import { useGrillMode } from "./useGrillMode";
import { experimental_useRpcMutation, experimental_useRpcQuery, useBbNavigate, type PluginNavPanelProps, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { Fragment, useEffect, useId, useState } from "react";
import { cn } from "@/lib/utils";
import { isDone } from "../board";
import { rpcContract } from "../rpc";
import { SpecSkeleton, SpinnerGlyph } from "./Loading";
import { useProject } from "./useProject";
import { projectPlans, searchPlans, summary, sharedPath, type Plan } from "./shared";
import { PANEL_PATH, routePath, sharedView } from "./route";
import { Chevron, TingRoot, ProgressBar, SearchGlyph, accentText } from "./ui";

type Spec = PluginRpcResult<(typeof rpcContract)["specs"]>["specs"][number];

// Layout and type follow the Paper design "B1 · Spec tickets · Buildable".
export function SpecSidebar({ subPath }: PluginNavPanelProps) {
  const navigate = useBbNavigate();
  const { route, projects, project, error } = useProject(subPath);
  const selectId = useId();
  const shared = sharedView(subPath, project?.tracker?.kind);

  if (!route.project) return <ProjectList projects={projects} error={error} />;

  return (
    <TingRoot className="flex h-full flex-col gap-3.5 bg-sidebar px-3 py-4 text-sidebar-foreground">
      <button
        type="button"
        onClick={() => navigate.toPluginPanel(PANEL_PATH, { subPath: "" })}
        className="flex items-center gap-1.5 self-start rounded-sm px-1 text-[13px] leading-4 text-muted-foreground hover:text-foreground"
      >
        <Chevron open={false} className="rotate-180" />
        All specs
      </button>
      <div className="flex items-center gap-1.5">
      <div className="relative flex min-w-0 flex-1 items-center gap-2 rounded-md border border-border bg-popover py-2 pr-2.5 pl-3 focus-within:border-ring">
        <span aria-hidden className="flex size-4 shrink-0 items-center justify-center rounded-[4px] bg-[var(--ting-accent-strong,var(--muted))]">
          <span className="size-1.5 rounded-xs bg-[var(--ting-on-accent,var(--foreground))]" />
        </span>
        <label htmlFor={selectId} className="sr-only">
          Project
        </label>
        <select
          id={selectId}
          value={project?.id ?? ""}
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
      {project ? (
        <button
          type="button"
          aria-label="Project settings"
          aria-pressed={route.settings === true}
          title="Project settings"
          onClick={() =>
            navigate.toPluginPanel(PANEL_PATH, { subPath: routePath({ project: project.id, spec: null, ticket: null, settings: route.settings ? undefined : true }) })
          }
          className={cn(
            "flex size-8.5 shrink-0 items-center justify-center rounded-md border border-border bg-popover text-muted-foreground [box-shadow:var(--ting-control-shadow,none)] hover:text-foreground",
            route.settings &&
              "border-[var(--ting-accent-border,var(--input))] bg-[var(--ting-accent-surface,var(--accent))] text-[var(--ting-accent,var(--foreground))] hover:text-[var(--ting-accent,var(--foreground))]",
          )}
        >
          <SlidersGlyph />
        </button>
      ) : null}
      </div>
      {error ? <p className="px-3 text-xs text-destructive">{error.message}</p> : null}
      {project && !route.settings ? (
        <Fragment key={project.id + (shared ? ":shared" : ":tracker")}>
          {project.tracker && project.tracker.kind !== "ting" ? (
            <button className="rounded-md border border-border px-3 py-2 text-xs hover:bg-accent"
              onClick={() => navigate.toPluginPanel(PANEL_PATH, { subPath: project.id + (!shared ? "/~backlog" : project.tracker?.kind === "local" ? "/~legacy" : "") })}>
              {!shared ? "Shared Ting backlog" : project.tracker.kind === "github" ? "GitHub Issues" : "Legacy markdown board"}
            </button>
          ) : null}
          {shared ? <>
            <SpecList project={project.id} selected={subPath.split("/")[2] ? "S-" + subPath.split("/")[2] : null} shared={projects ?? []} />
            <NewIdea project={project.id} shared />
          </> : (
            <>
              <SpecList project={project.id} selected={route.spec} />
              {project.tracker?.kind === "github" && <NewIdea project={project.id} />}
            </>
          )}
        </Fragment>
      ) : null}
    </TingRoot>
  );
}

/** Beside the list of all specs: each project's GitHub Issues, markdown board or settings. */
function ProjectList({ projects, error }: Pick<ReturnType<typeof useProject>, "projects" | "error">) {
  const navigate = useBbNavigate();
  const target = (p: NonNullable<typeof projects>[number]) =>
    p.tracker?.kind === "github" ? { name: "GitHub Issues", subPath: p.id }
    : p.tracker?.kind === "local" ? { name: "Markdown board", subPath: p.id + "/~legacy" }
    : { name: p.tracker ? "Settings" : "Set up", subPath: routePath({ project: p.id, spec: null, ticket: null, settings: true }) };
  return (
    <TingRoot className="flex h-full flex-col gap-2 bg-sidebar px-3 py-4 text-sidebar-foreground">
      <h2 className="px-3 text-[13px] leading-4 font-medium text-muted-foreground">Projects</h2>
      {error ? <p role="alert" className="px-3 text-xs text-destructive">{error.message}</p> : null}
      <nav aria-label="Projects" className="flex min-h-0 flex-col gap-1 overflow-y-auto">
        {projects?.map(p => {
          const { name, subPath } = target(p);
          return (
            <button key={p.id} type="button" onClick={() => navigate.toPluginPanel(PANEL_PATH, { subPath })}
              className={cn(rowClass(false), "gap-0.5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring")}>
              <span className="truncate text-[13px] font-medium">{p.name}</span>
              <span className="text-[11px] text-muted-foreground">{name}</span>
            </button>
          );
        })}
      </nav>
    </TingRoot>
  );
}

/** Start a thread that grills an idea (design B10); its header row then turns it into a spec and tickets. */
function NewIdea({ project, shared }: { project: string; shared?: boolean }) {
  const navigate = useBbNavigate();
  const [idea, setIdea] = useState("");
  const [stacked, setStacked] = useState(false);
  const { withDocs, setWithDocs, skill } = useGrillMode();
  const inputId = useId();
  const start = experimental_useRpcMutation({ contract: rpcContract, method: "newIdea" });
  const ready = idea.trim() !== "" && !start.isPending;
  const submit = async () => {
    const { threadId } = await start.mutate({ project, shared, stacked: shared && stacked, idea: idea.trim(), skill });
    setIdea("");
    setWithDocs(true);
    setStacked(false);
    navigate.toThread(threadId);
  };
  const send = () => {
    if (ready) submit().catch(() => undefined); // the failure shows from start.error
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
      className="mt-auto flex shrink-0 flex-col gap-2"
    >
      <div className="flex items-center justify-between">
        <label htmlFor={inputId} className="px-0.5 text-[10.5px] leading-3.5 font-semibold tracking-[0.09em] text-muted-foreground uppercase">
          New idea
        </label>
        {shared ? <button type="button" className="text-xs text-muted-foreground hover:text-foreground"
          onClick={() => navigate.toPluginPanel(PANEL_PATH, { subPath: sharedPath(project, "new") })}>New spec</button> : null}
      </div>
      <div className="flex flex-col rounded-[12px] border border-border bg-popover [box-shadow:var(--ting-card-shadow,none)] focus-within:border-[var(--ting-accent-border,var(--ring))] focus-within:[box-shadow:0_0_0_3px_#ab9ff214,var(--ting-card-shadow,none)]">
        <textarea
          id={inputId}
          value={idea}
          onChange={(e) => setIdea(e.target.value)}
          onKeyDown={(e) => {
            // Enter sends; Shift+Enter adds a line. Skip while an IME is composing.
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
          placeholder="What should we build?"
          readOnly={start.isPending}
          maxLength={4000}
          rows={2}
          className={cn(
            "max-h-[88px] min-h-[52px] resize-none bg-transparent px-3 pt-2.75 pb-1.5 text-[13px] leading-[19px] outline-none [field-sizing:content] placeholder:text-subtle-foreground",
            start.isPending && "text-muted-foreground",
          )}
        />
        <div className="flex items-center gap-1.5 py-1.5 pr-1.5 pl-2">
          <DocsToggle withDocs={withDocs} onChange={setWithDocs} />
          {shared ? <select aria-label="Pull request strategy" value={stacked ? "stacked" : "single"}
            className="min-w-0 bg-transparent text-xs text-muted-foreground" disabled={start.isPending}
            onChange={event => setStacked(event.target.value === "stacked")}>
            <option value="single">Single PR</option>
            <option value="stacked">Spec PR + ticket PRs</option>
          </select> : null}
          <span className="flex-1" />
          <button
            type="submit"
            disabled={!ready}
            className={cn(
              "flex h-6.5 shrink-0 items-center gap-1.5 rounded-sm pr-2.25 pl-2 text-xs leading-4 font-semibold",
              ready
                ? "bg-primary text-primary-foreground [box-shadow:var(--ting-primary-shadow,none)] hover:bg-primary/90"
                : "border border-[var(--ting-control-border,var(--border))] bg-[var(--ting-control,transparent)] text-muted-foreground",
            )}
          >
            {start.isPending ? (
              <>
                <SpinnerGlyph />
                Starting…
              </>
            ) : (
              <>
                Grill
                <kbd aria-hidden className={cn("font-mono text-[10px] font-normal", ready ? "text-primary-foreground/50" : "text-subtle-foreground")}>
                  ↵
                </kbd>
              </>
            )}
          </button>
        </div>
      </div>
      {start.error ? (
        <p role="alert" className="rounded-[9px] border border-destructive/20 bg-destructive/7 px-2.5 py-2 text-[11.5px] leading-4 text-destructive">
          Couldn't start the thread: {start.error.message}
        </p>
      ) : null}
    </form>
  );
}

function SlidersGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden className="shrink-0">
      <g fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
        <path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6" />
        <circle cx="10" cy="4.5" r="1.6" />
        <circle cx="6" cy="11.5" r="1.6" />
      </g>
    </svg>
  );
}

type Tab = "active" | "drafts" | "done";

function SpecList({ project, selected, shared }: { shared?: PluginRpcResult<typeof rpcContract.projects>; project: string; selected: string | null }) {
  const navigate = useBbNavigate();
  const [tab, setTab] = useState<Tab>("active");
  const [query, setQuery] = useState("");
  const q = useDebounced(query.trim(), 250);
  const local = experimental_useRpcQuery({ contract: rpcContract, method: "specs", input: { project }, enabled: !shared });
  const backlog = experimental_useRpcQuery({ contract: rpcContract, method: "backlog", input: null, enabled: !!shared });
  const { error, isLoading } = shared ? backlog : local;
  const [allProjects, setAllProjects] = useState(false);
  const plans = backlog.data && projectPlans(backlog.data, project, allProjects);
  const data = shared ? plans && { specs: plans.map(s => summary(s, shared)), kind: "ting", source: "Ting" } : local.data;
  const drafts = experimental_useRpcQuery({ contract: rpcContract, method: "drafts", enabled: !shared, input: { project } });
  const specs = data?.specs ?? [];
  const current = shared && specs.find(s => s.id === selected);
  const selectedTab = current && (isDone(current) ? "done" : current.total ? "active" : "drafts");
  useEffect(() => { if (selectedTab) setTab(selectedTab); }, [selected, selectedTab]);
  const byTab = { active: specs.filter((s) => !isDone(s) && (!shared || s.total > 0)), drafts: specs.filter(s => !s.total), done: specs.filter(isDone) };
  const counts: Record<Tab, number | undefined> = {
    active: data && byTab.active.length,
    drafts: shared ? byTab.drafts.length : drafts.data?.length,
    done: data && byTab.done.length,
  };
  // GitHub counts every closed sub-issue as completed, merged or not.
  const doneWord = data?.kind === "local" ? "resolved" : "done";
  const open = (spec: string, ticket: string | null) => navigate.toPluginPanel(PANEL_PATH, { subPath: shared ? sharedPath(project, spec, ticket) : routePath({ project, spec, ticket }) });

  return (
    <>
      {shared ? <label className="flex items-center gap-2 text-xs text-muted-foreground">
        <input type="checkbox" checked={allProjects} onChange={e => setAllProjects(e.target.checked)} />
        All projects
      </label> : null}
      <label className="flex items-center gap-2 rounded-md border border-border bg-popover py-2 pr-2.5 pl-3 [box-shadow:var(--ting-control-shadow,none)] focus-within:border-ring">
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
        <SearchResults plans={shared ? plans ?? [] : undefined} project={project} query={q} selected={selected} onOpen={open} />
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
                    "bg-[var(--ting-control-active,var(--accent))] font-medium text-foreground [box-shadow:var(--ting-control-shadow,none)]",
                )}
              >
                {{ active: "Active", drafts: "Drafts", done: "Done" }[t]} {counts[t] ?? ""}
              </button>
            ))}
          </div>

          {!shared && tab === "drafts" ? (
            <DraftList drafts={drafts.data} error={drafts.error} />
          ) : (
            <>
              {isLoading ? <SpecSkeleton /> : null}
              {error ? <p className="px-3 text-xs text-destructive">{error.message}</p> : null}
              {data && byTab[tab].length === 0 ? (
                <p className="px-3 text-xs text-muted-foreground">{tab === "active" ? `No open specs in ${data.source}.` : tab === "drafts" ? "No specs without tickets." : "No finished specs."}</p>
              ) : null}
              <nav aria-label="Specs" className="-mx-0.5 flex min-h-0 flex-col gap-1 overflow-y-auto px-0.5">
                {byTab[tab].map((s) => (
                  <SpecRow key={s.id} spec={s} number={shared ? s.id : null} doneWord={doneWord} current={selected === s.id} onOpen={() => open(s.id, null)} />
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
    current && "bg-accent [box-shadow:inset_0_0_0_1px_var(--input),var(--ting-control-shadow,none)]",
  );

/** Specs and tickets from the tracker; a ticket opens under its spec. */
function SearchResults({
  plans,
  project,
  query,
  selected,
  onOpen,
}: {
  project: string;
  plans?: Plan[];
  query: string;
  selected: string | null;
  onOpen: (spec: string, ticket: string | null) => void;
}) {
  const read = experimental_useRpcQuery({ contract: rpcContract, method: "search", input: { project, query }, enabled: !plans });
  const { error, isLoading } = read;
  const data = plans ? searchPlans(plans, query) : read.data;
  return (
    <>
      {isLoading ? <p className="px-3 text-xs text-muted-foreground">Searching…</p> : null}
      {error ? <p className="px-3 text-xs text-destructive">{error.message}</p> : null}
      {data?.length === 0 && <p className="px-3 text-xs text-muted-foreground">Nothing matches “{query}”.</p>}
      <nav aria-label="Search results" className="-mx-0.5 flex min-h-0 flex-col gap-1 overflow-y-auto px-0.5">
        {data?.map((hit) => (
          <button
            key={`${hit.kind}:${hit.spec?.id ?? ""}:${hit.id}`}
            onClick={() => (hit.spec ? onOpen(hit.spec.id, hit.id) : onOpen(hit.id, null))}
            className={rowClass(hit.kind === "spec" && selected === hit.id)}
          >
            <span className="flex items-baseline gap-2">
              <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{hit.kind === "spec" && !plans ? "spec" : hit.label}</span>
              <span className="truncate text-[13px] font-medium">{hit.title}</span>
            </span>
            {hit.spec ? <span className="truncate text-[11px] text-muted-foreground">in {hit.spec.title}</span> : null}
          </button>
        ))}
      </nav>
    </>
  );
}

type DraftItem = PluginRpcResult<(typeof rpcContract)["drafts"]>[number];
const stageText = (d: DraftItem) =>
  d.stage === "grilling" ? "grilling" : d.stage === "spec" ? "writing spec" : d.stage === "tickets" ? (d.running ? "making tickets" : "spec written") : "tickets";

/** Managed markdown specs and unfinished GitHub ideas; each opens its thread. */
function DraftList({ drafts, error }: { drafts: DraftItem[] | undefined; error: Error | null }) {
  const navigate = useBbNavigate();
  return (
    <>
      {error ? <p className="px-3 text-xs text-destructive">{error.message}</p> : null}
      {drafts?.length === 0 && <p className="px-3 text-xs text-muted-foreground">No ideas being grilled. Start one with New idea.</p>}
      <nav aria-label="Drafts" className="-mx-0.5 flex min-h-0 flex-col gap-1 overflow-y-auto px-0.5">
        {drafts?.map((d) => (
          <button key={d.threadId} onClick={() => navigate.toThread(d.threadId)} className={rowClass(false)}>
            <span className="flex items-baseline justify-between gap-2">
              <span className="truncate text-[13px] font-medium">{d.idea}</span>
              <span className={cn("shrink-0 text-[11px]", accentText)}>{stageText(d)}</span>
            </span>
            <span className="text-[11px] text-muted-foreground">
              {d.markdown?.slug ?? (d.spec === null ? "Idea" : `Spec #${d.spec}`)} · started {new Date(d.createdAt).toLocaleDateString()}
            </span>
          </button>
        ))}
      </nav>
    </>
  );
}

/** `number`: shown for Ting's own specs. */
function SpecRow({ spec: s, number, doneWord, current, onOpen }: { spec: Spec; number: string | null; doneWord: string; current: boolean; onOpen: () => void }) {
  const flag = s.dropped
    ? { text: "dropped", tone: "text-muted-foreground" }
    : s.needsYou > 0
      ? { text: `${s.needsYou} ${s.needsYou === 1 ? "needs" : "need"} you`, tone: "text-warning" }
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
        {flag ? <span className={cn("shrink-0 text-[11px]", flag.tone)}>{flag.text}</span> : null}
      </span>
      <ProgressBar
        total={s.total}
        className="h-0.75 gap-0 overflow-hidden rounded-xs [&>span]:rounded-none"
        segments={[
          { key: "done", n: s.completed, className: "bg-success" },
          { key: "running", n: s.running, className: "bg-[var(--ting-accent,var(--muted-foreground))]" },
          { key: "needs-you", n: s.needsYou, className: "bg-warning" },
          { key: "failed", n: s.failed, className: "bg-destructive" },
        ]}
      />
      <span className="text-[11px] text-muted-foreground">
        {number ? `${number} · ` : null}
        {s.total === 0
          ? "Spec written · make tickets"
          : `${s.completed} / ${s.total} ${doneWord}${s.running ? ` · ${s.running} running` : ""}`}
      </span>
    </button>
  );
}
