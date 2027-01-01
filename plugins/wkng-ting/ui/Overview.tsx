import { experimental_useRpcQuery, useBbNavigate, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { rpcContract } from "../rpc";
import { datedLine, dayOf, groupSpecs, progressOf, specGroups, type Column, type Mark, type SpecGroup, type SpecState } from "../states";
import { lastProject } from "./last-project";
import { Delayed } from "./Loading";
import { phoneSpecLine } from "./page";
import { usePhone } from "./phone";
import { PANEL_PATH } from "./route";
import { homeProject, projectPlans, searchBacklog, sharedPath } from "./shared";
import { accentText } from "./ui";

// The page follows the Paper boards "1", "1b" and "8", and "9" on a phone, of "Ting board · all states".

type Projects = PluginRpcResult<typeof rpcContract.projects>;
type Spec = PluginRpcResult<typeof rpcContract.backlog>[number];
type View = "list" | "board";
type Open = (spec: Spec, ticket?: number) => void;

const VIEW_KEY = "wkng-ting:spec-view";
export const secondary = "text-[var(--ting-text-secondary,var(--muted-foreground))]";
export const control = "bg-[var(--ting-control,var(--secondary))]";
export const focus = "outline-none focus-visible:ring-2 focus-visible:ring-ring";
export const focusInside = "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
const row = "flex w-full items-center border-t border-border-hairline text-left";
const specRow = cn(row, "min-h-12 max-md:min-h-0 gap-3 py-[11px] @min-[1000px]:gap-6 @min-[1000px]:py-1 @min-[1000px]:pl-6");
/** How many finished specs show before "Show more". */
const SHOWN = { list: 5, board: 2 };

export function Overview() {
  const navigate = useBbNavigate();
  const phone = usePhone();
  const backlog = experimental_useRpcQuery({ contract: rpcContract, method: "backlog", input: null });
  const { data: projects, error: projectsError, refetch: refetchProjects } = experimental_useRpcQuery({ contract: rpcContract, method: "projects", input: null });
  const [chosenView, setView] = useState<View>(() => (localStorage.getItem(VIEW_KEY) === "board" ? "board" : "list"));
  const [filter, setFilter] = useState("");
  const [query, setQuery] = useState("");
  const view = phone ? "list" : chosenView;
  const error = backlog.error ?? projectsError;
  const specs = backlog.data;

  const last = lastProject();
  const target = projects?.find(p => p.id === (filter || last)) ?? projects?.[0];
  const newSpec = (
    <button type="button" disabled={!target} onClick={() => target && navigate.toPluginPanel(PANEL_PATH, { subPath: sharedPath(target.id, "new") })}
      className={cn("shrink-0 rounded-md bg-primary px-4 py-[9px] text-[13px] leading-4 font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50", focus)}>
      New spec
    </button>
  );
  const open: Open = (spec, ticket) => {
    const project = homeProject(spec, projects ?? []) ?? target?.id;
    if (project) navigate.toPluginPanel(PANEL_PATH, { subPath: sharedPath(project, String(spec.id), ticket ? "T-" + ticket : null) });
  };

  if (error && (!specs || !projects)) return (
    <Page>
      <Message title="Couldn’t load your specs" text="bb isn’t answering. Check that it’s running, then try again." alert>
        <button type="button" onClick={() => { void backlog.refetch(); void refetchProjects(); }}
          className={cn("rounded-md px-4 py-[9px] text-[13px] leading-4 font-semibold hover:bg-accent", control, focus)}>
          Try again
        </button>
      </Message>
    </Page>
  );
  if (specs?.length === 0 && projects) return (
    <Page>
      <Message title="No specs yet" text="Describe what you want to build. An agent asks what’s unclear and writes the tickets. Nothing runs until you say so.">
        {newSpec}
      </Message>
    </Page>
  );

  const toggle = (
    <div role="group" aria-label="View" className={cn("flex shrink-0 gap-0.5 rounded-md p-[3px]", control)}>
      {(["list", "board"] as const).map(v => (
        <button key={v} type="button" aria-pressed={view === v}
          onClick={() => { setView(v); localStorage.setItem(VIEW_KEY, v); }}
          className={cn("rounded-[7px] px-3 py-1.5 text-[13px] leading-4", focus,
            view === v ? "bg-[var(--ting-control-active,var(--background))] font-medium text-foreground" : cn(secondary, "hover:text-foreground"))}>
          {v === "list" ? "List" : "Board"}
        </button>
      ))}
    </div>
  );
  if (!specs || !projects) return (
    <Page header={!phone && <>{toggle}{newSpec}</>}>
      <Delayed>{view === "list" ? <ListLoading /> : <BoardLoading />}</Delayed>
    </Page>
  );

  const visible = projectPlans(specs, filter, !filter) as Spec[];
  const shared = { projects, open };
  return (
    // On a phone, search and a new spec are in bb's sidebar.
    <Page header={!phone &&
      <>
        <label className={cn("flex w-full items-center gap-2 rounded-md px-3 py-[9px] focus-within:ring-2 focus-within:ring-ring @min-[1000px]:w-65", control)}>
          <Glyph d="M6.2 10.2a4 4 0 1 0 0-8 4 4 0 0 0 0 8M9.2 9.2L12 12" />
          <span className="sr-only">Search specs and tickets</span>
          <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search specs and tickets" maxLength={200}
            className="min-w-0 flex-1 bg-transparent text-[13px] leading-4 outline-none placeholder:text-[var(--ting-text-secondary,var(--muted-foreground))]" />
        </label>
        <label className={cn("relative flex min-w-0 items-center rounded-md focus-within:ring-2 focus-within:ring-ring", control)}>
          <span className="sr-only">Project</span>
          <select value={filter} onChange={e => setFilter(e.target.value)}
            className="max-w-50 min-w-0 appearance-none truncate bg-transparent py-[9px] pr-[34px] pl-3 text-[13px] leading-4 font-medium outline-none [field-sizing:content]">
            <option value="">All projects</option>
            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <Glyph d="M3.5 5.5L7 9l3.5-3.5" className="pointer-events-none absolute right-3" />
        </label>
        {toggle}
        {newSpec}
      </>
    }>
      {error ? <p role="alert" className="text-[13px] leading-4.5 text-destructive">Couldn’t refresh your specs. What you see may be out of date.</p> : null}
      {query.trim() ? <Results specs={visible} query={query} {...shared} />
        : !visible.length ? <p className={cn("text-sm leading-5", secondary)}>No specs in this project</p>
        : view === "list" ? <List specs={visible} {...shared} />
        : <Board specs={visible} open={open} />}
    </Page>
  );
}

function Page({ header, children }: { header?: ReactNode; children: ReactNode }) {
  return (
    <div className="@container h-full overflow-y-auto">
      <div className="flex min-h-full flex-col gap-8 px-4 pt-6 pb-12 max-md:gap-5.5 max-md:px-5 max-md:pt-2 @min-[1000px]:px-10 @min-[1000px]:pt-12">
        <header className="flex flex-wrap items-center gap-2.5 @min-[1000px]:h-9.5 @min-[1000px]:flex-nowrap">
          <h1 className="grow basis-full text-[32px] leading-9.5 font-semibold tracking-[-0.028em] text-[var(--ting-text-strong,var(--foreground))] max-md:text-[26px] max-md:leading-8 max-md:tracking-[-0.024em] @min-[1000px]:basis-auto">Specs</h1>
          {header}
        </header>
        {children}
      </div>
    </div>
  );
}

function Message({ title, text, alert, children }: { title: string; text: string; alert?: true; children: ReactNode }) {
  return (
    <div className="flex max-w-115 flex-col items-start gap-6 pt-2">
      <div role={alert && "alert"} className="flex flex-col gap-2">
        <h2 className="text-xl leading-7 font-semibold tracking-[-0.01em]">{title}</h2>
        <p className={cn("text-sm leading-5.5", secondary)}>{text}</p>
      </div>
      {children}
    </div>
  );
}

function List({ specs, projects, open }: { specs: Spec[]; projects: Projects; open: Open }) {
  const phone = usePhone();
  return (
    <div className="flex flex-col gap-7 max-md:gap-5.5">
      {groupSpecs(specs).map(g => <ListGroup key={g.group} {...g} closed={g.folded || (phone && g.group === "To do")} projects={projects} open={open} />)}
    </div>
  );
}

/** `closed`: the user has to open the group. */
function ListGroup({ group, folded, closed, specs, projects, open }: ReturnType<typeof groupSpecs<Spec>>[number] & { closed: boolean; projects: Projects; open: Open }) {
  const [opened, setOpened] = useState(false);
  const unfolded = !closed || opened;
  const id = useId();
  const title = <><StateIcon name={group} /><span className="font-semibold">{group}</span> <span className={secondary}>{specs.length}</span></>;
  const line = "flex items-center gap-2 text-sm leading-5 max-md:text-[15px] max-md:leading-5.5";
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className={cn("pb-2.5", unfolded ? "max-md:pb-2" : "max-md:pb-0")}>
        {closed ? (
          <button type="button" aria-expanded={unfolded} onClick={() => setOpened(!opened)} className={cn(line, "rounded-sm", focus)}>
            {title}
            <Glyph d={unfolded ? "M3.5 5.5L7 9l3.5-3.5" : "M5.5 3.5L9 7l-3.5 3.5"} />
          </button>
        ) : <span className={line}>{title}</span>}
      </h2>
      {unfolded ? (
        <Limited items={specs} limit={folded ? SHOWN.list : specs.length} className={cn(specRow, focusInside, "text-[13px] leading-4.5", secondary)}>
          {s => <SpecRow key={s.id} spec={s} projects={projects} open={open} />}
        </Limited>
      ) : null}
    </section>
  );
}

