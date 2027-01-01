// Sending finished work back: with a note on a ticket, or with comments from GitHub on a spec.
// Follows board 7 of the Paper page "Ting board · all states".
import { useEffect, useState, type ChangeEvent } from "react";
import { cn } from "@/lib/utils";
import type { Comments } from "../backlog-service";
import { isPaused } from "../states";
import { githubComments } from "./approve";
import { focus, secondary } from "./Overview";
import { chosenComments, commentedPull, fixText, requestedPull, type Spec } from "./page";
import { buttonLook } from "./PageParts";
import { usePhone } from "./phone";

/** What the user types in on a phone. Below 16px, iOS zooms the page in. */
const phoneBox = "min-h-30 w-full resize-none rounded-lg border border-input bg-popover p-3.5 text-[16px] leading-5.5 outline-none [field-sizing:content] focus-visible:border-ring";

/** Its button is at the bottom of the page, with `form="answer"`. */
export function AnswerBox({ answer, setAnswer, send }: { answer: string; setAnswer(answer: string): void; send(answer: string): void }) {
  return (
    <form id="answer" onSubmit={e => { e.preventDefault(); if (answer.trim()) send(answer.trim()); }}>
      <textarea aria-label="Your answer" required maxLength={10_000} value={answer} onChange={e => setAnswer(e.target.value)} className={phoneBox} />
    </form>
  );
}

export function RequestChanges({ spec, busy, note, setNote, cancel, send }: { spec: Spec; busy: boolean; note: string; setNote(note: string): void; cancel(): void; send(note: string): void }) {
  const next = isPaused({ tickets: spec.tickets, session: spec.manager }) ? "Goes back to Ready. It starts when you resume the spec." : "Goes back to Running, then gets reviewed again.";
  const field = { autoFocus: true, required: true, maxLength: 10_000, value: note, onChange: (e: ChangeEvent<HTMLTextAreaElement>) => setNote(e.target.value) };
  // The buttons are at the bottom of the page.
  if (usePhone()) return (
    <form id="request-changes" onSubmit={e => { e.preventDefault(); if (note.trim()) send(note); }} className="flex flex-col gap-2.5">
      <label className="flex flex-col gap-2.5 text-[15px] leading-5.5 font-semibold">What should change?<textarea {...field} className={cn(phoneBox, "font-normal")} /></label>
      <p className={cn("text-[13px] leading-4.5", secondary)}>{next}</p>
    </form>
  );
  return (
    <form onSubmit={e => { e.preventDefault(); send(note); }}
      className="flex flex-col gap-4 rounded-[14px] border border-input bg-popover p-4.5 has-[textarea:focus-visible]:border-ring">
      <label className="flex flex-col gap-4 text-[14px] leading-5 font-semibold">
        What should change?
        <textarea {...field}
          className="min-h-16.5 w-full resize-none bg-transparent text-[14px] leading-5.5 font-normal outline-none [field-sizing:content]" />
      </label>
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <p className={cn("text-[13px] leading-4.5", secondary)}>
          {next}
        </p>
        <div className="flex items-center gap-2.5">
          <button type="button" onClick={cancel} className={buttonLook()}>Cancel</button>
          <button type="submit" disabled={busy || !note.trim()} className={buttonLook(true)}>Request changes</button>
        </div>
      </div>
    </form>
  );
}

/** The comments that came with requested changes, and what the user decided about each. */
export function useGithubComments(spec: Spec) {
  const pull = commentedPull(spec);
  const [{ data, error }, setRead] = useState<{ data: Comments | null; error: string | null }>({ data: null, error: null });
  // What the answer depends on: the comments, and which tickets can take one.
  const version = pull && JSON.stringify([pull.url, pull.comments, spec.tickets.map(t => [t.id, t.status, t.running])]);
  useEffect(() => {
    if (!version) return;
    let current = true;
    githubComments(spec.id).then(data => { if (current) setRead({ data, error: null }); },
      (reason: unknown) => { if (current) setRead({ data: null, error: reason instanceof Error ? reason.message : String(reason) }); });
    return () => { current = false; };
  }, [spec.id, version]);
  const [choices, setChoices] = useState<ReadonlyMap<string, number | null>>(new Map());
  const shown = pull && data?.url === pull.url ? data : null;
  const comments = shown ? chosenComments(shown, choices) : [];
  return {
    pull, shown, comments, error,
    choose: (key: string, ticket: number | null) => setChoices(new Map(choices).set(key, ticket)),
    /** What Fix these sends. Null while there is nothing to fix, or a comment waits for its ticket: sending the others would close its review. */
    fix: shown && comments.some(c => c.ticket !== null) && !comments.some(c => c.waitsFor) ? { id: spec.id, url: shown.url, choices: comments.map(({ key, ticket }) => ({ key, ticket })) } : null,
  };
}

