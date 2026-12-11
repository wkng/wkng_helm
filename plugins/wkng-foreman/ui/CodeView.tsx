import {
  UrlLink,
  experimental_Diff as Diff,
  experimental_useRpcMutation,
  experimental_useRpcQuery,
  useBbNavigate,
  type PluginRpcResult,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { rpcContract } from "../rpc";
import type { LookLine } from "../run-record";
import { ChatPane, type ChatTarget } from "./ChatPane";
import { FileTree } from "./FileTree";
import { Button, Card, buttonClass } from "./ui";
import { dirOf, groupKey, lookTarget, nameOf, sectionTree } from "./files";
import { SelectionOverlay, useLineSelection } from "./LineSelection";
import { diffQuote, diffRoot, patchLines, rowElement, rowOfLine } from "./selection";
import { filesInTreeOrder } from "./tree-model";
import { SectionLabel } from "./ui";

// Layout and type follow the Paper design "B4 · Code review 100 files", in bb's own colours.

type Code = PluginRpcResult<(typeof rpcContract)["code"]>;
type File = Code["files"][number];
type Look = LookLine[];
type Key = { project: string; spec: string; ticket: string };

/**
 * The ticket's code: the reviewer's Where to look, its changed files grouped on the left (flagged first),
 * one file's diff on the right. `runs`: the ticket is a GitHub issue, so the foreman may have reviewed it.
 */
export function CodeView({ input, runs }: { input: Key; runs: boolean }) {
  const { data, error, isLoading } = experimental_useRpcQuery({ contract: rpcContract, method: "code", input });
  if (isLoading) return <p className="px-6 py-4 text-sm text-muted-foreground">Loading code…</p>;
  if (error) return <p className="px-6 py-4 text-sm text-destructive">{error.message}</p>;
  if (!data) return null;
  if (!data.source) return <p className="px-6 py-4 text-sm text-muted-foreground">{data.reason}</p>;
  return <Review code={data} input={input} runs={runs} />;
}

function Review({ code, input, runs }: { code: Code; input: Key; runs: boolean }) {
  const navigate = useBbNavigate();
  const { data: marks } = experimental_useRpcQuery({ contract: rpcContract, method: "viewed", input });
  const { data: run } = experimental_useRpcQuery({ contract: rpcContract, method: "run", input, enabled: runs });
  const record = run?.record ?? null;
  // Where to look comes from the latest finished review round.
  const look: Look = [...(record?.rounds ?? [])].reverse().find((r) => r.finishedAt !== null)?.look ?? [];
  const targets = look.map((l) => lookTarget(code.files.map((f) => f.path), l.path));
  const flaggedKey = [...new Set(targets.filter((t) => t !== null))].join("\n");
  const flagged = useMemo(() => (flaggedKey ? flaggedKey.split("\n") : []), [flaggedKey]);
  // A mark counts only at the version it was made, so a changed file shows as unviewed again.
  const viewed = new Set(code.files.filter((f) => marks?.[f.path] === f.blob).map((f) => f.path));
  const groups = useMemo(() => sectionTree(code.files, flagged), [code.files, flagged]);
  // Generated files stay folded away, as in the design; j / k walk the rest.
  const order = useMemo(() => filesInTreeOrder(groups.filter((g) => g.key !== groupKey("generated"))), [groups]);
  const generated = code.files.length - order.length;
  const [selected, setSelected] = useState<string | null>(() => (order.find((f) => !viewed.has(f.path)) ?? order[0] ?? code.files[0])?.path ?? null);
  const chosen = useRef(false);
  // The review arrives after the files: open on the first flagged file unless the user already picked one.
  useEffect(() => {
    if (!chosen.current && flagged[0]) setSelected(flagged[0]);
  }, [flagged]);
  const split = experimental_useRpcMutation({ contract: rpcContract, method: "splitTicket" });
  const mark = experimental_useRpcMutation({ contract: rpcContract, method: "markViewed" });
  const [chatOpen, setChatOpen] = useState(false);
  const [chatTarget, setChatTarget] = useState<ChatTarget>({ kind: "new" });
  const [pending, setPending] = useState<string[]>([]);
  const diffRef = useRef<HTMLDivElement>(null);

  const file = code.files.find((f) => f.path === selected) ?? null;
  const index = file ? order.findIndex((f) => f.path === file.path) : -1;

  const select = (f: File | undefined) => {
    if (!f) return;
    chosen.current = true;
    setSelected(f.path);
  };
  const byPath = (path: string | undefined) => code.files.find((f) => f.path === path);
  // The prev / next arrows step through the flagged files, or every file when the reviewer flagged none.
  const flaggedIndex = file ? flagged.indexOf(file.path) : -1;
  const step = (by: 1 | -1) => {
    if (!flagged.length) return select(order[index + by]);
    if (flaggedIndex < 0) return select(byPath(by > 0 ? flagged[0] : flagged.at(-1)));
    select(byPath(flagged[flaggedIndex + by]));
  };
  const canStep = (by: 1 | -1) =>
    flagged.length ? flaggedIndex < 0 || (flaggedIndex + by >= 0 && flaggedIndex + by < flagged.length) : index + by >= 0 && index + by < order.length;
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
  const lineSelection = useLineSelection(diffRef, file?.path ?? null);

  // A Where to look line opens its file and, once the diff has drawn it, scrolls to and selects its line.
  const [goto, setGoto] = useState<{ path: string; row: number } | null>(null);
  const openLook = (path: string, line: number) => {
    const f = byPath(path);
    select(f);
    const row = f?.patch ? rowOfLine(patchLines(f.patch), line) : null;
    setGoto(row === null ? null : { path, row });
  };
  useEffect(() => {
    if (!goto || file?.path !== goto.path) return;
    let frame = 0;
    let tries = 0;
    const tick = () => {
      const root = diffRef.current ? diffRoot(diffRef.current) : null;
      const el = root ? rowElement(root, goto.row) : null;
      if (el) {
        lineSelection.choose({ start: goto.row, end: goto.row });
        el.scrollIntoView({ block: "center" });
        setGoto(null);
      } else if (++tries < 120) frame = requestAnimationFrame(tick);
      else setGoto(null); // the diff never drew the row (a collapsed or huge file): the file is open, that's all
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [goto, file?.path]);
  const addToChat = () => {
    const rows = lineSelection.rows;
    const quote = file && rows ? diffQuote(file.path, lines, rows.start, rows.end) : null;
    if (quote) setPending((p) => [...p, quote]);
    setChatOpen(true);
    lineSelection.clear();
  };

  const pct = code.files.length ? (viewed.size / code.files.length) * 100 : 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {look.length > 0 ? <WhereToLook look={look} targets={targets} onOpen={openLook} /> : <Source code={code} />}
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
              {viewed.size} / {code.files.length} viewed{code.truncated ? " · first files only" : ""}
            </span>
          </div>
          <FileTree
            groups={groups}
            activePath={selected}
            viewed={viewed}
            onSelect={select}
            onToggleViewed={toggleViewed}
            notes={record?.tests === "passed" ? { [groupKey("tests")]: "all pass" } : {}}
          />
        </nav>

        <div className="flex min-w-0 flex-1 flex-col gap-2.5 overflow-auto px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="flex shrink-0 overflow-hidden rounded-sm border border-border">
              <button aria-label={flagged.length ? "Previous flagged file" : "Previous file"} disabled={!canStep(-1)} onClick={() => step(-1)} className="flex size-7 items-center justify-center text-foreground/80 hover:bg-accent disabled:text-muted-foreground/50 disabled:hover:bg-transparent">
                <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden>
                  <path d="M7.5 2.5L4 6l3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
              <span className="w-px bg-border" aria-hidden />
              <button aria-label={flagged.length ? "Next flagged file" : "Next file"} disabled={!canStep(1)} onClick={() => step(1)} className="flex size-7 items-center justify-center text-foreground/80 hover:bg-accent disabled:text-muted-foreground/50 disabled:hover:bg-transparent">
                <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden>
                  <path d="M4.5 2.5L8 6l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            </span>
            <span className="text-[12.5px] leading-4 text-foreground/75">
              {flagged.length ? (
                flaggedIndex >= 0 ? (
                  <>
                    <span className="font-medium text-foreground">{flaggedIndex + 1}</span> of {flagged.length} flagged
                  </>
                ) : (
                  `${flagged.length} flagged`
                )
              ) : index >= 0 ? (
                <>
                  <span className="font-medium text-foreground">{index + 1}</span> of {order.length}
                </>
              ) : null}
            </span>
            <span className="flex-1" />
            <span className="flex items-center gap-1.5 text-[11.5px] leading-3.5 text-muted-foreground">
              <Kbd>J</Kbd>
              <Kbd>K</Kbd>
              <span className="pr-1.5">next file</span>
              <Kbd>V</Kbd>
              <span>viewed</span>
            </span>
            {!chatOpen && (
              <Button variant="secondary" size="sm" onClick={() => setChatOpen(true)}>
                Chat
              </Button>
            )}
            {file && (
              <Button variant="secondary" size="sm" onClick={() => void toggleViewed(file)}>
                {viewed.has(file.path) ? "Viewed ✓" : "Mark viewed"}
              </Button>
            )}
          </div>
          {file === null ? (
            <p className="text-sm text-muted-foreground">No files changed.</p>
          ) : (
            <Card className="min-h-0">
              <div ref={diffRef} className="flex min-h-0 flex-1 flex-col">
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
            </Card>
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
      <div className="flex flex-wrap items-center gap-2 border-t border-border px-7 py-3.5">
        {code.source?.pr && (
          <UrlLink href={code.source.pr.url} className={buttonClass({ variant: "primary" })}>
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className="shrink-0">
              <path d="M4.5 2.5h5v5M9.5 2.5L3 9" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            Open PR #{code.source.pr.number}
          </UrlLink>
        )}
        {record?.implementer && (
          <Button variant="secondary" onClick={() => navigate.toThread(record.implementer!.threadId)}>
            <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden className="shrink-0 text-muted-foreground">
              <path d="M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-3 2.5V11.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
            </svg>
            Open implementer thread
          </Button>
        )}
        <Button
          variant="secondary"
          disabled={split.isPending}
          onClick={() =>
            split
              .mutate(input)
              .then(({ threadId }) => navigate.toThread(threadId))
              .catch(() => undefined)
          }
        >
          <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden className="shrink-0 text-muted-foreground">
            <path d="M3 3h3.5L10 8l-3.5 5H3M10 8h3.5M11.5 6l2 2-2 2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Split ticket
        </Button>
        <span className="flex-1" />
        <span className="text-xs text-muted-foreground">
          {viewed.size} of {code.files.length} viewed{generated > 0 ? ` · ${generated} generated hidden` : ""}
        </span>
        {split.error && (
          <p role="alert" className="w-full text-xs text-destructive">
            {split.error.message}
          </p>
        )}
      </div>
      <SelectionOverlay pillAt={lineSelection.pillAt} hover={lineSelection.hover} onStart={lineSelection.startAt} onLeavePlus={lineSelection.leavePlus} onAddToChat={addToChat} />
    </div>
  );
}

function Kbd({ children }: { children: string }) {
  return <kbd className="rounded-[5px] border border-border px-1.25 py-0.5 font-mono text-[10.5px] leading-3.5 text-muted-foreground">{children}</kbd>;
}

/** Design B4 "Where to look · from the reviewer": each line opens its file at that line; a path that matches no changed file can't. */
function WhereToLook({ look, targets, onOpen }: { look: Look; targets: (string | null)[]; onOpen: (path: string, line: number) => void }) {
  return (
    <section className="flex flex-col gap-2.5 border-b border-border px-7 py-5">
      <div className="flex items-center gap-2">
        <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden className="shrink-0 text-[var(--foreman-accent,var(--muted-foreground))]">
          <path d="M8 1.5l1.6 4.1 4.4.3-3.4 2.8 1.1 4.3L8 10.6 4.3 13l1.1-4.3L2 5.9l4.4-.3z" fill="currentColor" fillOpacity="0.18" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
        </svg>
        <SectionLabel>Where to look · from the reviewer</SectionLabel>
      </div>
      <Card label="Where to look">
        <ol>
          {look.map((l, i) => {
            const target = targets[i] ?? null;
            const row = (
              <>
                <span className="w-5 shrink-0 font-mono text-[11px] text-muted-foreground/70">{String(i + 1).padStart(2, "0")}</span>
                <span className="w-37.5 shrink-0 truncate font-mono text-xs text-foreground/90">
                  {nameOf(l.path)}
                  <span className="text-muted-foreground">:{l.line}</span>
                </span>
                <span className="min-w-0 flex-1 truncate text-[13px] text-foreground/70">{l.note}</span>
              </>
            );
            const cls = "flex h-9.5 w-full items-center gap-3.5 px-3.5 text-left";
            return (
              <li key={i} className={cn(i > 0 && "border-t border-border-hairline")}>
                {target ? (
                  <button onClick={() => onOpen(target, l.line)} title={`${target}:${l.line}`} className={cn(cls, "hover:bg-accent/60")}>
                    {row}
                  </button>
                ) : (
                  <div title={`${l.path}:${l.line} is not among the changed files`} className={cls}>
                    {row}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </Card>
    </section>
  );
}

/** Where the code comes from, for a commit (a PR is in the header and footer), in the slot the design gives "Where to look". */
function Source({ code }: { code: Code }) {
  const s = code.source;
  if (!s || s.kind === "pr") return null;
  return (
    <div className="flex flex-col gap-1.5 border-b border-border px-6 py-3">
      <SectionLabel>Resolved by commit</SectionLabel>
      <p className="flex min-w-0 items-baseline gap-2.5 text-xs">
        <UrlLink href={s.url} className="shrink-0 font-mono text-foreground/80 hover:underline">
          {s.sha.slice(0, 8)}
        </UrlLink>
        {s.pr && (
          <UrlLink href={s.pr.url} className="shrink-0 font-mono text-foreground/80 hover:underline">
            PR #{s.pr.number} · {s.pr.state}
          </UrlLink>
        )}
        <span className="min-w-0 truncate text-muted-foreground">{s.subject}</span>
      </p>
      {code.alsoResolves.length > 0 && (
        <p className="text-xs text-warning">This commit also resolved {code.alsoResolves.join(", ")}, so the diff covers those tickets too.</p>
      )}
    </div>
  );
}
