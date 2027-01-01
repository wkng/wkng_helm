// The row under the header of a thread that ran /to-spec: spec → tickets → build, and the one next step.
// A thread that plans, builds or reviews for Ting gets its number, its state and the way back.
// Layout follows the Paper design "B9 · Stage row · Buildable".
import { UrlLink, experimental_useRpcMutation, experimental_useRpcQuery, useBbNavigate, type ExperimentalThreadHeaderRowProps } from "@get-bb/plugin-sdk/app";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { buildSummary, type Draft } from "../drafts";
import { rpcContract, type WorkerRow } from "../rpc";
import { sharedPath } from "./shared";
import type { linkedPlanShape } from "../backlog";
import { PANEL_PATH, routePath } from "./route";
import { Button, TingRoot, accentText, buttonClass } from "./ui";

type Mark = "done" | "running" | "next" | "todo";
const STAGES = ["Spec", "Tickets", "Build"] as const;

/** Each stage's mark: the stage at work runs, the one waiting on you is next, earlier ones are done. */
function marks(d: Draft, buildDone: boolean): Mark[] {
  const at = d.stage === "grilling" ? 0 : STAGES.findIndex((s) => s.toLowerCase() === d.stage);
  const current: Mark = d.stage === "build" ? (buildDone ? "done" : "running") : d.running ? "running" : "next";
  return STAGES.map((_, i) => (i < at ? "done" : i === at ? current : "todo"));
}