/** The first `limit` items, and a button for the rest. The button goes away, so focus moves to the first new item. */
function Limited({ items, limit, className, children }: { items: Spec[]; limit: number; className: string; children: (item: Spec) => ReactNode }) {
  const [all, setAll] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (all) list.current?.children[limit]?.querySelector("button")?.focus();
  }, [all]);
  const rest = all ? 0 : items.length - limit;
  return (
    <ul ref={list} className="contents">
      {(rest > 0 ? items.slice(0, limit) : items).map(children)}
      {rest > 0 && <li><button type="button" onClick={() => setAll(true)} className={cn(className, "hover:text-foreground")}>Show {rest} more</button></li>}
    </ul>
  );
}

function SpecRow({ spec, projects, open }: { spec: Spec; projects: Projects; open: Open }) {
  const project = projects.find(p => p.id === homeProject(spec, projects));
  const progress = progressOf(spec.tickets);
  return (
    <li>
      <button type="button" onClick={() => open(spec)} className={cn(specRow, focusInside, "hover:bg-accent/50")}>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 @min-[1000px]:contents">
          <span className="line-clamp-2 text-[15px] leading-5.5 font-medium break-words @min-[1000px]:w-75 @min-[1000px]:shrink-0 @min-[1000px]:text-sm @min-[1000px]:leading-5">{spec.title}</span>
          <span className={cn("hidden w-27.5 shrink-0 truncate text-[13px] leading-4.5 @min-[1000px]:block", secondary)}>{project?.name}</span>
          <StateLine spec={spec} />
        </span>
        <Progress {...progress} className="hidden w-40 shrink-0 @min-[1000px]:flex" />
        <span className={cn("shrink-0 text-right text-[13px] leading-4.5 whitespace-nowrap @min-[1000px]:w-13", secondary)}>
          {progress.total > 0 && `${progress.done} of ${progress.total}`}
        </span>
        <Glyph d="M5.5 3.5L9 7l-3.5 3.5" className="@min-[1000px]:hidden" />
      </button>
    </li>
  );
}

