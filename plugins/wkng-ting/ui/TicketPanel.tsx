import {
  Markdown,
  UrlLink,
  experimental_useRpcQuery,
  type PluginRpcResult,
} from "@get-bb/plugin-sdk/app";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { storiesOf, ticketSections, type Criterion } from "../board";
import { rpcContract } from "../rpc";
import { EvidenceTab } from "./EvidenceTab";
import { CodeView } from "./CodeView";
import { effortText, isActive } from "./run";
import { ImplementButton, ReviewTab, RunTab, useRun } from "./RunTabs";
import { requestedChanges } from "../run-record";
import { ago, canPlan, statusText } from "./status";
import { TicketPlanningButton } from "./TicketPlanningButton";
import { Card, Chip, CloseGlyph, SectionLabel, StatusIcon, Tabs, buttonClass } from "./ui";

// Layout and type follow the Paper designs "B3 · Ticket details" and "B4 · Code review", in bb's own colours.

type Detail = PluginRpcResult<(typeof rpcContract)["ticket"]>;
export type Ref = Detail["blockedBy"][number];
export type PanelTab = "details" | "code" | "review" | "evidence" | "run";
type Key = { project: string; spec: string; ticket: string };

export function TicketPanel({
  shared,
  input,
  specLabel,
  canImplement,
  tab,
  onTab,
  onOpen,
  onOpenSpec,
  onClose,
}: {
  input: Key;
  shared?: { detail: Detail; specialists: string[]; effort: string | null; actions: ReactNode; approve(): Promise<void>; editor?: ReactNode; result: string | null };
  specLabel: string;
  canImplement: boolean;
  tab: PanelTab;
  onTab: (tab: PanelTab) => void;
  onOpen: (ref: Ref) => void;
  onOpenSpec: (spec: string) => void;
  onClose: () => void;
}) {
  const read = experimental_useRpcQuery({ contract: rpcContract, method: "ticket", input, enabled: !shared });
  const { error, isLoading } = read;
  const data = shared?.detail ?? read.data;
  // Same input as the Run and Review tabs' read; a GitHub issue reads ready while its run is queued.
  const { data: runData } = useRun(input);
  const run = runData?.record ?? null;
  // Same input as CodeView's read, so this shares its cache rather than asking twice.
  const { data: code } = experimental_useRpcQuery({ contract: rpcContract, method: "code", input, enabled: tab === "code" });
  const label = data?.label ?? input.ticket;
  const findings = data?.status === "failed" && requestedChanges(run?.outcome ?? null);
  const status = findings ? "Changes requested" : data ? statusText({ ...data, waitsOn: data.blockedBy.filter((b) => b.state === "open").map((b) => b.label) }) : null;
  const labels = data && status ? data.labels.filter((l) => l !== status && l !== data.note) : [];
  const pr = code?.source?.pr ?? data?.pr ?? null;

  return (
    <aside
      aria-label={`Ticket ${label}`}
      className={cn("flex min-w-0 flex-col border-l border-border bg-sidebar", tab === "code" ? "flex-1" : "w-115 shrink-0")}
    >
      <div className="flex flex-col gap-2 px-5 pt-4.5">
        <div className="flex items-center gap-2">
          <span className="min-w-0 truncate font-mono text-[11px] leading-3.5 text-muted-foreground">
            {label}
            {tab === "code" ? (
              <>
                {pr && ` · PR #${pr.number}`}
                {code?.source && ` · ${code.files.length}${code.truncated ? "+" : ""} ${code.files.length === 1 && !code.truncated ? "file" : "files"}`}
                {" · "}
                <button onClick={() => onTab("details")} className="hover:text-foreground hover:underline">
                  ← back to {specLabel}
                </button>
              </>
            ) : (
              data && ` · ${shared ? "Ting" : data.location.kind === "github" ? "issue on GitHub" : "markdown file"}`
            )}
          </span>
          <span className="flex-1" />
          {data && status && (
            <Chip icon={<StatusIcon status={status === "Approved" ? "done" : findings ? "triage" : data.status} className="size-3" />} className="first-letter:uppercase">
              {status}
            </Chip>
          )}
          {labels.map((l) => (
            <Chip key={l} className="font-mono text-[11px] font-normal">
              {l}
            </Chip>
          ))}
          <button onClick={onClose} aria-label="Close ticket" className="rounded-md p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground">
            <CloseGlyph />
          </button>
        </div>
        <h2 className="min-h-5.5 text-[17px] leading-5.5 font-semibold">{data?.title}</h2>
        <Tabs
          label="Ticket views"
          value={tab}
          onChange={onTab}
          className="pt-1"
          tabs={[
            ["details", "Details"],
            ["code", "Code"],
            ["review", "Review"],
            ["evidence", "Evidence"],
            ["run", "Run"],
          ]}
        />
      </div>

      {!shared && isLoading && <p className="px-5 py-4 text-sm text-muted-foreground">Loading…</p>}
      {error && <p className="px-5 py-4 text-sm text-destructive">{error.message}</p>}
      {data &&
        (tab === "code" ? (
          <CodeView input={input} canSplit={canPlan(data)} />
        ) : tab === "review" ? (
          <ReviewTab key={JSON.stringify(input)} approve={shared?.approve} synced={shared && (data.status === "review" || data.status === "done" || data.note === "Awaiting re-review") ? data.note : null} done={data.status === "done" && data.pr?.state !== "open"} input={input} pr={shared ? null : data.pr} canRetry={!shared && data.status === "failed"} canResolve={data.status === "failed" && data.location.kind === "local"} onClose={onClose} />
        ) : tab === "evidence" ? (
          <EvidenceTab key={JSON.stringify(input)} input={input} />
        ) : tab === "run" ? (
          <RunTab input={input} canImplement={canImplement && data.status === "ready"} tracker={data.location.kind} effort={shared?.effort ?? null} />
        ) : (
          shared?.editor ?? <Details shared={shared} runData={runData} data={data} input={input} canImplement={canImplement && data.status === "ready" && !isActive(run)} onOpen={onOpen} onOpenSpec={onOpenSpec} />
        ))}
    </aside>
  );
}

