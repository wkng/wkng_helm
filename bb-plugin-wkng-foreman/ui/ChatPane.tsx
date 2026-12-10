import {
  ThreadChat,
  experimental_NewThreadComposer as NewThreadComposer,
  experimental_appendQuoteToDraft as appendQuoteToDraft,
  experimental_useSidebarThreads,
  useComposers,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useMemo } from "react";
import { CloseGlyph, SectionLabel } from "./ui";

// The chat beside the Code tab's diff. A plugin page has no thread, so bb's own
// Add to chat has nowhere to go; this pane is that somewhere: a new thread in the
// ticket's project, or one of the project's threads.

export type ChatTarget = { kind: "new" } | { kind: "thread"; threadId: string };

const RECENT_THREADS = 30;

export function ChatPane({
  projectId,
  target,
  onTarget,
  pending,
  onRemovePending,
  onDrained,
  onClose,
}: {
  projectId: string;
  target: ChatTarget;
  onTarget: (target: ChatTarget) => void;
  /** Quotes added from the diff that have not reached a composer yet. */
  pending: readonly string[];
  onRemovePending: (index: number) => void;
  onDrained: () => void;
  onClose: () => void;
}) {
  const sidebar = experimental_useSidebarThreads();
  const threads = useMemo(
    () =>
      sidebar.threads
        .filter((t) => t.projectId === projectId && !t.isArchived && !t.isHidden)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, RECENT_THREADS),
    [sidebar.threads, projectId],
  );

  return (
    <aside aria-label="Chat" className="flex w-110 shrink-0 flex-col border-l border-border">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <SectionLabel>Chat</SectionLabel>
        <select
          aria-label="Send to"
          value={target.kind === "new" ? "" : target.threadId}
          onChange={(e) => onTarget(e.target.value === "" ? { kind: "new" } : { kind: "thread", threadId: e.target.value })}
          className="min-w-0 flex-1 truncate rounded-md border border-border bg-background px-2 py-1 text-xs"
        >
          <option value="">New thread</option>
          {threads.map((t) => (
            <option key={t.id} value={t.id}>
              {t.displayTitle}
            </option>
          ))}
        </select>
        <button aria-label="Close chat" onClick={onClose} className="rounded-md p-1 hover:bg-accent">
          <CloseGlyph />
        </button>
      </div>
      {target.kind === "new" ? (
        <NewThread projectId={projectId} pending={pending} onRemovePending={onRemovePending} onDrained={onDrained} onStarted={(threadId) => onTarget({ kind: "thread", threadId })} />
      ) : (
        <ExistingThread key={target.threadId} threadId={target.threadId} pending={pending} onDrained={onDrained} />
      )}
    </aside>
  );
}

/** The quotes wait above bb's new-thread composer (plugins cannot write into it) and lead the first message. */
function NewThread({
  projectId,
  pending,
  onRemovePending,
  onDrained,
  onStarted,
}: {
  projectId: string;
  pending: readonly string[];
  onRemovePending: (index: number) => void;
  onDrained: () => void;
  onStarted: (threadId: string) => void;
}) {
  const sdk = useSdk();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
        {pending.length === 0 ? (
          <p className="text-xs text-muted-foreground">Select lines in the diff and choose Add to chat to quote them here.</p>
        ) : (
          pending.map((quote, index) => (
            <div key={index} className="flex items-start gap-2 rounded-md border border-border bg-muted/40 p-2">
              <pre className="min-w-0 flex-1 overflow-x-auto font-mono text-[11px] whitespace-pre">{quote}</pre>
              <button aria-label="Remove quote" onClick={() => onRemovePending(index)} className="shrink-0 rounded-md p-0.5 hover:bg-accent">
                <CloseGlyph />
              </button>
            </div>
          ))
        )}
      </div>
      <NewThreadComposer
        defaultProjectId={projectId}
        layout="document"
        placeholder="What should change?"
        onSubmit={async (request) => {
          const quoted = pending.length ? quoteDraft(pending) : null;
          const thread = await sdk.threads.spawn({
            ...request,
            input: quoted ? [{ type: "text", text: quoted, mentions: [] }, ...request.input] : request.input,
          });
          onDrained();
          onStarted(thread.id);
        }}
      />
    </div>
  );
}

/** An existing thread's chat; quotes go straight into its composer, as bb's Add to chat does. */
function ExistingThread({ threadId, pending, onDrained }: { threadId: string; pending: readonly string[]; onDrained: () => void }) {
  const composer = useComposers().find((c) => c.scope.kind === "thread" && c.scope.threadId === threadId) ?? null;
  useEffect(() => {
    if (!composer || pending.length === 0) return;
    composer.replace((draft) => pending.reduce((d, quote) => appendQuoteToDraft(d, quote), draft));
    composer.focus();
    onDrained();
  }, [composer, pending]);
  return <ThreadChat threadId={threadId} variant="compact" className="min-h-0 flex-1" />;
}

const quoteDraft = (quotes: readonly string[]) =>
  quotes.reduce((d, quote) => appendQuoteToDraft(d, quote), { text: "", mentions: [], attachments: [] } as Parameters<typeof appendQuoteToDraft>[0]).text;