const lineTone: Record<SpecState, string> = {
  "Needs you": "text-warning", "Waiting for approval": "text-warning",
  "Ready to merge": "text-success",
  Running: accentText, "Fixing checks": accentText, "Final review": accentText,
  Stopped: "text-destructive",
  Paused: secondary, "Waiting for tokens": secondary, "Ready to run": secondary, Draft: secondary, Merged: secondary, Dropped: secondary,
};

/** The number comes first, in the quiet color of the rest of the row. */
function StateLine({ spec, className }: { spec: Spec; className?: string }) {
  const { id, state: s, pullRequests } = spec;
  const phone = usePhone();
  const line = datedLine(s, new Date());
  const leftOpen = s.state === "Dropped" && pullRequests.some(p => p.state === "open");
  return (
    <span className={cn("line-clamp-2 min-w-0 flex-1 text-[13px] leading-4.5 break-words", secondary, className)}>
      {!phone && <><span className="whitespace-nowrap">S-{id}</span>{" · "}</>}<span className={leftOpen ? "text-warning" : lineTone[s.state]}><span className="sr-only">{s.state}: </span>{phone ? phoneSpecLine(spec, line) : line}</span>
    </span>
  );
}

const markTone: Record<Mark, string> = {
  done: "bg-success", running: "bg-[var(--ting-accent,var(--muted-foreground))]", "needs you": "bg-warning", stopped: "bg-destructive",
};

/** One segment per ticket, with the same in words. */
function Progress({ marks, className }: { marks: (Mark | null)[]; className?: string }) {
  const words = (Object.keys(markTone) as Mark[]).flatMap(mark => {
    const n = marks.filter(m => m === mark).length;
    return n ? [`${n} ${mark}`] : [];
  }).join(", ") || "Not started";
  return (
    <span title={marks.length ? words : undefined} className={cn("gap-0.5 overflow-hidden", className)}>
      {marks.length > 0 && <span className="sr-only">{words}</span>}
      {marks.map((mark, i) => <span key={i} className={cn("h-1.5 flex-1 rounded-xs", mark ? markTone[mark] : "bg-[var(--ting-segment,var(--input))]")} />)}
    </span>
  );
}

