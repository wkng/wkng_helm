import { Markdown, UrlLink, experimental_FileLink as FileLink, experimental_Icon as Icon, experimental_useRpcQuery, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { rpcContract } from "../rpc";
import { CodeView } from "./CodeView";
import { statusTone, statusText } from "./status";

type Detail = PluginRpcResult<(typeof rpcContract)["ticket"]>;
export type Ref = Detail["blockedBy"][number];

export type PanelTab = "details" | "code";

export function TicketPanel({
  input,
  tab,
  onTab,
  onOpen,
  onClose,
}: {
  input: { project: string; spec: string; ticket: string };
  tab: PanelTab;
  onTab: (tab: PanelTab) => void;
  onOpen: (ref: Ref) => void;
  onClose: () => void;
}) {
  const { data, error, isLoading } = experimental_useRpcQuery({ contract: rpcContract, method: "ticket", input });
  const label = data?.label ?? input.ticket;

  return (
    <aside
      aria-label={`Ticket ${label}`}
      className={cn("flex shrink-0 flex-col border-l border-border bg-sidebar", tab === "code" ? "w-[min(1100px,72%)]" : "w-[440px]")}
    >
      <div className="flex items-center gap-2 px-5 pt-4">
        <span className="font-mono text-xs text-muted-foreground">{label}</span>
        {data && <span className={cn("text-xs", statusTone[data.status])}>{statusText({ ...data, blockedBy: data.blockedBy.filter((b) => b.state === "open").length })}</span>}
        <span className="flex-1" />
        <button onClick={onClose} aria-label="Close ticket" className="rounded-md p-1 text-muted-foreground hover:bg-accent">
          <Icon name="X" className="size-4" />
        </button>
      </div>
      {isLoading && <p className="px-5 py-3 text-sm text-muted-foreground">Loading…</p>}
      {error && <p className="px-5 py-3 text-sm text-destructive">{error.message}</p>}
      {data && (
        <>
          <h2 className="px-5 pb-2 pt-1 text-lg font-semibold">{data.title}</h2>
          <div role="tablist" aria-label="Ticket views" className="flex gap-4 border-b border-border px-5">
            {(
              [
                ["details", "Details"],
                ["code", "Code"],
              ] as const
            ).map(([id, text]) => (
              <button
                key={id}
                role="tab"
                aria-selected={tab === id}
                onClick={() => onTab(id)}
                className={cn(
                  "-mb-px border-b-2 border-transparent pb-2 text-sm text-muted-foreground",
                  tab === id && "border-foreground font-medium text-foreground",
                )}
              >
                {text}
              </button>
            ))}
          </div>
          {tab === "code" ? (
            <CodeView input={input} />
          ) : (
            <>
              <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-4">
                {data.body.trim() ? (
                  <Markdown content={data.body} className="text-sm" />
                ) : (
                  <p className="text-sm text-muted-foreground">No description.</p>
                )}
                <dl className="grid grid-cols-[80px_1fr] gap-x-3 gap-y-1.5 text-sm">
                  {data.parent && (
                    <Row label="Spec">
                      <span>{data.parent.title}</span>
                    </Row>
                  )}
                  <Row label="Waits on">
                    <Refs refs={data.blockedBy} onOpen={onOpen} />
                  </Row>
                  <Row label="Blocks">
                    <Refs refs={data.blocking} onOpen={onOpen} />
                  </Row>
                  <Row label={data.location.kind === "github" ? "Labels" : "Status"}>
                    {data.labels.length ? data.labels.join(", ") : <span className="text-muted-foreground">none</span>}
                  </Row>
                  {data.pr && (
                    <Row label="PR">
                      <UrlLink href={data.pr.url} className="underline-offset-2 hover:underline">
                        #{data.pr.number} · {data.pr.state}
                      </UrlLink>
                    </Row>
                  )}
                </dl>
              </div>
              <div className="flex gap-2 border-t border-border px-5 py-3">
                <Location location={data.location} />
              </div>
            </>
          )}
        </>
      )}
    </aside>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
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

/** A GitHub link, or the file's path inside the project for a local tracker. */
export function Location({ location }: { location: Detail["location"] }) {
  if (location.kind === "github") {
    return (
      <UrlLink href={location.url} className="shrink-0 rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-accent">
        Open on GitHub
      </UrlLink>
    );
  }
  return (
    <FileLink
      target={{ kind: "host", hostId: location.file.hostId, path: location.file.path }}
      title={location.path}
      className="min-w-0 truncate py-1.5 font-mono text-xs text-muted-foreground hover:text-foreground hover:underline"
    >
      {location.path}
    </FileLink>
  );
}
