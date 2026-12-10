import {
  UrlLink,
  experimental_Diff as Diff,
  experimental_useRpcMutation,
  experimental_useRpcQuery,
  type PluginRpcResult,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { rpcContract } from "../rpc";
import { ChatPane, type ChatTarget } from "./ChatPane";
import { FileTree } from "./FileTree";
import { dirOf, groupKey, nameOf, sectionTree } from "./files";
import { diffQuote, diffRoot, markRows, patchLines, rowOf, rowRect, selectedRows } from "./selection";
import { filesInTreeOrder } from "./tree-model";
import { SectionLabel } from "./ui";

// Layout and type follow the Paper design "B4 · Code review 100 files", in bb's own colours.

type Code = PluginRpcResult<(typeof rpcContract)["code"]>;
type File = Code["files"][number];
type Key = { project: string; spec: string; ticket: string };

/** The ticket's code: its changed files grouped on the left, one file's diff on the right. */
export function CodeView({ input }: { input: Key }) {
  const { data, error, isLoading } = experimental_useRpcQuery({ contract: rpcContract, method: "code", input });
  if (isLoading) return <p className="px-6 py-4 text-sm text-muted-foreground">Loading code…</p>;
  if (error) return <p className="px-6 py-4 text-sm text-destructive">{error.message}</p>;
  if (!data) return null;
  if (!data.source) return <p className="px-6 py-4 text-sm text-muted-foreground">{data.reason}</p>;
  return <Review code={data} input={input} />;
}

function Review({ code, input }: { code: Code; input: Key }) {
  const viewed = new Set(code.viewed);
  const groups = useMemo(() => sectionTree(code.files), [code.files]);
  // Generated files stay folded away, as in the design; j / k walk the rest.
  const order = useMemo(() => filesInTreeOrder(groups.filter((g) => g.key !== groupKey("generated"))), [groups]);
  const [selected, setSelected] = useState<string | null>(() => (order.find((f) => !viewed.has(f.path)) ?? order[0] ?? code.files[0])?.path ?? null);
  const mark = experimental_useRpcMutation({ contract: rpcContract, method: "markViewed" });
  const [chatOpen, setChatOpen] = useState(false);
  const [chatTarget, setChatTarget] = useState<ChatTarget>({ kind: "new" });
  const [pending, setPending] = useState<string[]>([]);
  const [rows, setRows] = useState<{ start: number; end: number } | null>(null);
  const [pill, setPill] = useState<DOMRect | null>(null);
  const diffRef = useRef<HTMLDivElement>(null);

  const file = code.files.find((f) => f.path === selected) ?? null;
  const index = file ? order.findIndex((f) => f.path === file.path) : -1;

  const select = (f: File | undefined) => {
    if (!f) return;
    setSelected(f.path);
    setRows(null);
  };
  const toggleViewed = (f: File) =>
    mark.mutate({ ...input, files: [{ path: f.path, blob: f.blob }], viewed: !viewed.has(f.path) }).catch(() => undefined); // shown from mark.error

  // j / k next and previous file, v marks the current one viewed and moves on (design B4).
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || t?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (e.key === "j") select(order[index + 1]);
      else if (e.key === "k") select(order[index - 1]);
      else if (e.key === "v" && file) {
        const wasViewed = viewed.has(file.path);
        void toggleViewed(file);
        if (!wasViewed) select(order[index + 1]);
      } else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Selecting lines in the diff offers Add to chat, as bb's own diff does inside a thread.
  const lines = useMemo(() => (file?.patch ? patchLines(file.patch) : []), [file?.patch]);
  const root = () => (diffRef.current ? diffRoot(diffRef.current) : null);
  // The chosen rows keep the diff's own selected-line marking until Add to chat or a new choice.
  useEffect(() => {
    const r = root();
    if (!r) return;
    markRows(r, rows);
    setPill(rows ? rowRect(r, rows.end) : null);
  }, [rows, file?.path]);
  // Dragging over line numbers chooses whole lines, as in bb's diff; so does selecting code text.
  useEffect(() => {
    const card = diffRef.current;
    if (!card) return;
    let anchor: number | null = null;
    const isNumber = (e: Event) => (e.composedPath()[0] as Element | undefined)?.closest?.("[data-column-number]") != null;
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || !isNumber(e)) return;
      anchor = rowOf(e.composedPath()[0] as Node);
      if (anchor !== null) {
        e.preventDefault();
        setRows({ start: anchor, end: anchor });
      }
    };
    const move = (e: PointerEvent) => {
      if (anchor === null) return;
      const row = rowOf(e.composedPath()[0] as Node);
      if (row !== null) setRows({ start: Math.min(anchor, row), end: Math.max(anchor, row) });
    };
    const up = (e: PointerEvent) => {
      if (anchor !== null) {
        anchor = null;
        return;
      }
      // A click in the code without a selection drops the marked lines.
      if (!e.composedPath().includes(card)) return;
      const r = root();
      setRows(r ? selectedRows(r) : null);
    };
    card.addEventListener("pointerdown", down);
    card.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      card.removeEventListener("pointerdown", down);
      card.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [file?.path]);
  const addToChat = () => {
    const quote = file && rows ? diffQuote(file.path, lines, rows.start, rows.end) : null;
    if (quote) setPending((p) => [...p, quote]);
    setChatOpen(true);
    setRows(null);
    document.getSelection()?.removeAllRanges();
  };

  const pct = code.files.length ? (code.viewed.length / code.files.length) * 100 : 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Source code={code} />
      {mark.error && (
        <p role="alert" className="border-b border-border px-6 py-2 text-xs text-destructive">
          {mark.error.message}
        </p>
      )}
      <div className="flex min-h-0 flex-1">
        <nav aria-label="Changed files" className="flex w-67.5 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border px-2 py-2.5">
          <div className="flex items-center gap-2 px-1.5 pt-0.5 pb-2">
            <span className="flex h-1 flex-1 overflow-hidden rounded-xs bg-muted" aria-hidden>
              <span className="rounded-xs bg-muted-foreground" style={{ width: `${pct}%` }} />
            </span>
            <span className="text-[11px] text-muted-foreground">
              {code.viewed.length} / {code.files.length} viewed{code.truncated ? " · first files only" : ""}
            </span>
          </div>
          <FileTree groups={groups} activePath={selected} viewed={viewed} onSelect={select} onToggleViewed={toggleViewed} />
        </nav>

        <div className="flex min-w-0 flex-1 flex-col gap-2.5 overflow-auto px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="text-xs text-muted-foreground">{index >= 0 ? `${index + 1} of ${order.length}` : ""}</span>
            <span className="flex-1" />
            <span className="font-mono text-[11px] text-muted-foreground">j / k next file · v viewed</span>
            {!chatOpen && (
              <button onClick={() => setChatOpen(true)} className="rounded-md border border-border px-2.5 py-1 text-xs hover:bg-accent">
                Chat
              </button>
            )}
            {file && (
              <button onClick={() => void toggleViewed(file)} className="rounded-md border border-border px-2.5 py-1 text-xs hover:bg-accent">
                {viewed.has(file.path) ? "Viewed ✓" : "Mark viewed"}
              </button>
            )}
          </div>
          {file === null ? (
            <p className="text-sm text-muted-foreground">No files changed.</p>
          ) : (
            <div ref={diffRef} className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-border">
              <div className="flex items-center justify-between gap-3 border-b border-border bg-muted/40 px-2.5 py-1.75 font-mono text-[11px]">
                <span className="min-w-0 truncate" title={file.path}>
                  <span className="text-muted-foreground">{dirOf(file.path)}</span>
                  {nameOf(file.path)}
                </span>
                <span className="shrink-0">
                  <span className="text-success">+{file.additions}</span> <span className="text-destructive">−{file.deletions}</span>
                </span>
              </div>
              {file.patch === null ? (
                <p className="p-4 text-sm text-muted-foreground">GitHub leaves out this file's diff (binary or too large).</p>
              ) : (
                <Diff key={file.path} patch={file.patch} path={file.path} />
              )}
            </div>
          )}
        </div>
        {chatOpen && (
          <ChatPane
            projectId={input.project}
            target={chatTarget}
            onTarget={setChatTarget}
            pending={pending}
            onRemovePending={(index) => setPending((p) => p.filter((_, i) => i !== index))}
            onDrained={() => setPending([])}
            onClose={() => setChatOpen(false)}
          />
        )}
      </div>
      {rows && pill && (
        <button
          onMouseDown={(e) => e.preventDefault()}
          onClick={addToChat}
          style={{ position: "fixed", top: pill.bottom + 4, left: pill.left + 48 }}
          className="z-50 rounded-md border border-border bg-popover px-2.5 py-1 text-xs shadow-md hover:bg-accent"
        >
          Add to chat
        </button>
      )}
    </div>
  );
}

/** Where the code comes from, in the slot the design gives "Where to look". */
function Source({ code }: { code: Code }) {
  const s = code.source;
  if (!s) return null;
  return (
    <div className="flex flex-col gap-1.5 border-b border-border px-6 py-3">
      <SectionLabel>{s.kind === "pr" ? "Pull request" : "Resolved by commit"}</SectionLabel>
      <p className="flex min-w-0 items-baseline gap-2.5 text-xs">
        {s.kind === "commit" && (
          <UrlLink href={s.url} className="shrink-0 font-mono text-foreground/80 hover:underline">
            {s.sha.slice(0, 8)}
          </UrlLink>
        )}
        {s.pr && (
          <UrlLink href={s.pr.url} className="shrink-0 font-mono text-foreground/80 hover:underline">
            PR #{s.pr.number} · {s.pr.state}
          </UrlLink>
        )}
        <span className="min-w-0 truncate text-muted-foreground">{s.kind === "commit" ? s.subject : s.pr.title}</span>
      </p>
      {code.alsoResolves.length > 0 && (
        <p className="text-xs text-warning">This commit also resolved {code.alsoResolves.join(", ")}, so the diff covers those tickets too.</p>
      )}
    </div>
  );
}
