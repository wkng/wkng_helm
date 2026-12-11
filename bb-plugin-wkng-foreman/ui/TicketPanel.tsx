import { Markdown, UrlLink, experimental_FileLink as FileLink, experimental_useRpcQuery, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { rpcContract } from "../rpc";
import { CodeView } from "./CodeView";
import { ImplementButton, ReviewTab, RunTab } from "./RunTabs";
import { statusText } from "./status";
import { Chip, CloseGlyph, SectionLabel, Tabs, buttonClass } from "./ui";

// Layout and type follow the Paper designs "B3 · Ticket details" and "B4 · Code review", in bb's own colours.

type Detail = PluginRpcResult<(typeof rpcContract)["ticket"]>;
export type Ref = Detail["blockedBy"][number];
export type PanelTab = "details" | "code" | "review" | "run";
type Key = { project: string; spec: string; ticket: string };

export function TicketPanel({
  input,
  specLabel,
  tab: chosen,
  onTab,
  onOpen,
  onClose,
}: {
  input: Key;
  specLabel: string;
  tab: PanelTab;
  onTab: (tab: PanelTab) => void;
  onOpen: (ref: Ref) => void;
  onClose: () => void;
}) {
  const { data, error, isLoading } = experimental_useRpcQuery({ contract: rpcContract, method: "ticket", input });
  // Markdown tickets have no runs, so a Review or Run tab chosen on a GitHub ticket shows Details here.
  const tab: PanelTab = data?.location.kind === "local" && (chosen === "review" || chosen === "run") ? "details" : chosen;
  // Same input as CodeView's read, so this shares its cache rather than asking twice.
  const { data: code } = experimental_useRpcQuery({ contract: rpcContract, method: "code", input, enabled: tab === "code" });
  const label = data?.label ?? input.ticket;
  const status = data ? statusText({ ...data, waitsOn: data.blockedBy.filter((b) => b.state === "open").map((b) => b.label) }) : null;
  const chips = data && status ? [status, ...data.labels.filter((l) => l !== status && l !== data.note)] : [];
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
                {code?.source && ` · ${code.files.length}${code.truncated ? "+" : ""} files`}
                {" · "}
                <button onClick={() => onTab("details")} className="hover:text-foreground hover:underline">
                  ← back to {specLabel}
                </button>
              </>
            ) : (
              data && ` · ${data.location.kind === "github" ? "issue on GitHub" : "markdown file"}`
            )}
          </span>
          <span className="flex-1" />
          {chips.map((c) => (
            <Chip key={c}>{c}</Chip>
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
            // The foreman runs GitHub issues only, so markdown tickets have no runs to show.
            ...(data?.location.kind === "local" ? [] : ([["review", "Review"], ["run", "Run"]] as const)),
          ]}
        />
      </div>

      {isLoading && <p className="px-5 py-4 text-sm text-muted-foreground">Loading…</p>}
      {error && <p className="px-5 py-4 text-sm text-destructive">{error.message}</p>}
      {data &&
        (tab === "code" ? (
          <CodeView input={input} />
        ) : tab === "review" ? (
          <ReviewTab input={input} pr={data.pr} canRetry={data.status === "failed"} onClose={onClose} />
        ) : tab === "run" ? (
          <RunTab input={input} canImplement={data.status === "ready" && data.location.kind === "github"} />
        ) : (
          <Details data={data} input={input} onOpen={onOpen} />
        ))}
    </aside>
  );
}

function Details({ data, input, onOpen }: { data: Detail; input: Key; onOpen: (ref: Ref) => void }) {
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
        {data.body.trim() ? (
          // The tickets' own "## What to build" / "## Acceptance criteria" headings read as the design's section labels.
          <Markdown
            content={data.body}
            className="text-[13px] leading-5 text-foreground/80 [&_h1]:text-[11px] [&_h1]:font-semibold [&_h1]:tracking-[0.06em] [&_h1]:text-muted-foreground [&_h1]:uppercase [&_h2]:text-[11px] [&_h2]:font-semibold [&_h2]:tracking-[0.06em] [&_h2]:text-muted-foreground [&_h2]:uppercase [&_h3]:text-[11px] [&_h3]:font-semibold [&_h3]:tracking-[0.06em] [&_h3]:text-muted-foreground [&_h3]:uppercase"
          />
        ) : (
          <p className="text-[13px] text-muted-foreground">No description.</p>
        )}
        <section className="flex flex-col gap-1.5">
          <SectionLabel>Links</SectionLabel>
          {data.parent && <Link label="Spec">{data.parent.title}</Link>}
          <Link label="Blocks">
            <Refs refs={data.blocking} onOpen={onOpen} />
          </Link>
          <Link label="Waits on">
            <Refs refs={data.blockedBy} onOpen={onOpen} />
          </Link>
          {data.pr && (
            <Link label="PR">
              <UrlLink href={data.pr.url} className="hover:underline">
                #{data.pr.number} · {data.pr.state}
              </UrlLink>
            </Link>
          )}
        </section>
      </div>
      <div className="flex flex-wrap gap-2 border-t border-border px-5 py-3.5">
        {data.status === "ready" && data.location.kind === "github" && <ImplementButton input={input} />}
        <LocationButton location={data.location} />
      </div>
    </>
  );
}

function Link({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-2 text-[13px] leading-4">
      <span className="w-17.5 shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 text-foreground/80">{children}</span>
    </div>
  );
}

function Refs({ refs, onOpen }: { refs: Ref[]; onOpen: (ref: Ref) => void }) {
  if (refs.length === 0) return <span className="text-muted-foreground">nothing</span>;
  return (
    <span className="flex flex-wrap gap-x-2">
      {refs.map((r) => (
        <button
          key={r.id}
          onClick={() => onOpen(r)}
          title={r.title}
          className={cn("font-mono text-xs hover:underline", r.state === "closed" && "text-muted-foreground line-through")}
        >
          {r.label}
        </button>
      ))}
    </span>
  );
}

/** "Edit on GitHub", or for a markdown tracker the file itself, opened in bb. */
export function LocationButton({ location, className }: { location: Detail["location"]; className?: string }) {
  if (location.kind === "github") {
    return (
      <UrlLink href={location.url} className={buttonClass({ variant: "secondary" }, className)}>
        Edit on GitHub
      </UrlLink>
    );
  }
  return (
    <FileLink target={{ kind: "host", hostId: location.file.hostId, path: location.file.path }} title={location.path} className={buttonClass({ variant: "secondary" }, className)}>
      Open file
    </FileLink>
  );
}