/** The comments as plain text. Anyone could have written them, so nothing in them is rendered or linked. */
export function GithubComments({ spec, github: { pull, shown, comments, error, choose } }: { spec: Spec; github: ReturnType<typeof useGithubComments> }) {
  if (error) return <p role="alert" className="text-[14px] leading-5 text-destructive">{error}</p>;
  if (!pull || !shown) return null;
  if (!comments.length) return <p className={cn("text-[14px] leading-5", secondary)}>The review has no comments. Open PR #{pull.number} to answer it on GitHub.</p>;
  const title = (id: number) => spec.tickets.find(t => t.id === id)?.title ?? `T-${id}`;
  return (
    <>
      <section aria-labelledby="github-comments" className="flex w-full max-w-245 flex-col">
        <h2 id="github-comments" className="pb-3.5 text-[14px] leading-5 font-semibold">{comments.length} {comments.length === 1 ? "comment" : "comments"} from GitHub</h2>
        <ul className="flex flex-col">
          {comments.map(c => {
            const own = shown.comments.find(o => o.key === c.key)!, to = c.ticket ?? c.waitsFor;
            return <li key={c.key} className="flex items-center gap-4 border-t border-border-hairline py-4">
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <p className={cn("text-[14px] leading-5 font-medium wrap-anywhere whitespace-pre-wrap", to === null && secondary)}>{c.text}</p>
                <p className={cn("flex min-w-0 flex-wrap text-[13px] leading-4.5", secondary)}>
                  <span className="whitespace-pre">{c.author} · </span>
                  {!c.trusted ? <span>not sent, because they can’t write to this repository</span>
                    : to !== null ? <><span className="whitespace-pre">{c.waitsFor ? "waits for " : "goes to "}</span><Goes to={to} tickets={own.waitsFor ? [own.waitsFor, ...shown.tickets] : shown.tickets} title={title} choose={ticket => choose(c.key, ticket)} /></>
                    : <span>{shown.tickets.length ? "left out" : "no ticket can take it now"}</span>}
                </p>
              </div>
              {c.trusted && shown.tickets.length > 0 ? (
                <button type="button" onClick={() => choose(c.key, to === null ? own.ticket ?? own.waitsFor : null)}
                  className={cn("shrink-0 rounded-sm text-[13px] leading-4.5 font-medium hover:underline", focus)}>
                  {to === null ? "Include" : "Leave out"}<span className="sr-only"> “{c.text.slice(0, 60)}”</span>
                </button>
              ) : null}
            </li>;
          })}
        </ul>
      </section>
      <p role="status" className={cn("text-[14px] leading-5", secondary)}>
        {!requestedPull(spec) ? "This doesn’t hold up the spec." : shown.tickets.length ? fixText(spec, comments) : `Choose what to fix once a ticket in PR #${pull.number} is Done again.`}
      </p>
    </>
  );
}

/** The ticket a comment goes to. It reads as text, and the user can choose another one. */
function Goes({ to, tickets, title, choose }: { to: number; tickets: number[]; title(id: number): string; choose(ticket: number): void }) {
  if (tickets.length === 1) return <span className="min-w-0 wrap-anywhere">“{title(to)}”</span>;
  return (
    <select aria-label="Ticket that fixes this comment" value={to} onChange={e => choose(Number(e.target.value))}
      className={cn("max-w-full min-w-0 cursor-pointer appearance-none truncate rounded-sm bg-transparent [field-sizing:content] hover:text-foreground hover:underline", focus)}>
      {[...tickets].sort((a, b) => a - b).map(id => <option key={id} value={id}>“{title(id)}”</option>)}
    </select>
  );
}
