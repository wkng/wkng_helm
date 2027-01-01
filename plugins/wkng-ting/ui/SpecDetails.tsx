import { DocsToggle } from "./DocsToggle";
import { useGrillMode } from "./useGrillMode";
// A spec's Spec and Grilling log tabs. Layout follows the Paper design "B2 · Spec details · Buildable".
import { Markdown, experimental_useRpcMutation, experimental_useRpcQuery, useBbNavigate, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { specSections, staleTickets, type UserStory } from "../board";
import { rpcContract } from "../rpc";
import { ago, canPlan, isQuiet, statusText, type Ticket } from "./status";
import { LocationButton } from "./TicketPanel";
import { Button, Card, RegrillGlyph, SectionLabel, StatusIcon } from "./ui";

type SpecData = PluginRpcResult<(typeof rpcContract)["spec"]>;
type Key = { project: string; spec: string };

const prose =
  "text-[14.5px] leading-6 text-foreground/75 [&_a]:underline [&_h1]:text-[15px] [&_h1]:font-semibold [&_h1]:text-foreground [&_h2]:text-[15px] [&_h2]:font-semibold [&_h2]:text-foreground [&_h3]:text-sm [&_h3]:font-semibold [&_h3]:text-foreground";

/** The Spec tab: Problem, Solution, User stories with the tickets that deliver each, Out of scope, then the rest as written; source and actions beside. */
export function SpecTab({ spec, source, input, onOpenTicket }: { spec: SpecData; source: string | null; input: Key; onOpenTicket: (id: string) => void }) {
  const sections = specSections(spec.body);
  return (
    <div className="flex gap-14 pt-2 max-md:flex-col max-md:gap-8">
      <div className="flex max-w-165 min-w-0 flex-1 flex-col gap-8">
        {sections === null ? (
          spec.body.trim() ? (
            <Markdown content={spec.body} className={prose} />
          ) : (
            <p className="text-sm text-muted-foreground">This spec has no description.</p>
          )
        ) : (
          <>
            {sections.problem ? <Section title="Problem">{sections.problem}</Section> : null}
            {sections.solution ? <Section title="Solution">{sections.solution}</Section> : null}
            {sections.stories.length > 0 && <Stories stories={sections.stories} tickets={spec.tickets} onOpen={onOpenTicket} />}
            {sections.outOfScope ? <Section title="Out of scope">{sections.outOfScope}</Section> : null}
            {sections.rest ? <Markdown content={sections.rest} className={prose} /> : null}
          </>
        )}
      </div>
      <SideCard spec={spec} source={source} input={input} />
    </div>
  );
}

function Heading({ children }: { children: ReactNode }) {
  return <h2 className="text-[15px] leading-5 font-semibold tracking-[-0.01em] text-foreground">{children}</h2>;
}

function Section({ title, children }: { title: string; children: string }) {
  return (
    <section className="flex flex-col gap-2">
      <Heading>{title}</Heading>
      <Markdown content={children} className={prose} />
    </section>
  );
}

/** Each story with a chip per ticket whose `Story:` line names it. */
function Stories({ stories, tickets, onOpen }: { stories: UserStory[]; tickets: Ticket[]; onOpen: (id: string) => void }) {
  return (
    <section className="flex flex-col gap-3">
      <Heading>User stories</Heading>
      <Card label="User stories">
        <ol>
          {stories.map((s, i) => (
            <li key={`${s.n}-${i}`} className={cn("flex min-h-12 items-center gap-2 py-2.5 pr-3.5 pl-4", i > 0 && "border-t border-border-hairline")}>
              <span className="min-w-0 flex-1 pr-1 text-sm leading-5 text-foreground/85">{s.text}</span>
              {tickets
                .filter((t) => t.stories.includes(s.n))
                .map((t) => (
                  <button
                    key={t.id}
                    onClick={() => onOpen(t.id)}
                    title={`${t.title} · ${statusText(t)}`}
                    className={cn(
                      "flex shrink-0 items-center gap-1.5 rounded-[7px] border py-0.75 pr-2 pl-1.5 font-mono text-xs leading-4 hover:bg-accent",
                      isQuiet(t.status)
                        ? "border-dashed border-border text-muted-foreground"
                        : "border-[var(--ting-control-border,var(--border))] bg-[var(--ting-control,transparent)] text-foreground/75",
                    )}
                  >
                    <StatusIcon status={t.status} className="size-3" />
                    {t.label}
                  </button>
                ))}
            </li>
          ))}
        </ol>
      </Card>
    </section>
  );
}

function SideCard({ spec, source, input }: { spec: SpecData; source: string | null; input: Key }) {
  const navigate = useBbNavigate();
  const { data: log } = experimental_useRpcQuery({ enabled: spec.location.kind !== "ting", contract: rpcContract, method: "grillingLog", input });
  const { withDocs, setWithDocs, skill } = useGrillMode();
  const grill = experimental_useRpcMutation({ contract: rpcContract, method: "grillAgain" });
  const stale = staleTickets(spec.editedAt, spec.tickets);
  const where = spec.location.kind === "ting" ? "Ting · " + spec.label : spec.location.kind === "github" ? `${source ? `${source.split("/").pop()} ` : ""}${spec.label.replace(/^spec /, "")}` : spec.location.path;
  return (
    <aside className="flex w-70 shrink-0 flex-col gap-3 max-md:w-full">
      <Card label="About this spec">
        <SideRow label="Source">
          <span className="truncate font-mono text-[11.5px]" title={where}>
            {where}
          </span>
        </SideRow>
        {log ? (
          <SideRow label="Grilling" divider>
            <button onClick={() => navigate.toThread(log.threadId)} className="hover:underline">
              {log.entries.length} {log.entries.length === 1 ? "question" : "questions"}
            </button>
          </SideRow>
        ) : null}
      </Card>
      {stale > 0 && spec.editedAt ? (
        <div role="status" className="flex gap-2.5 rounded-xl border border-warning/25 bg-warning/[0.07] px-3.5 py-3">
          <WarningGlyph />
          <div className="flex flex-col gap-0.5">
            <span className="text-[12.5px] leading-4 font-medium text-warning">Spec changed after tickets</span>
            <span className="text-xs leading-4.25 text-warning/70">
              Edited {ago(spec.editedAt)} · {stale} {stale === 1 ? "ticket" : "tickets"} may be stale
            </span>
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {canPlan(spec) ? <DocsToggle withDocs={withDocs} onChange={setWithDocs} /> : null}
        {canPlan(spec) ? (
          <Button
            variant="secondary"
            className="h-8.5 flex-1 justify-center text-[12.5px] font-medium"
            disabled={grill.isPending}
            onClick={() =>
              grill
                .mutate({ ...input, skill })
                .then(({ threadId }) => navigate.toThread(threadId))
                .catch(() => undefined)
            }
          >
            <RegrillGlyph />
            Grill again
          </Button>
        ) : null}
        <LocationButton location={spec.location} className="h-8.5 flex-1 justify-center text-[12.5px] font-medium" />
      </div>
      {grill.error ? (
        <p role="alert" className="text-xs text-destructive">
          {grill.error.message}
        </p>
      ) : null}
    </aside>
  );
}

function SideRow({ label, divider, children }: { label: string; divider?: boolean; children: ReactNode }) {
  return (
    <div className={cn("flex h-11 items-center justify-between gap-3 px-4", divider && "border-t border-border-hairline")}>
      <span className="shrink-0 text-[12.5px] text-muted-foreground">{label}</span>
      <span className="flex min-w-0 text-[12.5px] text-foreground/85">{children}</span>
    </div>
  );
}

/** The Grilling log tab: the New idea thread's questions and the answers given. */
export function GrillingLogTab({ input }: { input: Key }) {
  const navigate = useBbNavigate();
  const { data, error, isLoading } = experimental_useRpcQuery({ contract: rpcContract, method: "grillingLog", input });
  if (isLoading) return <p className="text-sm text-muted-foreground">Loading the grilling…</p>;
  if (error) return <p className="text-sm text-destructive">{error.message}</p>;
  if (!data) return <p className="text-sm text-muted-foreground">No grilling log: this spec wasn't made from New idea.</p>;
  return (
    <div className="flex max-w-165 flex-col gap-4 pt-2">
      <div className="flex flex-col gap-1">
        <SectionLabel>Idea · {ago(data.createdAt)}</SectionLabel>
        <p className="text-sm leading-5.5 whitespace-pre-wrap text-foreground/80">{data.idea}</p>
      </div>
      <p className="text-xs text-muted-foreground">
        {data.entries.length} {data.entries.length === 1 ? "question" : "questions"} ·{" "}
        <button onClick={() => navigate.toThread(data.threadId)} className="text-foreground/80 underline underline-offset-2">
          Open the thread
        </button>
      </p>
      {data.entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">The thread asked no questions.</p>
      ) : (
        <ol className="flex flex-col gap-3">
          {data.entries.map((e, i) => (
            <li key={i}>
              <Card label={`Question ${i + 1}`} className="gap-2.5 px-4 py-3.5">
                <div className="flex gap-3">
                  <span className="w-5 shrink-0 font-mono text-xs leading-6 text-muted-foreground">{i + 1}</span>
                  <Markdown content={e.question} className={cn(prose, "min-w-0 flex-1 text-sm leading-5.5 text-foreground/85")} />
                </div>
                <div className="ml-8 border-l-2 border-border pl-3">
                  {e.answer === null ? (
                    <span className="text-sm text-muted-foreground italic">Not answered</span>
                  ) : (
                    <Markdown content={e.answer} className={cn(prose, "text-sm leading-5.5")} />
                  )}
                </div>
              </Card>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function WarningGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden className="mt-px shrink-0 text-warning">
      <path d="M8 2.2l6.2 11a.8.8 0 0 1-.7 1.2H2.5a.8.8 0 0 1-.7-1.2z" fill="currentColor" fillOpacity="0.14" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M8 6.5v3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="8" cy="11.6" r="0.85" fill="currentColor" />
    </svg>
  );
}