function StageMark({ mark }: { mark: Mark }) {
  const svg = (className: string, children: ReactNode) => (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden className={cn("shrink-0", className)}>
      {children}
    </svg>
  );
  switch (mark) {
    case "done":
      return svg(
        "text-success",
        <>
          <circle cx="8" cy="8" r="7" fill="currentColor" />
          <path d="M5 8.2l2 2 4-4.2" fill="none" stroke="var(--background)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </>,
      );
    case "running":
      return svg(
        cn(accentText, "motion-safe:animate-spin"),
        <>
          <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="1.8" />
          <path d="M8 1.75a6.25 6.25 0 0 1 6.25 6.25" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </>,
      );
    case "next":
      return svg("text-muted-foreground", <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.6" />);
    case "todo":
      return svg("text-[var(--ting-control-border,var(--border))]", <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.6" />);
  }
}

const labelTone: Record<Mark, string> = {
  done: "text-foreground/75",
  running: cn("font-medium", accentText),
  next: "font-medium text-foreground/90",
  todo: "text-subtle-foreground",
};

export function DraftRow({ threadId, projectId }: ExperimentalThreadHeaderRowProps) {
  const { data } = experimental_useRpcQuery({ contract: rpcContract, method: "draft", input: { threadId } });
  if (!data) return null;
  if ("worker" in data) return <WorkerLink project={projectId} row={data.worker} />;
  return "shared" in data
    ? <SharedSteps key={threadId} threadId={threadId} project={projectId} plan={data.shared} />
    : <TrackerSteps threadId={threadId} d={data} />;
}

const linkRow = "flex h-11 items-center gap-2 border-b border-border bg-[var(--ting-stage-row,color-mix(in_oklab,var(--muted)_40%,transparent))] pr-3.5 pl-4";

function OpenInTing({ path }: { path: string }) {
  const navigate = useBbNavigate();
  return <Button size="sm" variant="secondary" onClick={() => navigate.toPluginPanel(PANEL_PATH, { subPath: path })}>Open in Ting</Button>;
}

/** A builder's or reviewer's thread. */
function WorkerLink({ project, row }: { project: string; row: WorkerRow }) {
  const ticket = row.ticket === null ? null : `T-${row.ticket}`;
  return (
    <TingRoot className={linkRow}>
      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={row.line}>{ticket ?? `S-${row.spec}`} · {row.line}</span>
      <OpenInTing path={[sharedPath(project, String(row.spec), ticket), ...(row.review ? ["review"] : [])].join("/")} />
    </TingRoot>
  );
}

function SharedSteps({ threadId, project, plan }: {
  threadId: string; project: string; plan: ReturnType<typeof linkedPlanShape.parse> & { idle: boolean };
}) {
  const action = experimental_useRpcMutation({ contract: rpcContract, method: "planStep" });
  const send = (step: "to-spec" | "to-tickets") =>
    action.mutate({ threadId, step, id: plan.id, revision: plan.revision }).catch(() => undefined);
  return (
    <TingRoot className={linkRow}>
      <span className="text-xs text-muted-foreground">S-{plan.id}</span>
      {plan.total > 0 && <span className="text-xs text-muted-foreground">{plan.completed} of {plan.total} done</span>}
      <span className="flex-1" />
      {action.error ? <span className="truncate text-xs text-destructive">{action.error.message}</span> : null}
      {plan.idle && plan.next ? <>
        <Button size="sm" variant="secondary" disabled={action.isPending} onClick={() => plan.next && send(plan.next)}>
          {plan.next === "to-spec" ? "Write spec" : "Make tickets"}
        </Button>
      </> : null}
      <OpenInTing path={sharedPath(project, String(plan.id))} />
    </TingRoot>
  );
}

function TrackerSteps({ threadId, d }: { threadId: string; d: Draft }) {
  const navigate = useBbNavigate();
  const specInput = { project: d?.project ?? "", spec: d?.markdown?.slug ?? String(d?.spec ?? "") };
  const published = d?.markdown ? d.stage === "build" : d?.spec != null;
  const { data: spec, refetch: refetchSpec } = experimental_useRpcQuery({ contract: rpcContract, method: "spec", input: specInput, enabled: published });
  // The board is only re-read when a run starts or ends, so a PR merged on GitHub would never show:
  // while Build runs, the counts are read again every 30 s.
  const building = d?.stage === "build" && !(spec && buildSummary(spec.tickets).done);
  useEffect(() => {
    if (!building) return;
    const every = setInterval(() => void refetchSpec(), 30_000);
    return () => clearInterval(every);
  }, [building, refetchSpec]);
  const advance = experimental_useRpcMutation({ contract: rpcContract, method: "advanceDraft" });
  const stop = experimental_useRpcMutation({ contract: rpcContract, method: "stopSpec" });
  const drop = experimental_useRpcMutation({ contract: rpcContract, method: "dropSpec" });
  const retry = experimental_useRpcMutation({ contract: rpcContract, method: "retryPlan" });
  const [confirmDrop, setConfirmDrop] = useState(false);
  if (!d) return null;

  const build = spec && d.stage === "build" ? buildSummary(spec.tickets) : null;
  const stageMarks = marks(d, build?.done ?? false);
  const step = () => advance.mutate({ threadId }).catch(() => undefined);
  const openInTing = () => navigate.toPluginPanel(PANEL_PATH, { subPath: routePath({ ...specInput, ticket: null }) });

  return (
    <TingRoot className={linkRow}>
      {STAGES.map((label, i) => (
        <Fragment key={label}>
          {i > 0 && <span aria-hidden className="h-px w-3.5 shrink-0 bg-[var(--ting-control-border,var(--border))]" />}
          <span className="flex items-center gap-1.5">
            <StageMark mark={stageMarks[i]!} />
            <span className={cn("text-[12.5px] leading-4", labelTone[stageMarks[i]!])}>
              {label}
              <span className="sr-only"> {stageMarks[i]}</span>
            </span>
          </span>
        </Fragment>
      ))}
      <span className="flex-1" />
      {advance.error ? <span className="truncate text-xs text-destructive">{advance.error.message}</span> : null}
      {d.markdown ? (
        <>
          {(stop.error || drop.error || retry.error) ? <span className="truncate text-xs text-destructive">{(stop.error ?? drop.error ?? retry.error)?.message}</span> : null}
          {d.markdown.error ? (
            <>
              <span className="truncate text-xs text-destructive" title={d.markdown.error}>{d.markdown.error}</span>
              <Button variant="secondary" size="sm" disabled={retry.isPending} onClick={() => retry.mutate({ threadId }).catch(() => undefined)}>Retry push</Button>
            </>
          ) : null}
          {!confirmDrop && <Button variant="ghost" size="sm" disabled={stop.isPending} onClick={() => stop.mutate({ threadId }).catch(() => undefined)}>Stop spec</Button>}
          {confirmDrop ? (
            <>
              <span className="text-xs">Delete worktree and close draft PR?</span>
              <Button variant="ghost" size="sm" onClick={() => setConfirmDrop(false)}>Cancel</Button>
              <Button variant="secondary" size="sm" disabled={drop.isPending} onClick={() => drop.mutate({ threadId }).catch(() => undefined)}>Confirm drop</Button>
            </>
          ) : <Button variant="ghost" size="sm" onClick={() => setConfirmDrop(true)}>Drop spec</Button>}
        </>
      ) : null}
      {confirmDrop || d.markdown?.error ? null : d.running ? (
        <span className="text-xs text-muted-foreground">Writing…</span>
      ) : d.stage === "grilling" ? (
        <Button variant="primary" size="sm" onClick={step} disabled={advance.isPending}>
          Write spec
        </Button>
      ) : d.stage === "tickets" ? (
        <span className="flex items-center gap-1.5">
          {spec?.location.kind === "github" && (
            <UrlLink href={spec.location.url} className={buttonClass({ variant: "ghost", size: "sm" }, "text-muted-foreground")}>
              Read spec
            </UrlLink>
          )}
          <Button variant="primary" size="sm" onClick={step} disabled={advance.isPending}>
            <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden className="shrink-0 text-[var(--ting-accent-strong,currentColor)]">
              <path d="M3.5 2.4v7.2a.6.6 0 0 0 .9.5l5.6-3.6a.6.6 0 0 0 0-1L4.4 1.9a.6.6 0 0 0-.9.5z" fill="currentColor" />
            </svg>
            Make tickets
          </Button>
        </span>
      ) : d.stage === "build" ? (
        <span className="flex items-center gap-2.5">
          {build ? (
            <span className="text-xs whitespace-pre text-muted-foreground">
              {build.running} running · <span className={cn("font-medium", accentText)}>{build.merged}</span> of {build.total} {d.markdown ? "resolved" : "merged"}
            </span>
          ) : null}
          <Button variant="secondary" size="sm" onClick={openInTing}>
            Open in Ting
            <svg width="10" height="10" viewBox="0 0 12 12" aria-hidden className="shrink-0 text-muted-foreground">
              <path d="M4.5 2.5L8 6l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </Button>
        </span>
      ) : null}
    </TingRoot>
  );
}
