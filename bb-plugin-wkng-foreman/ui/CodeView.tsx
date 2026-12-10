import {
  UrlLink,
  experimental_Diff as Diff,
  experimental_useRpcMutation,
  experimental_useRpcQuery,
  type PluginRpcResult,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { rpcContract } from "../rpc";
import { dirOf, nameOf, sections, type Kind, type Section } from "./files";
import { Chevron, SectionLabel } from "./ui";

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

const SECTION_TITLE: Record<Kind, string> = { source: "Source", tests: "Tests", generated: "Generated" };
// Folders start open on a change this small; on a bigger one only the current file's folder does.
const OPEN_ALL_BELOW = 40;

function Review({ code, input }: { code: Code; input: Key }) {
  const viewed = new Set(code.viewed);
  const groups = useMemo(() => sections(code.files), [code.files]);
  // Generated files stay folded away, as in the design; j / k walk the rest.
  const order = useMemo(() => groups.filter((g) => g.kind !== "generated").flatMap((g) => g.folders.flatMap((f) => f.files)), [groups]);
  const [selected, setSelected] = useState<string | null>(() => (order.find((f) => !viewed.has(f.path)) ?? order[0] ?? code.files[0])?.path ?? null);
  const [openDirs, setOpenDirs] = useState<Set<string>>(() => new Set(code.files.length < OPEN_ALL_BELOW ? code.files.map((f) => dirOf(f.path)) : selected ? [dirOf(selected)] : []));
  const [showGenerated, setShowGenerated] = useState(false);
  const mark = experimental_useRpcMutation({ contract: rpcContract, method: "markViewed" });

  const file = code.files.find((f) => f.path === selected) ?? null;
  const index = file ? order.findIndex((f) => f.path === file.path) : -1;

  const select = (f: File | undefined) => {
    if (!f) return;
    setSelected(f.path);
    setOpenDirs((d) => new Set(d).add(dirOf(f.path)));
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
          {groups.map((g) => (
            <FileSection
              key={g.kind}
              section={g}
              hidden={g.kind === "generated" && !showGenerated}
              onShow={() => setShowGenerated(true)}
              openDirs={openDirs}
              onToggleDir={(dir) =>
                setOpenDirs((d) => {
                  const next = new Set(d);
                  if (!next.delete(dir)) next.add(dir);
                  return next;
                })
              }
              viewed={viewed}
              selected={selected}
              onSelect={select}
              onToggleViewed={toggleViewed}
            />
          ))}
        </nav>

        <div className="flex min-w-0 flex-1 flex-col gap-2.5 overflow-auto px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="text-xs text-muted-foreground">{index >= 0 ? `${index + 1} of ${order.length}` : ""}</span>
            <span className="flex-1" />
            <span className="font-mono text-[11px] text-muted-foreground">j / k next file · v viewed</span>
            {file && (
              <button onClick={() => void toggleViewed(file)} className="rounded-md border border-border px-2.5 py-1 text-xs hover:bg-accent">
                {viewed.has(file.path) ? "Viewed ✓" : "Mark viewed"}
              </button>
            )}
          </div>
          {file === null ? (
            <p className="text-sm text-muted-foreground">No files changed.</p>
          ) : (
            <div className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-border">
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
      </div>
    </div>
  );
}

function FileSection({
  section,
  hidden,
  onShow,
  openDirs,
  onToggleDir,
  viewed,
  selected,
  onSelect,
  onToggleViewed,
}: {
  section: Section<File>;
  hidden: boolean;
  onShow: () => void;
  openDirs: Set<string>;
  onToggleDir: (dir: string) => void;
  viewed: Set<string>;
  selected: string | null;
  onSelect: (f: File) => void;
  onToggleViewed: (f: File) => void;
}) {
  const quiet = section.kind === "generated";
  return (
    <>
      <SectionLabel className={cn("px-1.5 pt-2.5 pb-0.5", quiet && "opacity-70")}>
        {SECTION_TITLE[section.kind]} · {section.count}
        {hidden ? " · hidden" : ""}
      </SectionLabel>
      {hidden ? (
        <button onClick={onShow} className="flex items-center gap-2 rounded-md px-1.5 py-1.25 text-left hover:bg-accent/60">
          <Chevron open={false} />
          <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
            {section.folders.flatMap((f) => f.files.map((x) => nameOf(x.path))).slice(0, 3).join(", ")}
            {section.count > 3 ? ", …" : ""}
          </span>
        </button>
      ) : (
        section.folders.map((folder) => {
          // Files at the root of the change need no folder row.
          const open = folder.dir === "" || openDirs.has(folder.dir);
          return (
            <div key={folder.dir} className="flex flex-col gap-0.5">
              {folder.dir !== "" && (
                <button
                  aria-expanded={open}
                  onClick={() => onToggleDir(folder.dir)}
                  title={folder.dir}
                  className="flex items-center gap-2 rounded-md px-1.5 py-1.25 text-left hover:bg-accent/60"
                >
                  <Chevron open={open} />
                  {/* rtl puts the ellipsis on the left, so a long path keeps its last folders; bdi keeps the path in order. */}
                  <span dir="rtl" className="min-w-0 flex-1 truncate text-left font-mono text-xs text-muted-foreground">
                    <bdi dir="ltr">{folder.dir}</bdi>
                  </span>
                  <span className="text-[11px] text-muted-foreground">{folder.files.length}</span>
                </button>
              )}
              {open &&
                folder.files.map((f) => (
                  <FileRow
                    key={f.path}
                    file={f}
                    indent={folder.dir !== ""}
                    viewed={viewed.has(f.path)}
                    current={selected === f.path}
                    onSelect={() => onSelect(f)}
                    onToggleViewed={() => onToggleViewed(f)}
                  />
                ))}
            </div>
          );
        })
      )}
    </>
  );
}

function FileRow({
  file,
  indent,
  viewed,
  current,
  onSelect,
  onToggleViewed,
}: {
  file: File;
  indent: boolean;
  viewed: boolean;
  current: boolean;
  onSelect: () => void;
  onToggleViewed: () => void;
}) {
  return (
    <div className={cn("flex items-center gap-2 rounded-md py-1.25 pr-1.5", indent ? "pl-6" : "pl-1.5", current ? "bg-accent" : "hover:bg-accent/60")}>
      <button
        role="checkbox"
        aria-checked={viewed}
        aria-label={`Viewed ${file.path}`}
        onClick={onToggleViewed}
        className={cn("size-[11px] shrink-0 rounded-[3px]", viewed ? "bg-success" : "border-[1.5px] border-muted-foreground")}
      />
      <button
        onClick={onSelect}
        aria-current={current ? "true" : undefined}
        title={file.path}
        className={cn("flex min-w-0 flex-1 items-baseline gap-2 text-left font-mono", viewed && !current && "text-muted-foreground")}
      >
        <span className="min-w-0 flex-1 truncate text-xs">{nameOf(file.path)}</span>
        <span className={cn("shrink-0 text-[11px]", viewed && "opacity-60")}>
          <span className="text-success">+{file.additions}</span>
          {file.deletions > 0 && <span className="text-destructive"> −{file.deletions}</span>}
        </span>
      </button>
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
