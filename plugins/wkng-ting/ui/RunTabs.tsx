import { Markdown, experimental_useRpcMutation, experimental_useRpcQuery, useBbNavigate, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { PullRequest } from "../board";
import { rpcContract } from "../rpc";
import { MAX_REVIEW_ROUNDS, latestLines } from "../run-record";
import { elapsed, isActive, liveCommand, reviewModels, reviewSummary, runSteps, usedEffort, type Run, type StepState } from "./run";
import { Button, Card, RegrillGlyph, RingGlyph, SectionLabel, accentText } from "./ui";

// The ticket panel's Run and Review tabs, laid out as the Paper designs "B6 · Running
// ticket" and "B5 · Changes requested", in bb's own colours.

type Key = { project: string; spec: string; ticket: string };
type RunData = PluginRpcResult<(typeof rpcContract)["run"]>;


export function useRun(input: Key) {
  return experimental_useRpcQuery({ contract: rpcContract, method: "run", input });
}

/** `tracker`: where the ticket lives, which decides what makes it ready. `effort` and `reviewEffort`: what the ticket or its spec names for new work, if either does. */
export function RunTab({ input, canImplement, tracker, effort, reviewEffort }: { input: Key; effort: string | null; reviewEffort: string | null; canImplement: boolean; tracker: "github" | "local" | "ting" }) {
  const { data, error, isLoading } = useRun(input);
  const navigate = useBbNavigate();
  const stop = experimental_useRpcMutation({ contract: rpcContract, method: "stopRun" });
  if (isLoading) return <Body>Loading run…</Body>;
  if (error) return <Body tone="error">{error.message}</Body>;
  const r = data?.record;
  if (!data || !r) {
    return (
      <Shell footer={canImplement ? <ImplementButton input={input} /> : null}>
        <p className="text-[13px] text-muted-foreground">Ting hasn't run this ticket.{canImplement ? "" : ` It runs tickets that are ready: ${tracker === "ting" ? "assigned to a project and marked Ready" : tracker === "github" ? "labelled afk" : "status ready-for-agent"} with nothing open blocking them.`}</p>
      </Shell>
    );
  }
  const steps = runSteps(r, { implementer: usedEffort(r, effort, data.implementerReasoning), reviewer: r.rounds.length ? data.reviewerReasoning : reviewEffort ?? data.reviewerReasoning }, MAX_REVIEW_ROUNDS);
  const models = reviewModels(r);
  return (
    <Shell
      footer={
        <>
          {r.implementer ? (
            <Button variant="primary" onClick={() => navigate.toThread(r.implementer!.threadId)}>
              <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden className="shrink-0">
                <path d="M2.5 4.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H7l-3 2.5v-2.5h0a1.5 1.5 0 0 1-1.5-1.5z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
              </svg>
              Open implementer thread
            </Button>
          ) : null}
          <span className="flex-1" />
          {isActive(r) ? (
            <Button variant="secondary" onClick={() => stop.mutate(input).catch(() => undefined)} disabled={stop.isPending}>
              <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden className="shrink-0 text-destructive">
                <rect x="2.5" y="2.5" width="7" height="7" rx="1.5" fill="currentColor" />
              </svg>
              {r.phase === "queued" ? "Remove from queue" : "Stop run"}
            </Button>
          ) : null}
          {!isActive(r) && canImplement ? <ImplementButton input={input} /> : null}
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
              s.state === "active" && "bg-[var(--ting-accent-surface,var(--accent))] shadow-[inset_2px_0_0_var(--ting-accent,var(--foreground))]",
            )}
          >
            <StepIcon state={s.state} />
            <span className={cn("min-w-0 flex-1 truncate text-[13.5px] leading-4", s.state === "active" ? "font-medium text-foreground" : s.state === "todo" ? "text-muted-foreground" : "text-foreground/80")}>
              {s.label}
            </span>
            {s.aside ? (
              <span title={s.aside} className={cn("shrink-0 text-xs leading-3.5", s.state === "active" ? cn("font-medium", accentText) : "text-muted-foreground", i === 0 && "font-mono")}>
                {s.aside}
              </span>
            ) : null}
          </div>
        ))}
      </Card>
      {models.length > 0 && <p className="text-[13px] text-muted-foreground">{models.join(" · ")}</p>}
      {r.specialists.length > 0 && <p className="text-[13px] text-muted-foreground">Specialists requested: {r.specialists.join(", ")}</p>}
      {r.interrupted ? <p className="text-[13px] text-muted-foreground">{reviewSummary(r, MAX_REVIEW_ROUNDS, null)?.title}</p> : null}
      {data.live ? <Live run={r} live={data.live} /> : null}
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
            <span className="size-1.5 shrink-0 rounded-full bg-[var(--ting-accent,var(--foreground))]" aria-hidden />
            Live
          </span>
        </div>
        <div aria-live="polite" className="flex flex-col gap-1.75 rounded-lg border border-border bg-background px-4 py-3.5 shadow-[inset_0_1px_3px_#00000080]">
          {lines.length === 0 && !command ? <span className="font-mono text-xs leading-4 text-muted-foreground">Nothing yet.</span> : null}
          {lines.map((line, i) => (
            <span key={i} className="font-mono text-xs leading-4 break-words text-muted-foreground">
              <StepMark line={line} />
            </span>
          ))}
          {command ? <span className="font-mono text-xs leading-4 break-words text-foreground">› {command}</span> : null}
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

