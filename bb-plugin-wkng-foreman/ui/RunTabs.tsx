import { Markdown, experimental_useRpcMutation, experimental_useRpcQuery, useBbNavigate, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { PullRequest } from "../board";
import { rpcContract } from "../rpc";
import { latestLines } from "../run-record";
import { elapsed, isActive, liveCommand, reviewSummary, runSteps, type Run, type StepState } from "./run";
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
              <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden className="shrink-0">
                <path d="M2.5 4.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H7l-3 2.5v-2.5h0a1.5 1.5 0 0 1-1.5-1.5z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
              </svg>
              Open implementer thread
            </Button>
          )}
          <span className="flex-1" />
          {isActive(r) && (
            <Button variant="secondary" onClick={() => stop.mutate(input).catch(() => undefined)} disabled={stop.isPending}>
              <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden className="shrink-0 text-destructive">
                <rect x="2.5" y="2.5" width="7" height="7" rx="1.5" fill="currentColor" />
              </svg>
              {r.phase === "queued" ? "Remove from queue" : "Stop run"}
            </Button>
          )}
          {!isActive(r) && canImplement && <ImplementButton input={input} />}
        </>
      }
      error={stop.error?.message}
    >
      <Card label="Run steps">
        {steps.map((s, i) => (
          <div
            key={s.label}
            aria-current={s.state === "active" ? "step" : undefined}
            className={cn(
              "flex h-11.5 shrink-0 items-center gap-3 px-4",
              i > 0 && "border-t border-border-hairline",
              s.state === "active" && "bg-[var(--foreman-accent-surface,var(--accent))] shadow-[inset_2px_0_0_var(--foreman-accent,var(--foreground))]",
            )}
          >
            <StepIcon state={s.state} />
            <span className={cn("min-w-0 flex-1 truncate text-[13.5px] leading-4", s.state === "active" ? "font-medium text-foreground" : s.state === "todo" ? "text-muted-foreground" : "text-foreground/80")}>
              {s.label}
            </span>
            {s.aside && (
              <span title={s.aside} className={cn("shrink-0 text-xs leading-3.5", s.state === "active" ? cn("font-medium", accentText) : "text-muted-foreground", i === 0 && "font-mono")}>
                {s.aside}
              </span>
            )}
          </div>
        ))}
      </Card>
      {r.interrupted && <p className="text-[13px] text-muted-foreground">{reviewSummary(r, MAX_ROUNDS, null)?.title}</p>}
      {data.live && <Live run={r} live={data.live} />}
    </Shell>
  );
}

function Live({ run, live }: { run: Run; live: NonNullable<RunData["live"]> }) {
  const lines = latestLines(run.latest);
  const command = liveCommand(run);
  return (
    <>
      <section className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between">
          <SectionLabel>Latest from the implementer</SectionLabel>
          <span className="flex items-center gap-1.5 text-[11.5px] leading-3.5 text-muted-foreground">
            <span className="size-1.5 shrink-0 rounded-full bg-[var(--foreman-accent,var(--foreground))]" aria-hidden />
            Live
          </span>
        </div>
        <div aria-live="polite" className="flex flex-col gap-1.75 rounded-lg border border-border bg-background px-4 py-3.5 shadow-[inset_0_1px_3px_#00000080]">
          {lines.length === 0 && !command && <span className="font-mono text-xs leading-4 text-muted-foreground">Nothing yet.</span>}
          {lines.map((line, i) => (
            <span key={i} className="font-mono text-xs leading-4 break-words text-muted-foreground">
              <StepMark line={line} />
            </span>
          ))}
          {command && <span className="font-mono text-xs leading-4 break-words text-foreground">› {command}</span>}
        </div>
      </section>
      <section className="flex flex-col gap-2.5">
        <SectionLabel>Files touched so far · {live.files.length}</SectionLabel>
        {live.files.length > 0 && (
          <Card label="Files touched so far">
            {live.files.map((f, i) => {
              const cut = f.path.lastIndexOf("/") + 1;
              return (
                <div key={f.path} className={cn("flex h-9.5 shrink-0 items-center gap-2.5 px-3.5", i > 0 && "border-t border-border-hairline")}>
                  <span title={f.path} className="min-w-0 flex-1 truncate font-mono text-xs leading-4 text-foreground/90">
                    <span className="text-muted-foreground">{f.path.slice(0, cut)}</span>
                    {f.path.slice(cut)}
                  </span>
                  <span className="shrink-0 font-mono text-[11.5px] leading-3.5">
                    {f.additions > 0 && <span className="text-success">+{f.additions}</span>} {f.deletions > 0 && <span className="text-destructive">−{f.deletions}</span>}
                  </span>
                </div>
              );
            })}
          </Card>
        )}
      </section>
    </>
  );
}