const prose =
  "text-sm leading-5.75 text-foreground/75 [&_h1]:text-[11px] [&_h1]:font-semibold [&_h1]:tracking-[0.06em] [&_h1]:text-muted-foreground [&_h1]:uppercase [&_h2]:text-[11px] [&_h2]:font-semibold [&_h2]:tracking-[0.06em] [&_h2]:text-muted-foreground [&_h2]:uppercase [&_h3]:text-[11px] [&_h3]:font-semibold [&_h3]:tracking-[0.06em] [&_h3]:text-muted-foreground [&_h3]:uppercase";

function Details({
  shared,
  runData,
  data,
  input,
  canImplement,
  onOpen,
  onOpenSpec,
}: {
  shared?: { specialists: string[]; effort: string | null; actions: ReactNode; result: string | null };
  runData: ReturnType<typeof useRun>["data"];
  data: Detail;
  input: Key;
  canImplement: boolean;
  onOpen: (ref: Ref) => void;
  onOpenSpec: (spec: string) => void;
}) {
  const sections = ticketSections(data.body);
  const stories = storiesOf(data.body);
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-7 overflow-y-auto px-5 py-5">
        {shared?.result && <p className="text-sm break-words">{shared.result}</p>}
        {sections === null ? (
          data.body.trim() ? (
            <Markdown content={data.body} className={prose} />
          ) : (
            <p className="text-[13px] text-muted-foreground">No description.</p>
          )
        ) : (
          <>
            {sections.whatToBuild && (
              <section className="flex flex-col gap-2.5">
                <SectionLabel>What to build</SectionLabel>
                <Markdown content={sections.whatToBuild} className={prose} />
              </section>
            )}
            {sections.criteria.length > 0 && <Criteria criteria={sections.criteria} />}
            {sections.rest && <Markdown content={sections.rest} className={prose} />}
          </>
        )}
        <section className="flex flex-col gap-2.5">
          <SectionLabel>Links</SectionLabel>
          <Card label="Links">
            {data.parent && (
              <Link label="Spec">
                <button onClick={() => onOpenSpec(data.parent!.id)} className="flex min-w-0 flex-1 items-center gap-3 text-left hover:underline">
                  <span className="min-w-0 flex-1 truncate text-[13px] text-foreground/85">
                    {data.location.kind === "github" && <span className="font-mono text-[11.5px] text-muted-foreground">#{data.parent.id} </span>}
                    {data.parent.title}
                    {stories.length > 0 && ` · ${stories.length === 1 ? "story" : "stories"} ${stories.join(", ")}`}
                  </span>
                  <ChevronRight />
                </button>
              </Link>
            )}
            <Link label="Blocks" divider={data.parent !== null}>
              <Refs refs={data.blocking} onOpen={onOpen} />
            </Link>
            <Link label="Waits on" divider>
              <Refs refs={data.blockedBy} onOpen={onOpen} />
            </Link>
            {!!shared?.specialists.length && (
              <Link label="Specialists" divider>
                <span className="flex min-w-0 flex-wrap gap-2">
                  {shared.specialists.map((name) => (
                    <Chip key={name} className="font-mono text-[11px] font-normal">{name}</Chip>
                  ))}
                </span>
              </Link>
            )}
            {shared && runData && (
              <Link label="Effort" divider>
                <span className="text-[13px] text-foreground/85">{effortText(shared.effort, runData.implementerReasoning, runData.record)}</span>
              </Link>
            )}
            {data.pr && (
              <Link label="PR" divider>
                <UrlLink href={data.pr.url} className="text-[13px] text-foreground/85 hover:underline">
                  #{data.pr.number}{!shared && " · " + data.pr.state}
                </UrlLink>
              </Link>
            )}
          </Card>
        </section>
        {data.history.length > 0 && <History entries={data.history} />}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-border px-5 py-4">
        {shared?.actions}
        {canImplement && <ImplementButton input={input} />}
        {data.canTriage && <TicketPlanningButton method="triageTicket" input={input} />}
        {canPlan(data) && <TicketPlanningButton method="grillTicket" input={input} />}
        {data.specThreadId && <TicketPlanningButton method="splitTicket" input={input} />}
        <span className="flex-1" />
        <LocationButton location={data.location} className="border-transparent bg-transparent px-2.5 text-muted-foreground shadow-none [box-shadow:none]" />
      </div>
    </>
  );
}