/** `canResolve`: a failed markdown ticket, whose work may have landed some other way. */
export function ReviewTab({ input, reviewable, synced, done, pr, canRetry, canResolve, onClose }: { input: Key; /** The builder's thread can take a new review. */ reviewable?: boolean; synced?: string | null; done: boolean; pr: PullRequest | null; canRetry: boolean; canResolve: boolean; onClose: () => void }) {
  const { data, error, isLoading } = useRun(input);
  const navigate = useBbNavigate();
  const sync = experimental_useRpcMutation({ contract: rpcContract, method: "syncTicket" });
  const [message, setMessage] = useState("");
  const reReview = experimental_useRpcMutation({ contract: rpcContract, method: "reReview" });
  const retry = experimental_useRpcMutation({ contract: rpcContract, method: "retry" });
  const resolve = experimental_useRpcMutation({ contract: rpcContract, method: "markResolved" });
  const [notes, setNotes] = useState("");
  if (isLoading) return <Body>Loading review…</Body>;
  if (error) return <Body tone="error">{error.message}</Body>;
  const r = data?.record ?? null;
  const summary = synced && !isActive(r) ? {
    title: synced, tone: synced === "Approved" || synced === "Merged" ? "pass" : "quiet",
    detail: "Earlier review results are shown below.",
  } : r ? reviewSummary(r, MAX_REVIEW_ROUNDS, pr, done) : null;
  const retryable = canRetry && !isActive(r);
  return (
    <Shell
      className="gap-5 px-7 py-5"
      footerClassName="items-center py-4 pr-5 pl-7"
      footer={
        <>
          {reviewable && !done && r?.implementer && r.branch && r.baseCommit && r.rounds.length > 0 && !isActive(r) && (r.outcome?.kind !== "pass" || synced === "Awaiting re-review") && /^S-\d+$/.test(input.spec) ? (
            <Button variant="primary" title={pr ? "Review the committed changes in the existing worktree without pushing." : "Review the committed changes in the existing worktree. A pass publishes them."} disabled={reReview.isPending}
              onClick={() => reReview.mutate(input).catch(() => undefined)}>Re-review</Button>
          ) : null}
          {retryable ? (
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
              <RegrillGlyph className="text-[var(--ting-accent-strong,currentColor)]" />
              Retry with notes
            </Button>
          ) : null}
          {canResolve && !isActive(r) ? (
            <Button variant="secondary" onClick={() => resolve.mutate(input).catch(() => undefined)} disabled={resolve.isPending}>
              Mark resolved
            </Button>
          ) : null}
          {r?.implementer ? (
            <Button variant="secondary" onClick={() => navigate.toThread(r.implementer!.threadId)}>
              <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden className="shrink-0 text-muted-foreground">
                <path d="M2.5 4.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H7l-3 2.5v-2.5h0a1.5 1.5 0 0 1-1.5-1.5z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
              </svg>
              Continue in thread
            </Button>
          ) : null}
          <span className="flex-1" />
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
        </>
      }
      error={sync.error?.message ?? reReview.error?.message ?? retry.error?.message ?? resolve.error?.message}
    >
      {message ? <p role="status" className="text-xs text-muted-foreground">{message}</p> : null}
      {summary ?
        (summary.tone === "fail" || summary.tone === "findings" ? (
          <div role="status" className={cn("flex gap-3 rounded-lg border px-4 py-3.5", summary.tone === "findings" ? "border-warning/25 bg-warning/7 text-warning" : "border-destructive/22 bg-destructive/7 text-destructive")}>
            <RingGlyph mark="alert" className="size-4.5 shrink-0" />
            <div className="flex min-w-0 flex-col gap-0.75">
              <p className="text-[13.5px] leading-4 font-semibold">{summary.title}</p>
              {summary.detail ? <p className="text-[13px] leading-4.75 text-foreground/65">{summary.detail}</p> : null}
            </div>
          </div>
        ) : (
          <p className={cn("text-[13px] leading-4.75", summary.tone === "pass" ? "text-success" : "text-muted-foreground")}>{summary.title} {summary.detail ? <span className="block text-muted-foreground">{summary.detail}</span> : null}</p>
        )) : null}
      <div className="flex items-center justify-between">
        <SectionLabel>Review history</SectionLabel>
          {!done && !isActive(r) && r?.implementer && /^S-\d+$/.test(input.spec) ? (
            <Button variant="secondary" disabled={sync.isPending} onClick={() => {
              setMessage("");
              void sync.mutate({ id: Number(input.ticket.slice(2)) }).then(setMessage).catch(() => undefined);
            }}>{sync.isPending ? "Syncing…" : "Sync status"}</Button>
          ) : null}
      </div>
      {!r || r.rounds.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">{r && isActive(r) ? "No review yet: the implementer is still working." : "No reviews yet."}</p>
      ) : (
        <section className="flex flex-col gap-2.5">
          <Card label="Review history">
            {[...r.rounds].reverse().map((round, i) => (
              <details key={round.round} open={i === 0} className={cn("px-4 py-3.5", i > 0 && "border-t border-border-hairline")}>
                <summary className="flex cursor-pointer items-center gap-2">
                    <span aria-hidden className="text-muted-foreground transition-[rotate] duration-150 ease-out motion-reduce:transition-none in-open:rotate-90">›</span>
                    {(round.pass !== null || (i === 0 && r.phase === "reviewing" && isActive(r))) ? <VerdictIcon pass={round.pass} /> : null}
                    <span className="text-[13px] leading-4 font-semibold text-foreground">Round {round.round}</span>
                    {round.pass === null && (i !== 0 || !isActive(r) || r.phase !== "reviewing") ? <span className="text-xs text-muted-foreground">Interrupted</span> : <Verdict pass={round.pass} />}
                    <span className="flex-1" />
                    <span className="text-[11.5px] leading-3.5 text-muted-foreground">
                      {round.files} file{round.files === 1 ? "" : "s"} · {elapsed(round.startedAt, round.finishedAt ? Date.parse(round.finishedAt) : undefined)}
                    </span>
                </summary>
                <div className="mt-2 pl-6">
                  {round.findings?.trim() ? (
                    <Markdown content={round.findings} className="text-[13.5px] leading-5.25 text-foreground/75" />
                  ) : (
                    round.pass !== null && <p className="text-[13.5px] leading-5.25 text-muted-foreground">No findings.</p>
                  )}
                </div>
              </details>
            ))}
          </Card>
        </section>
      )}
      {retryable ? (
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
            className="min-h-24 rounded-lg border border-input bg-background px-3.5 py-3 text-[13.5px] leading-5.25 [box-shadow:var(--ting-field-shadow,none)] placeholder:text-subtle-foreground focus-visible:[box-shadow:var(--ting-field-focus-shadow,0_0_0_1px_var(--ring))] focus-visible:outline-none"
          />
        </label>
      ) : null}
    </Shell>
  );
}

