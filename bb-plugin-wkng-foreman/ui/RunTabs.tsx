import { Markdown, experimental_useRpcMutation, experimental_useRpcQuery, useBbNavigate, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { PullRequest } from "../board";
import { rpcContract } from "../rpc";
import { elapsed, isActive, reviewSummary, runSteps, type Run, type StepState } from "./run";
import { Button, Card, SectionLabel, accentText } from "./ui";

// The ticket panel's Run and Review tabs, laid out as the Paper designs "B6 · Running
// ticket" and "B5 · Failed review", in bb's own colours.

type Key = { project: string; spec: string; ticket: string };
type RunData = PluginRpcResult<(typeof rpcContract)["run"]>;

// Mirrors foreman.ts MAX_REVIEW_ROUNDS; the page shows it, the server enforces it.
const MAX_ROUNDS = 2;


export function useRun(input: Key) {
  return experimental_useRpcQuery({ contract: rpcContract, method: "run", input });
}

export function RunTab({ input, canImplement }: { input: Key; canImplement: boolean }) {
  const { data, error, isLoading } = useRun(input);
  const navigate = useBbNavigate();
  const stop = experimental_useRpcMutation({ contract: rpcContract, method: "stopRun" });
  if (isLoading) return <Body>Loading run…</Body>;
  if (error) return <Body tone="error">{error.message}</Body>;
  const r = data?.record;
  if (!data || !r) {
    return (
      <Shell footer={canImplement ? <ImplementButton input={input} /> : null}>
        <p className="text-[13px] text-muted-foreground">The foreman hasn't run this ticket.{canImplement ? "" : " It runs tickets that are ready: labelled afk with nothing open blocking them."}</p>
      </Shell>
    );
  }
  const steps = runSteps(r, { implementer: data.implementerReasoning, reviewer: data.reviewerReasoning }, MAX_ROUNDS);
  return (
    <Shell
      footer={
        <>
          {r.implementer && (
            <Button variant="primary" onClick={() => navigate.toThread(r.implementer!.threadId)}>
              Open implementer thread
            </Button>
          )}
          {isActive(r) && (
            <Button variant="secondary" onClick={() => stop.mutate(input).catch(() => undefined)} disabled={stop.isPending}>
              {r.phase === "queued" ? "Remove from queue" : "Stop run"}
            </Button>
          )}
          {!isActive(r) && canImplement && <ImplementButton input={input} />}
        </>
      }
      error={stop.error?.message}
    >
      <div className="flex flex-col">
        {steps.map((s) => (
          <div key={s.label} className="flex items-center gap-2.5 py-1.75">
            <StepIcon state={s.state} />
            <span className={cn("flex-none text-[13px] leading-4", s.state === "active" ? "font-medium text-foreground" : s.state === "todo" ? "text-muted-foreground" : "text-foreground/80")}>
              {s.label}
            </span>
            {s.aside && (
              <span title={s.aside} className={cn("ml-auto min-w-0 truncate text-[11px] text-muted-foreground", s.label.startsWith("Worktree") && "font-mono")}>
                {s.aside}
              </span>
            )}
          </div>
        ))}
      </div>
      {r.interrupted && <p className="text-[13px] text-muted-foreground">{reviewSummary(r, MAX_ROUNDS, null)?.text}</p>}
      {data.live && <Live live={data.live} />}
    </Shell>
  );
}

function Live({ live }: { live: NonNullable<RunData["live"]> }) {
  return (
    <>
      <section className="flex flex-col gap-1.5">
        <SectionLabel>Latest from the implementer</SectionLabel>
        <Card className="gap-1.25 bg-background px-3 py-2.5">
          {live.latest.length === 0 ? (
            <span className="font-mono text-[11px] leading-4 text-muted-foreground">Nothing yet.</span>
          ) : (
            live.latest.map((line, i) => (
              <span key={i} className={cn("font-mono text-[11px] leading-4 break-words", i === live.latest.length - 1 ? "text-foreground" : "text-muted-foreground")}>
                {line}
              </span>
            ))
          )}
        </Card>
      </section>
      <section className="flex flex-col gap-1.5">
        <SectionLabel>Files touched so far · {live.files.length}</SectionLabel>
        {live.files.map((f) => (
          <span key={f.path} className="font-mono text-xs leading-4 text-foreground/80">
            {f.path} {f.additions > 0 && <span className="text-success">+{f.additions}</span>} {f.deletions > 0 && <span className="text-destructive">−{f.deletions}</span>}
          </span>
        ))}
      </section>
    </>
  );
}

export function ReviewTab({ input, pr, canRetry, onClose }: { input: Key; pr: PullRequest | null; canRetry: boolean; onClose: () => void }) {
  const { data, error, isLoading } = useRun(input);
  const navigate = useBbNavigate();
  const retry = experimental_useRpcMutation({ contract: rpcContract, method: "retry" });
  const [notes, setNotes] = useState("");
  if (isLoading) return <Body>Loading review…</Body>;
  if (error) return <Body tone="error">{error.message}</Body>;
  const r = data?.record ?? null;
  const summary = r ? reviewSummary(r, MAX_ROUNDS, pr) : null;
  const retryable = canRetry && !isActive(r);
  return (
    <Shell
      footer={
        <>
          {retryable && (
            <Button
              variant="primary"
              onClick={() =>
                retry
                  .mutate({ ...input, notes })
                  .then(() => setNotes(""))
                  .catch(() => undefined)
              }
              disabled={retry.isPending}
            >
              {notes.trim() ? "Retry with notes" : "Retry"}
            </Button>
          )}
          {r?.implementer && (
            <Button variant="secondary" onClick={() => navigate.toThread(r.implementer!.threadId)}>
              Take over in thread
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        </>
      }
      error={retry.error?.message}
    >
      {summary && (
        <p className={cn("text-[13px] leading-4.75", summary.tone === "fail" ? "text-destructive" : summary.tone === "pass" ? "text-success" : "text-muted-foreground")}>{summary.text}</p>
      )}
      {!r || r.rounds.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">{r && isActive(r) ? "No review yet: the implementer is still working." : "No reviews yet."}</p>
      ) : (
        <>
          {r.rounds.map((round) => (
            <Card key={round.round} className="gap-1.5 px-3.5 py-3">
              <div className="flex items-center gap-2">
                <span className="text-xs leading-4 font-semibold">Round {round.round}</span>
                <Verdict pass={round.pass} />
                <span className="flex-1" />
                <span className="text-[11px] text-muted-foreground">
                  {round.files} file{round.files === 1 ? "" : "s"} · {elapsed(round.startedAt, round.finishedAt ? Date.parse(round.finishedAt) : undefined)}
                </span>
              </div>
              {round.findings?.trim() ? (
                <Markdown content={round.findings} className="text-[13px] leading-4.75 text-foreground/80" />
              ) : (
                round.pass !== null && <p className="text-[13px] text-muted-foreground">No findings.</p>
              )}
            </Card>
          ))}
        </>
      )}
      {retryable && (
        <label className="flex flex-col gap-1.5">
          <SectionLabel>Your notes for the retry</SectionLabel>
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            maxLength={4000}
            rows={3}
            placeholder="e.g. Reuse the 60s refresh from the spec list. Don't poll."
            className="min-h-18 rounded-lg border border-border bg-transparent px-3 py-2.5 text-[13px] leading-4.75 placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
          />
        </label>
      )}
    </Shell>
  );
}

export function ImplementButton({ input, className }: { input: Key; className?: string }) {
  const implement = experimental_useRpcMutation({ contract: rpcContract, method: "implement" });
  return (
    <>
      <Button
        variant="primary"
        onClick={() => implement.mutate({ project: input.project, spec: input.spec, tickets: [input.ticket] }).catch(() => undefined)}
        disabled={implement.isPending}
        className={className}
      >
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className="shrink-0">
          <path d="M3.5 2.4v7.2a.6.6 0 0 0 .9.5l5.6-3.6a.6.6 0 0 0 0-1L4.4 1.9a.6.6 0 0 0-.9.5z" fill="currentColor" />
        </svg>
        Implement
      </Button>
      {implement.error && <span className="self-center text-xs text-destructive">{implement.error.message}</span>}
    </>
  );
}

function Verdict({ pass }: { pass: boolean | null }) {
  if (pass === null) return <span className="rounded-sm bg-muted px-1.5 py-px text-[11px] leading-3.5 text-muted-foreground">reviewing</span>;
  return (
    <span className={cn("rounded-sm px-1.5 py-px text-[11px] leading-3.5", pass ? "bg-success/12 text-success" : "bg-destructive/12 text-destructive")}>
      {pass ? "PASS" : "FAIL"}
    </span>
  );
}

function StepIcon({ state }: { state: StepState }) {
  if (state === "done") return <span className="size-3.5 shrink-0 rounded-full bg-success" aria-label="done" />;
  if (state === "failed") return <span className="size-3.5 shrink-0 rounded-full bg-destructive" aria-label="failed" />;
  if (state === "active") return <span className={cn("size-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-r-transparent", accentText)} aria-label="working" />;
  return <span className="size-3.5 shrink-0 rounded-full border-[1.5px] border-border" aria-label="to do" />;
}

function Shell({ children, footer, error }: { children: ReactNode; footer: ReactNode; error?: string }) {
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-5 py-4">
        {children}
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
      {footer && <div className="flex flex-wrap gap-2 border-t border-border px-5 py-3.5">{footer}</div>}
    </>
  );
}

function Body({ children, tone }: { children: ReactNode; tone?: "error" }) {
  return <p className={cn("px-5 py-4 text-sm", tone === "error" ? "text-destructive" : "text-muted-foreground")}>{children}</p>;
}