/** A finished test command's "✓ …" / "✗ …" line, with its mark in green or red. */
function StepMark({ line }: { line: string }) {
  const mark = line[0];
  if (mark !== "✓" && mark !== "✗") return <>{line}</>;
  return (
    <>
      <span className={mark === "✓" ? "text-success" : "text-destructive"}>{mark}</span>
      {line.slice(1)}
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
      className="gap-5 px-7 py-5"
      footerClassName="items-center py-4 pr-5 pl-7"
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
              <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden className="shrink-0 text-[var(--foreman-accent-strong,currentColor)]">
                <g fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M2.5 8a5.5 5.5 0 0 1 9.6-3.7M13.5 8a5.5 5.5 0 0 1-9.6 3.7" />
                  <path d="M12.5 1.8v2.8H9.7M3.5 14.2v-2.8h2.8" />
                </g>
              </svg>
              Retry with notes
            </Button>
          )}
          {r?.implementer && (
            <Button variant="secondary" onClick={() => navigate.toThread(r.implementer!.threadId)}>
              <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden className="shrink-0 text-muted-foreground">
                <path d="M2.5 4.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H7l-3 2.5v-2.5h0a1.5 1.5 0 0 1-1.5-1.5z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
              </svg>
              Take over in thread
            </Button>
          )}
          <span className="flex-1" />
          <button type="button" onClick={onClose} className="rounded-md px-2.5 py-2 text-[13px] leading-4 font-medium text-foreground/70 hover:bg-accent hover:text-foreground">
            Close
          </button>
        </>
      }
      error={retry.error?.message}
    >
      {summary &&
        (summary.tone === "fail" ? (
          <div role="status" className="flex gap-3 rounded-lg border border-destructive/22 bg-destructive/7 px-4 py-3.5">
            <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden className="shrink-0 text-destructive">
              <circle cx="8" cy="8" r="6.25" fill="currentColor" fillOpacity="0.14" stroke="currentColor" strokeWidth="1.3" />
              <path d="M8 4.75v3.75" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              <circle cx="8" cy="11" r="0.9" fill="currentColor" />
            </svg>
            <div className="flex min-w-0 flex-col gap-0.75">
              <p className="text-[13.5px] leading-4 font-semibold text-destructive">{summary.title}</p>
              <p className="text-[13px] leading-4.75 text-foreground/65">
                Nothing was pushed. The issue is labelled <span className="font-mono text-xs text-foreground/80">needs&#8209;human</span>.
              </p>
            </div>
          </div>
        ) : (
          <p className={cn("text-[13px] leading-4.75", summary.tone === "pass" ? "text-success" : "text-muted-foreground")}>{summary.title}</p>
        ))}
      {!r || r.rounds.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">{r && isActive(r) ? "No review yet: the implementer is still working." : "No reviews yet."}</p>
      ) : (
        <section className="flex flex-col gap-2.5">
          <SectionLabel>Reviewer rounds</SectionLabel>
          <Card label="Reviewer rounds">
            {r.rounds.map((round, i) => (
              <div key={round.round} className={cn("flex gap-3 px-4 py-3.5", i > 0 && "border-t border-border-hairline")}>
                <span className="shrink-0 pt-px">
                  <VerdictIcon pass={round.pass} />
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-1.25">
                  <div className="flex items-center gap-2">
                    <span className="text-[13px] leading-4 font-semibold text-foreground">Round {round.round}</span>
                    <Verdict pass={round.pass} />
                    <span className="flex-1" />
                    <span className="text-[11.5px] leading-3.5 text-muted-foreground">
                      {round.files} file{round.files === 1 ? "" : "s"} · {elapsed(round.startedAt, round.finishedAt ? Date.parse(round.finishedAt) : undefined)}
                    </span>
                  </div>
                  {round.findings?.trim() ? (
                    <Markdown content={round.findings} className="text-[13.5px] leading-5.25 text-foreground/75" />
                  ) : (
                    round.pass !== null && <p className="text-[13.5px] leading-5.25 text-muted-foreground">No findings.</p>
                  )}
                </div>
              </div>
            ))}
          </Card>
        </section>
      )}
      {retryable && (
        <label className="flex flex-col gap-2.5">
          <span className="flex items-center justify-between">
            <SectionLabel>Your notes for the retry</SectionLabel>
            <span className="text-[11.5px] leading-3.5 text-subtle-foreground">Sent with the next run</span>
          </span>
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            maxLength={4000}
            rows={3}
            placeholder="e.g. Reuse the 60s refresh from the spec list. Don't poll."
            className="min-h-24 rounded-lg border border-input bg-background px-3.5 py-3 text-[13.5px] leading-5.25 shadow-[inset_0_1px_2px_#00000066] placeholder:text-subtle-foreground focus-visible:shadow-[inset_0_1px_2px_#00000066,0_0_0_3px_color-mix(in_oklab,var(--foreman-accent,var(--ring))_8%,transparent)] focus-visible:outline-none"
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
  if (pass === null) return <span className={cn("text-[11.5px] leading-3.5 font-medium", accentText)}>Reviewing</span>;
  return <span className={cn("text-[11.5px] leading-3.5 font-medium", pass ? "text-success" : "text-destructive")}>{pass ? "Pass" : "Fail"}</span>;
}

/** A review round's 16px mark: a cross for fail, a tick for pass, a spinner while it runs. */
function VerdictIcon({ pass }: { pass: boolean | null }) {
  if (pass === null) return <StepIcon state="active" />;
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" role="img" aria-label={pass ? "pass" : "fail"} className={cn("shrink-0", pass ? "text-success" : "text-destructive")}>
      <circle cx="8" cy="8" r="6.25" fill="currentColor" fillOpacity="0.14" stroke="currentColor" strokeWidth="1.4" />
      <path d={pass ? "M5.3 8.2l1.8 1.8 3.6-3.8" : "M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2"} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function StepIcon({ state }: { state: StepState }) {
  if (state === "done") return <span className="size-3.5 shrink-0 rounded-full bg-success" aria-label="done" />;
  if (state === "failed") return <span className="size-3.5 shrink-0 rounded-full bg-destructive" aria-label="failed" />;
  if (state === "active") return <span className={cn("size-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-r-transparent", accentText)} aria-label="working" />;
  return <span className="size-3.5 shrink-0 rounded-full border-[1.5px] border-border" aria-label="to do" />;
}

function Shell({ children, footer, error, className, footerClassName }: { children: ReactNode; footer: ReactNode; error?: string; className?: string; footerClassName?: string }) {
  return (
    <>
      <div className={cn("flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-5 py-4", className)}>
        {children}
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
      {footer && <div className={cn("flex flex-wrap gap-2 border-t border-border px-5 py-3.5", footerClassName)}>{footer}</div>}
    </>
  );
}

function Body({ children, tone }: { children: ReactNode; tone?: "error" }) {
  return <p className={cn("px-5 py-4 text-sm", tone === "error" ? "text-destructive" : "text-muted-foreground")}>{children}</p>;
}