export function ImplementButton({ input, className }: { input: Key; className?: string }) {
  const { data: slots } = experimental_useRpcQuery({ contract: rpcContract, method: "slots", input: null });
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
        {slots && slots.used >= slots.max ? "Queue" : "Implement"}
      </Button>
      {implement.error ? <span className="self-center text-xs text-destructive">{implement.error.message}</span> : null}
    </>
  );
}

function Verdict({ pass }: { pass: boolean | null }) {
  if (pass === null) return <span className={cn("text-[11.5px] leading-3.5 font-medium", accentText)}>Reviewing</span>;
  return <span className={cn("text-[11.5px] leading-3.5 font-medium", pass ? "text-success" : "text-warning")}>{pass ? "Approved" : "Findings"}</span>;
}

/** A review round's 16px mark: an alert for findings, a tick for pass, a spinner while it runs. Decorative: the verdict is written beside it. */
function VerdictIcon({ pass }: { pass: boolean | null }) {
  if (pass === null) return <StepIcon state="active" />;
  return <RingGlyph mark={pass ? "tick" : "alert"} className={pass ? "text-success" : "text-warning"} />;
}

function StepIcon({ state }: { state: StepState }) {
  if (state === "done") return <span className="size-3.5 shrink-0 rounded-full bg-success" aria-label="done" />;
  if (state === "findings") return <RingGlyph mark="alert" className="text-warning" />;
  if (state === "failed") return <span className="size-3.5 shrink-0 rounded-full bg-destructive" aria-label="failed" />;
  if (state === "active") return <span className={cn("size-3.5 shrink-0 motion-safe:animate-spin rounded-full border-2 border-current border-r-transparent", accentText)} aria-label="working" />;
  return <span className="size-3.5 shrink-0 rounded-full border-[1.5px] border-border" aria-label="to do" />;
}

function Shell({ children, footer, error, className, footerClassName }: { children: ReactNode; footer: ReactNode; error?: string; className?: string; footerClassName?: string }) {
  return (
    <>
      <div className={cn("flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-5 py-4", className)}>
        {children}
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>
      {footer ? <div className={cn("flex flex-wrap gap-2 border-t border-border px-5 py-3.5", footerClassName)}>{footer}</div> : null}
    </>
  );
}

function Body({ children, tone }: { children: ReactNode; tone?: "error" }) {
  return <p className={cn("px-5 py-4 text-sm", tone === "error" ? "text-destructive" : "text-muted-foreground")}>{children}</p>;
}