const drawn: Partial<Record<SpecGroup, string>> = {
  "Needs you": "Nothing waiting for you", Running: "Nothing running", Stopped: "Nothing stopped", "To do": "Nothing to do", Merged: "Nothing merged yet",
};

/** The groups of the list as columns. Ready to merge and Dropped only show when they have specs. */
function Board({ specs, open }: { specs: Spec[]; open: Open }) {
  const groups = groupSpecs(specs);
  return (
    <div className="-m-1 flex items-start gap-4.5 overflow-x-auto p-1">
      {specGroups.filter(name => drawn[name] || groups.some(g => g.group === name)).map(name => {
        const { folded = false, specs: own = [] } = groups.find(g => g.group === name) ?? {};
        return (
          <section key={name} aria-label={name} className="flex min-w-50 flex-1 flex-col gap-2.5">
            <h2 className="flex items-center gap-2 pb-1.5 text-sm leading-5">
              <StateIcon name={name} /><span className="font-semibold">{name}</span> <span className={secondary}>{own.length}</span>
            </h2>
            {own.length === 0 ? <p className={cn("pl-6 text-[13px] leading-4.5", secondary)}>{drawn[name]}</p> : (
              <Limited items={own} limit={folded ? SHOWN.board : own.length} className={cn("rounded-sm pt-1.5 pl-[17px] text-[13px] leading-4.5", secondary, focus)}>
                {s => <SpecCard key={s.id} spec={s} open={open} />}
              </Limited>
            )}
          </section>
        );
      })}
    </div>
  );
}

function SpecCard({ spec, open }: { spec: Spec; open: Open }) {
  const progress = progressOf(spec.tickets);
  return (
    <li>
      <button type="button" onClick={() => open(spec)}
        className={cn("flex w-full flex-col gap-3.5 rounded-lg border border-border bg-popover p-4 text-left hover:bg-accent", focus)}>
        <span className="flex w-full flex-col gap-1">
          <span className="line-clamp-2 text-sm leading-5 font-medium break-words">{spec.title}</span>
          <StateLine spec={spec} className="line-clamp-3" />
        </span>
        {progress.total > 0 && (
          <span className="flex w-full items-center gap-2.5">
            <Progress {...progress} className="flex min-w-0 flex-1" />
            <span className={cn("shrink-0 text-[13px] leading-4.5", secondary)}>{progress.done} of {progress.total}</span>
          </span>
        )}
      </button>
    </li>
  );
}