/** The ticket's acceptance criteria as a read-only checklist, with how many are ticked. */
function Criteria({ criteria }: { criteria: Criterion[] }) {
  return (
    <section className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between">
        <SectionLabel>Acceptance criteria</SectionLabel>
        <span className="text-[11.5px] leading-3.5 text-muted-foreground">
          {criteria.filter((c) => c.done).length} of {criteria.length}
        </span>
      </div>
      <Card label="Acceptance criteria">
        <ul>
          {criteria.map((c, i) => (
            <li key={i} className={cn("flex min-h-10.5 items-center gap-3 px-3.5 py-2.5", i > 0 && "border-t border-border-hairline")}>
              <span
                role="img"
                aria-label={c.done ? "done" : "not done"}
                className={cn(
                  "flex size-3.75 shrink-0 items-center justify-center rounded-[4px] border-[1.5px]",
                  c.done ? "border-success bg-success text-background" : "border-subtle-foreground",
                )}
              >
                {c.done && (
                  <svg width="9" height="9" viewBox="0 0 10 10" aria-hidden>
                    <path d="M2 5.2l2 2 4-4.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )}
              </span>
              <span className={cn("min-w-0 text-[13.5px] leading-4", c.done ? "text-muted-foreground" : "text-foreground/85")}>{c.text}</span>
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );
}

/** Timeline events, newest first; the newest has the filled dot. */
function History({ entries }: { entries: Detail["history"] }) {
  const by = (e: Detail["history"][number]) => (e.by ? ` by ${e.by}` : "");
  const text = (e: Detail["history"][number]): ReactNode => {
    switch (e.kind) {
      case "created":
        return e.detail ? `Created from spec ${e.detail}` : "Created";
      case "labelled":
        return (
          <>
            Labelled <span className="font-mono text-[11.5px] text-foreground/90">{e.detail}</span>
            {by(e)}
          </>
        );
      case "pr":
        return `PR ${e.detail} opened${by(e)}`;
      case "closed":
        return `Closed${by(e)}`;
    }
  };
  return (
    <section className="flex flex-col gap-3">
      <SectionLabel>History</SectionLabel>
      <ol className="flex flex-col gap-3 pl-1">
        {entries.map((e, i) => (
          <li key={i} className="flex items-center gap-3">
            <span
              aria-hidden
              className={cn("size-1.75 shrink-0 rounded-[4px]", i === 0 ? "bg-[var(--ting-accent,var(--foreground))]" : "border-[1.5px] border-subtle-foreground")}
            />
            <span className={cn("min-w-0 flex-1 text-[12.5px] leading-4", i === 0 ? "text-foreground/80" : "text-muted-foreground")}>{text(e)}</span>
            <time dateTime={e.at} title={e.at} className="shrink-0 text-xs leading-4 text-subtle-foreground">
              {ago(e.at)}
            </time>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Link({ label, divider, children }: { label: string; divider?: boolean; children: ReactNode }) {
  return (
    <div className={cn("flex min-h-10.5 items-center gap-3 px-3.5 py-2", divider && "border-t border-border-hairline")}>
      <span className="w-18 shrink-0 text-[12.5px] leading-4 text-muted-foreground">{label}</span>
      <span className="flex min-w-0 flex-1 items-center">{children}</span>
    </div>
  );
}

/** Each ticket as a chip that opens it; a lone one also shows its title. */
function Refs({ refs, onOpen }: { refs: Ref[]; onOpen: (ref: Ref) => void }) {
  if (refs.length === 0) return <span className="text-[13px] text-subtle-foreground">Nothing</span>;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      {refs.map((r) => (
        <button
          key={r.id}
          onClick={() => onOpen(r)}
          title={r.title}
          className="flex shrink-0 items-center gap-1.5 rounded-[7px] border border-dashed border-border py-0.75 pr-2 pl-1.5 font-mono text-[11px] leading-3.5 text-muted-foreground hover:bg-accent"
        >
          <StatusIcon status={r.state === "closed" ? "closed" : "waiting"} className="size-3" />
          <span className={cn(r.state === "closed" && "line-through")}>{r.label}</span>
        </button>
      ))}
      {refs.length === 1 && <span className="min-w-0 truncate text-[12.5px] text-muted-foreground">{refs[0].title}</span>}
    </span>
  );
}

function ChevronRight() {
  return (
    <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden className="shrink-0 text-muted-foreground">
      <path d="M4.5 2.5L8 6l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** "Edit on GitHub", or for a markdown tracker the file itself, at its displayed revision. */
export function LocationButton({ location, className }: { location: Detail["location"]; className?: string }) {
  if (location.kind === "ting") return null;
  if (location.kind === "github") {
    return (
      <UrlLink href={location.url} className={buttonClass({ variant: "secondary" }, className)}>
        Edit on GitHub
      </UrlLink>
    );
  }
  return (
    <UrlLink href={location.file.url} title={location.path} className={buttonClass({ variant: "secondary" }, className)}>
      Open file
    </UrlLink>
  );
}