function Results({ specs, query, projects, open }: { specs: Spec[]; query: string; projects: Projects; open: Open }) {
  const found = searchBacklog(specs, query);
  const heading = "flex items-center gap-2 pb-2.5 text-sm leading-5";
  return (
    <div className="flex flex-col gap-7">
      <p role="status" className={cn("text-sm leading-5", secondary, (found.specs.length || found.tickets.length) && "sr-only")}>
        {found.specs.length || found.tickets.length ? `Found specs: ${found.specs.length}, tickets: ${found.tickets.length}` : `Nothing matches “${query.trim()}”.`}
      </p>
      {found.specs.length > 0 && (
        <section aria-label="Specs">
          <h2 className={heading}><StateIcon name="To do" /><span className="font-semibold">Specs</span> <span className={secondary}>{found.specs.length}</span></h2>
          <ul>{found.specs.map(s => <SpecRow key={s.id} spec={s} projects={projects} open={open} />)}</ul>
        </section>
      )}
      {found.tickets.length > 0 && (
        <section aria-label="Tickets">
          <h2 className={heading}><span className="font-semibold">Tickets</span> <span className={secondary}>{found.tickets.length}</span></h2>
          <ul>
            {found.tickets.map(({ plan, ticket, merged }) => {
              const { column, mark } = plan.tickets.find(t => t.id === ticket.id)!.state;
              const name = mark === "needs you" ? "Needs you" : mark === "stopped" ? "Stopped" : column;
              return (
                <li key={ticket.id}>
                  <button type="button" onClick={() => open(plan, ticket.id)} className={cn(row, "min-h-12 gap-3 py-[11px] @min-[1000px]:gap-6 @min-[1000px]:py-1", focusInside, "hover:bg-accent/50")}>
                    <StateIcon name={name} label={name} />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5 @min-[1000px]:contents">
                      <span className="line-clamp-2 text-[15px] leading-5.5 font-medium break-words @min-[1000px]:w-75 @min-[1000px]:shrink-0 @min-[1000px]:text-sm @min-[1000px]:leading-5">{ticket.title}</span>
                      <span className={cn("line-clamp-2 min-w-0 flex-1 text-[13px] leading-4.5 break-words", secondary)}>
                        in {plan.title}{merged ? ` · merged${merged.at ? ` ${dayOf(merged.at, new Date())}` : ""}` : null}
                      </span>
                    </span>
                    <span className={cn("shrink-0 text-[13px] leading-4.5", secondary)}>T-{ticket.id}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

const bar = "h-2.5 rounded-[4px]";
const strongBar = cn(bar, "bg-[var(--ting-control-active,var(--accent))]");

function LoadingTitle({ name }: { name: SpecGroup }) {
  return <div className="flex items-center gap-2 pb-2.5 text-sm leading-5"><StateIcon name={name} /><span className="font-semibold">{name}</span></div>;
}

function ListLoading() {
  return (
    <div role="status" className="flex flex-col gap-7">
      <span className="sr-only">Loading specs…</span>
      {([["Needs you", 1], ["Running", 2], ["To do", 2]] as const).map(([name, rows]) => (
        <div key={name} aria-hidden>
          <LoadingTitle name={name} />
          {Array.from({ length: rows }, (_, i) => (
            <div key={i} className={cn(row, "h-12 gap-6 pl-6")}>
              <div className="w-95 max-w-1/2 shrink-0"><div className={cn(strongBar, i ? "w-27.5" : "w-35")} /></div>
              <div className={cn(bar, control, i ? "w-50" : "w-65")} />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function BoardLoading() {
  return (
    <div role="status" className="flex items-start gap-4.5 overflow-x-auto">
      <span className="sr-only">Loading specs…</span>
      {([["Needs you", 1], ["Running", 2], ["Stopped", 1], ["To do", 2], ["Merged", 2]] as const).map(([name, cards]) => (
        <div key={name} aria-hidden className="flex min-w-50 flex-1 flex-col gap-2.5">
          <LoadingTitle name={name} />
          {Array.from({ length: cards }, (_, i) => (
            <div key={i} className="flex h-27 flex-col gap-3.5 rounded-lg border border-border bg-popover p-4.5">
              <div className={cn(strongBar, "w-[55%]")} />
              <div className={cn(strongBar, "w-4/5")} />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

export function Glyph({ d, className }: { d: string; className?: string }) {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden className={cn("shrink-0", secondary, className)}>
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const todoTone = "text-[var(--ting-todo,var(--muted-foreground))]";
const check = <path d="M5 8.2l2 2 4-4.2" stroke="var(--ting-on-success,var(--background))" strokeWidth="1.6" />;
const icons: Record<SpecGroup | Column, { tone: string; solid?: true; mark?: ReactNode }> = {
  "Needs you": { tone: "text-warning", mark: <path d="M8 5v3.4M8 10.9v.1" strokeWidth="1.5" /> },
  "Ready to merge": { tone: "text-success", mark: <circle cx="8" cy="8" r="2.4" fill="currentColor" stroke="none" /> },
  Running: { tone: accentText, mark: <path d="M8 4.5a3.5 3.5 0 0 1 0 7z" fill="currentColor" stroke="none" /> },
  Stopped: { tone: "text-destructive", mark: <rect x="5.75" y="5.75" width="4.5" height="4.5" rx=".8" fill="currentColor" stroke="none" /> },
  "To do": { tone: todoTone },
  Merged: { tone: "text-success", solid: true, mark: check },
  Dropped: { tone: "text-muted-foreground", mark: <path d="M5.5 8h5" /> },
  Ready: { tone: todoTone, mark: <circle cx="8" cy="8" r="2" fill="currentColor" stroke="none" /> },
  Review: { tone: accentText, mark: <path d="M8 8V4.5a3.5 3.5 0 1 1-3.5 3.5z" fill="currentColor" stroke="none" /> },
  Done: { tone: "text-success", solid: true, mark: check },
};

/** Decorative beside its name; give it a `label` where the name is not written out. */
export function StateIcon({ name, label }: { name: SpecGroup | Column; label?: string }) {
  const { tone, solid, mark } = icons[name];
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })} className={cn("shrink-0", tone)}
      fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      {label ? <title>{label}</title> : null}
      {solid ? <circle cx="8" cy="8" r="7" fill="currentColor" stroke="none" /> : <circle cx="8" cy="8" r="6.25" />}
      {mark}
    </svg>
  );
}
