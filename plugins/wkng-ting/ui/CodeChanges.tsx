// The code changes of a ticket and of a whole spec. Follows board 4 of the Paper page "Ting board · all states".
// On a phone they can only be read.
import { experimental_useRpcMutation, experimental_useRpcQuery, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import type { FileChange } from "../file-change";
import { rpcContract } from "../rpc";
import type { LookLine } from "../run-record";
import { COMPARE_LABELS, useDiffOptions, type CompareMode, type DiffOptions } from "../shared/diff/diff-options";
import { diffTarget, groupFiles, useGitChanges, useGitPatch, useGitViewed, viewedFailed, viewedIn } from "../shared/diff/git-changes";
import { gitPatchKey, type ChangedFile, type DiffTarget } from "../shared/diff/git-contract";
import { AREA_LABELS, fileId, filesInTreeOrder } from "../shared/diff/tree-model";
import { useDiffReview } from "../shared/diff/use-diff-review";
import { changesLine, changesTree, notesOf, ticketGroups, type FileGroup, type Note, type ReviewFile } from "./changes";
import { ChangesTree, Checkbox } from "./ChangesTree";
import { CodeLines, Notice, useAsk, type Ask, type View } from "./CodeLines";
import { nameOf } from "./files";
import { gitContract } from "./git-contract";
import { Delayed } from "./Loading";
import { focus, focusInside, Glyph, secondary } from "./Overview";
import { specCodeActions, threadToAsk, ticketCodeActions, type Action, type Spec, type Ticket } from "./page";
import { ActionButton, Back, buttonLook, PageHeader, PhoneFrame, PhoneHeader } from "./PageParts";
import { usePhone } from "./phone";
import { PANEL_PATH } from "./route";
import { sharedPath } from "./shared";

const HEADER_PX = 44;
const LINE_PX = 24;
const NO_NOTES: readonly Note[] = [];

type Page = { back: ReactNode; actions: Action[]; alert: ReactNode };
type Options = { options: DiffOptions; setOptions(patch: Partial<DiffOptions>): void };

export function TicketCode({ spec, t, project, alert, toTicket, toSpecCode }: { spec: Spec; t: Ticket; project: string; alert: ReactNode; toTicket(): void; toSpecCode(): void }) {
  const [options, setOptions] = useDiffOptions();
  const { data, error, refetch } = experimental_useRpcQuery({ contract: rpcContract, method: "ticketChanges", input: { ticket: t.id, ignoreWhitespace: options.ignoreWhitespace } });
  const askAt = useAsk(threadToAsk(spec, t), path => `${path} in T-${t.id}`);
  const page = { back: <Back label={t.title} onClick={toTicket} />, alert };
  const withPull = { ...page, actions: ticketCodeActions(t) };
  // Without a pull request that holds this code there is only the thread to open.
  const threadOnly = { ...page, actions: withPull.actions.filter(a => a.do === "thread") };
  const settings = { options, setOptions };
  if (!data) return <Waiting {...withPull} label={`T-${t.id}`} error={error?.message} retry={() => void refetch()} />;
  switch (data.kind) {
    case "none": return <NoCode {...threadOnly} label={`T-${t.id}`} title="No code yet" text="The agent hasn’t saved any changes. They show up here as soon as it does." />;
    case "unsaved": return (
      <NoCode {...withPull} label={`T-${t.id}`} title="This change can’t be shown on its own" text={`${data.reason} Its code is part of the spec’s code changes.`}>
        <button type="button" onClick={toSpecCode} className={cn(buttonLook(), "mt-2 self-start")}>Open the spec’s code changes</button>
      </NoCode>
    );
    case "worktree": return <WorktreeCode {...threadOnly} {...settings} t={t} environmentId={data.environmentId} base={data.base} askAt={askAt} />;
    case "commits": return <SavedCode {...withPull} {...settings} spec={spec} project={project} groups={[{ ticket: t.id, repository: "", files: data.files, look: data.look }]} single tail="only this ticket" label={`T-${t.id}`} askAt={askAt} />;
  }
}

export function SpecCode({ spec, project, alert }: { spec: Spec; project: string; alert: ReactNode }) {
  const navigate = useBbNavigate();
  const [options, setOptions] = useDiffOptions();
  const { data, error, refetch } = experimental_useRpcQuery({ contract: rpcContract, method: "specChanges", input: { spec: spec.id, ignoreWhitespace: options.ignoreWhitespace } });
  const askAt = useAsk(spec.thread, path => `${path} in S-${spec.id}`);
  const page = { actions: specCodeActions(spec), alert, back: <Back label={spec.title} onClick={() => navigate.toPluginPanel(PANEL_PATH, { subPath: sharedPath(project, String(spec.id)) })} /> };
  if (!data) return <Waiting {...page} label={`S-${spec.id}`} error={error?.message} retry={() => void refetch()} />;
  if (!data.groups.length) return <NoCode {...page} label={`S-${spec.id}`} title="No code yet" text="No ticket has published anything. Changes show up here when a ticket has passed its review." />;
  const tickets = data.groups.filter(g => g.ticket !== null).length;
  return <SavedCode {...page} options={options} setOptions={setOptions} spec={spec} project={project} groups={data.groups} single={false} tail={`${tickets} ${tickets === 1 ? "ticket" : "tickets"}`} label={`S-${spec.id}`} askAt={askAt} />;
}

/** The marks of a spec and its tickets are one list, so a file viewed in one is viewed in the other. */
function useSavedViewed(spec: Spec, project: string) {
  const owner = spec.planningProject ?? spec.tickets.find(t => t.project)?.project ?? project;
  const key = useMemo(() => ({ project: owner, spec: `S-${spec.id}`, ticket: "code" }), [owner, spec.id]);
  const { data, error } = experimental_useRpcQuery({ contract: rpcContract, method: "viewed", input: key });
  const mark = experimental_useRpcMutation({
    contract: rpcContract, method: "markViewed",
    optimistic: ({ files, viewed }, cache) => cache.update("viewed", key, current => {
      const next = { ...current };
      for (const f of files) {
        if (viewed) next[f.path] = f.blob;
        else delete next[f.path];
      }
      return next;
    }),
  });
  const setViewed = useCallback((file: ReviewFile, viewed: boolean) => {
    mark.mutate({ ...key, files: [{ path: fileId(file), blob: file.revision }], viewed }).catch(viewedFailed);
  }, [mark, key]);
  return { marks: data, error, setViewed };
}

/** Changes that Ting read from saved commits. */
function SavedCode({ spec, project, groups: found, single, tail, label, ...page }: Page & Options & {
  spec: Spec; project: string; groups: { ticket: number | null; repository: string; files: FileChange[]; look: LookLine[] }[]; single: boolean; tail: string; label: string; askAt(path: string): Ask | undefined;
}) {
  const { marks, error, setViewed } = useSavedViewed(spec, project);
  const groups = useMemo(() => {
    const titled = ticketGroups(found, spec.tickets);
    return single ? titled.map(g => ({ ...g, name: "" })) : titled;
  }, [found, spec.tickets, single]);
  const notes = useMemo(() => new Map(groups.flatMap((g, i) => [...notesOf(g.entries, found[i]!.look)])), [groups, found]);
  const viewedIds = useMemo(() => new Set(groups.flatMap(g => g.entries).filter(f => marks?.[f.id] === f.revision).map(f => f.id)), [groups, marks]);
  if (!marks && !error) return <Waiting {...page} label={label} />;
  if (!groups.some(g => g.entries.length)) return <NoCode {...page} label={label} title="No changes" text={page.options.ignoreWhitespace ? "Only whitespace changed." : "The published code is the same as before."}>
    {page.options.ignoreWhitespace ? <button type="button" onClick={() => page.setOptions({ ignoreWhitespace: false })} className={cn(buttonLook(), "mt-2 self-start")}>Show whitespace</button> : null}
  </NoCode>;
  return (
    <CodeReview<FileChange & { id: string }> {...page} key={String(page.options.ignoreWhitespace)} groups={groups} notes={notes} viewedIds={viewedIds} setViewed={setViewed}
      alert={<>{page.alert}{error ? <p role="alert" className="text-[14px] leading-5 text-destructive">Couldn’t load which files you viewed. {error.message}</p> : null}</>}
      line={files => changesLine(files, { running: false, tail })}
      body={(file, lines, onSettled) => <SavedBody file={file} lines={lines} onSettled={onSettled} />} />
  );
}

type Lines = (patches: readonly string[]) => ReactNode;

function SavedBody({ file, lines, onSettled }: { file: FileChange & { id: string }; lines: Lines; onSettled(id: string): void }) {
  useEffect(() => onSettled(file.id), [onSettled, file.id]);
  if (file.binary) return <Notice>Binary file not shown.</Notice>;
  return file.patches ? lines(file.patches) : <Notice>This diff is too large to show here. Open the pull request to read it.</Notice>;
}

/** Changes in the worktree that a ticket is being built in, read through bb's Git plugin. */
function WorktreeCode({ t, environmentId, base, ...page }: Page & Options & { t: Ticket; environmentId: string; base: string; askAt(path: string): Ask | undefined }) {
  const { options, setOptions } = page;
  const target = useMemo(() => diffTarget(options.mode, base)!, [options.mode, base]);
  const { files, uncommitted, viewed } = useGitChanges(gitContract, environmentId, target, options, true);
  const compare = <CompareSelect mode={options.mode} onMode={mode => setOptions({ mode })} />;
  const label = `T-${t.id}`;
  const problem = files.error ?? uncommitted?.error ?? viewed.error;
  if (problem) return <Waiting {...page} label={label} error={problem.message} retry={() => void Promise.all([files.refetch(), uncommitted?.refetch(), viewed.refetch()])} />;
  const local = uncommitted?.data;
  if (!files.data || !viewed.data || (uncommitted && !local)) return <Waiting {...page} label={label} />;
  for (const read of [files.data, local]) {
    if (read && read.outcome !== "available") return <Waiting {...page} label={label} error={read.outcome === "unavailable" ? read.failure.message : read.message} retry={() => void files.refetch()} />;
  }
  if (files.data.outcome !== "available") return null;
  if (!files.data.files.length) return options.mode === "all" && !options.ignoreWhitespace
    ? <NoCode {...page} label={label} title="No code yet" text="The agent hasn’t saved any changes. They show up here as soon as it does." />
    : <NoCode {...page} label={label} title="No changes" text={options.mode === "uncommitted" ? "Everything is committed." : options.mode === "branch_committed" ? "Nothing is committed yet." : "Only whitespace changed."}>
        <button type="button" onClick={() => setOptions({ mode: "all", ignoreWhitespace: false })} className={cn(buttonLook(), "mt-2 self-start")}>Show all changes</button>
      </NoCode>;
  return <WorktreeReview {...page} key={`${JSON.stringify(target)}:${options.ignoreWhitespace}`} compare={compare} t={t} environmentId={environmentId} target={target}
    read={files.data} uncommitted={local?.outcome === "available" ? local.files : null} marks={viewed.data.files} />;
}

function WorktreeReview({ t, environmentId, target, read, uncommitted, marks, ...page }: Page & Options & {
  t: Ticket; environmentId: string; target: DiffTarget; compare: ReactNode; uncommitted: ChangedFile[] | null; marks: { path: string; revision: string }[]; askAt(path: string): Ask | undefined;
  read: { files: ChangedFile[]; truncated: boolean; initialPatches: { path: string; patch: string; truncated: boolean }[] };
}) {
  const groups = useMemo(() => groupFiles(target, read.files, uncommitted).map(g => ({ key: g.area, name: AREA_LABELS[g.area], entries: g.entries })), [target, read.files, uncommitted]);
  const viewedIds = useMemo(() => viewedIn(read.files, marks), [read.files, marks]);
  const setViewed = useGitViewed(gitContract, environmentId, target);
  const initial = useMemo(() => new Map(read.initialPatches.map(p => [p.path, p])), [read.initialPatches]);
  const reviews = t.run?.rounds ?? 0;
  return (
    <CodeReview {...page} groups={groups} notes={null} viewedIds={viewedIds} setViewed={setViewed}
      alert={<>{page.alert}{read.truncated ? <p className="text-[14px] leading-5 text-warning">Only the first {read.files.length} files are shown.</p> : null}</>}
      line={files => changesLine(files, { running: true, tail: !reviews ? "not reviewed yet" : reviews === 1 ? "1 review" : `${reviews} reviews` })}
      body={(file, lines, onSettled) => <WorktreeBody file={file} lines={lines} onSettled={onSettled} initial={initial.get(file.path)} patchKey={gitPatchKey(environmentId, target, page.options.ignoreWhitespace, file)} />} />
  );
}

function WorktreeBody({ file, patchKey, initial, lines, onSettled }: { file: ChangedFile; patchKey: string; initial: { patch: string; truncated: boolean } | undefined; lines: Lines; onSettled(id: string): void }) {
  const read = useGitPatch(gitContract, file, patchKey, initial, onSettled);
  const text = read.state === "ready" ? read.patch.patch : null;
  const patches = useMemo(() => text === null ? [] : [text], [text]);
  switch (read.state) {
    case "ready": return <>{lines(patches)}{read.patch.truncated ? <Notice>The rest of this diff is too large to show.</Notice> : null}</>;
    case "binary": return <Notice>Binary file not shown.</Notice>;
    case "too_large": return <Notice>This diff is too large to show.</Notice>;
    case "on_demand": return <Notice>Large diff. <TextButton onClick={read.load}>Load it</TextButton></Notice>;
    case "unavailable": return <Notice>{read.message}</Notice>;
    case "failed": return <Notice>Couldn’t load this diff ({read.code}). <TextButton onClick={read.retry}>Try again</TextButton></Notice>;
    case "loading": return <div aria-busy style={{ height: estimate(file) }} />;
  }
}

function TextButton({ onClick, children }: { onClick(): void; children: ReactNode }) {
  return <button type="button" onClick={onClick} className={cn("rounded-sm text-foreground underline underline-offset-2", focus)}>{children}</button>;
}

const frame = "flex flex-col px-4 pt-6 pb-12 @min-[1000px]:px-10 @min-[1000px]:pt-7";

function Plain({ back, actions, alert, sub, children }: Page & { sub?: string; children?: ReactNode }) {
  if (usePhone()) return (
    <PhoneFrame bar={actions.length > 0 && <Buttons actions={actions} />}>
      <PhoneHeader back={back} title="Code changes" sub={sub} alert={alert} />
      {children}
    </PhoneFrame>
  );
  return (
    <div className="@container h-full overflow-y-auto">
      <div className={cn(frame, "gap-8")}>
        <PageHeader back={back} title="Code changes" sub={sub} alert={alert} actions={actions.length > 0 && <Buttons actions={actions} />} />
        {children}
      </div>
    </div>
  );
}

function Waiting({ label, error, retry, ...page }: Page & { label: string; error?: string; retry?(): void }) {
  return (
    <Plain {...page} sub={label}>
      {error ? (
        <div role="alert" className="flex max-w-115 flex-col gap-2 pt-2">
          <h2 className="text-xl leading-7 font-semibold tracking-[-0.01em]">Couldn’t load the changes</h2>
          <p className={cn("text-[14px] leading-5.5 wrap-anywhere", secondary)}>{error}</p>
          {retry ? <button type="button" onClick={retry} className={cn(buttonLook(), "mt-2 self-start")}>Try again</button> : null}
        </div>
      ) : <Delayed><p role="status" className={cn("text-[14px] leading-5.5", secondary)}>Loading changes…</p></Delayed>}
    </Plain>
  );
}

function NoCode({ label, title, text, children, ...page }: Page & { label: string; title: string; text: string; children?: ReactNode }) {
  return (
    <Plain {...page} sub={label}>
      <div className="flex max-w-115 flex-col gap-2 pt-2">
        <h2 className="text-xl leading-7 font-semibold tracking-[-0.01em]">{title}</h2>
        <p className={cn("text-[14px] leading-5.5", secondary)}>{text}</p>
        {children}
      </div>
    </Plain>
  );
}

/** Only threads and pull requests, which open by themselves. */
const Buttons = ({ actions }: { actions: Action[] }) => actions.map(a => <ActionButton key={a.label} action={a} busy={false} act={() => {}} />);

function CompareSelect({ mode, onMode }: { mode: CompareMode; onMode(mode: CompareMode): void }) {
  return (
    <span className="relative flex shrink-0">
      <select value={mode} onChange={e => onMode(e.target.value as CompareMode)} aria-label="Changes to show" data-testid="code-mode"
        className={cn("h-8.5 cursor-pointer appearance-none rounded-sm bg-popover pr-8 pl-3 text-[13px] leading-4.5 text-foreground hover:bg-accent", focus)}>
        {(Object.keys(COMPARE_LABELS) as CompareMode[]).map(value => <option key={value} value={value}>{COMPARE_LABELS[value]}</option>)}
      </select>
      <Glyph d="M3.5 5.5L7 9l3.5-3.5" className="pointer-events-none absolute top-1/2 right-3 size-3 -translate-y-1/2" />
    </span>
  );
}

/** Whether the page has room for the tree beside the diff. The same width as in the class names. */
function useWide(root: HTMLElement | null) {
  const [wide, setWide] = useState(true);
  useEffect(() => {
    if (!root) return;
    const observer = new ResizeObserver(() => setWide(root.clientWidth >= 1000));
    observer.observe(root);
    return () => observer.disconnect();
  }, [root]);
  return wide;
}

const estimate = (file: ReviewFile) => Math.min(400, file.additions + file.deletions + 8) * LINE_PX;

function CodeReview<F extends ReviewFile>({ back, actions, alert, compare, options, setOptions, groups, notes, viewedIds, setViewed, line, body, askAt }: Page & Options & {
  /** Which changes to show, while the ticket is being built. */
  compare?: ReactNode;
  groups: readonly FileGroup<F>[];
  /** The reviewer's notes; null before a review. */
  notes: ReadonlyMap<string, Note[]> | null;
  viewedIds: ReadonlySet<string>; setViewed(file: F, viewed: boolean): void;
  line(files: readonly F[]): string;
  body(file: F, lines: Lines, onSettled: (id: string) => void): ReactNode;
  askAt(path: string): Ask | undefined;
}) {
  const roots = useMemo(() => changesTree(groups), [groups]);
  const ordered = useMemo(() => filesInTreeOrder(roots), [roots]);
  const review = useDiffReview({ ordered, viewedIds, setViewed, headerPx: HEADER_PX });
  const roomy = useWide(review.root);
  const phone = usePhone();
  const wide = roomy && !phone;
  const noted = useMemo(() => new Set(notes?.keys()), [notes]);
  const view: View = wide ? options.view : "unified";
  const viewed = <p className={cn("text-[13px] leading-4.5", secondary)}>{review.viewedCount} of {ordered.length} viewed</p>;
  const textButton = cn("shrink-0 rounded-sm text-[13px] leading-4.5 hover:text-foreground disabled:opacity-50", focus);
  const code = <>
      <div role="toolbar" aria-label="Diff" className="flex min-h-8.5 shrink-0 flex-wrap items-center gap-x-5 gap-y-2">
        {compare ?? viewed}
        <span className="flex-1" />
        {compare ? viewed : null}
        <button type="button" onClick={() => review.goToUnviewed(1)} disabled={review.viewedCount === ordered.length} title="Next file you haven’t viewed (N, Shift+N for the previous one)" className={cn(textButton, "text-foreground")}>Next unviewed</button>
        <button type="button" onClick={() => setOptions({ ignoreWhitespace: !options.ignoreWhitespace })} className={cn(textButton, secondary)}>{options.ignoreWhitespace ? "Show whitespace" : "Hide whitespace"}</button>
        {wide ? (
          <div role="group" aria-label="Layout" className="flex h-8.5 shrink-0 rounded-sm bg-popover p-[3px]">
            {(["unified", "split"] as const).map(id => (
              <button key={id} type="button" aria-pressed={options.view === id} onClick={() => setOptions({ view: id })}
                className={cn("h-7 rounded-[6px] px-3 text-[13px] leading-4.5", focus, options.view === id ? "bg-[var(--ting-control-active,var(--background))] font-medium text-foreground" : cn(secondary, "hover:text-foreground"))}>
                {id === "unified" ? "Unified" : "Split"}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <div className="flex flex-col gap-5 @min-[1000px]:min-h-0 @min-[1000px]:flex-1 @min-[1000px]:flex-row @min-[1000px]:gap-8">
        <ChangesTree groups={groups} roots={roots} activeId={review.activeId} viewedIds={viewedIds} noted={noted} onNavigate={review.navigateToFile} onToggleViewed={review.onToggleViewed} />
        <div ref={wide ? review.setScroller : undefined} tabIndex={-1} data-testid="code-scroller" className={cn("min-w-0 outline-none", wide && "relative flex-1 overflow-y-auto")}>
          <div className="flex flex-col gap-4 @min-[1000px]:pb-10">
            {ordered.map(file => {
              const id = fileId(file);
              return (
                <FileCard key={id} file={file} near={review.nearIds.has(id)} collapsed={review.isCollapsed(id)} viewed={viewedIds.has(id)}
                  onToggleCollapsed={review.onToggleCollapsed} onToggleViewed={review.onToggleViewed}>
                  {() => body(file, patches => <Body file={file} patches={patches} notes={notes?.get(id) ?? NO_NOTES} view={view} askAt={wide ? askAt : undefined} />, review.onBodySettled)}
                </FileCard>
              );
            })}
          </div>
        </div>
      </div>
  </>;
  if (phone) return (
    <div ref={review.setRoot} data-testid="code-changes" className="h-full">
      <PhoneFrame scroller={review.setScroller} bar={actions.length > 0 && <Buttons actions={actions} />}>
        <PhoneHeader back={back} title="Code changes" sub={line(ordered)} alert={alert} />
        {code}
      </PhoneFrame>
    </div>
  );
  return (
    <div ref={review.setRoot} onKeyDown={review.onKeyDown} data-testid="code-changes" className="@container h-full">
      <div ref={wide ? undefined : review.setScroller} className={cn("relative h-full", wide ? "overflow-hidden" : "overflow-y-auto")}>
        <div className={cn(frame, "gap-5 @min-[1000px]:h-full @min-[1000px]:pb-0")}>
          <PageHeader back={back} title="Code changes" sub={line(ordered)} alert={alert} actions={actions.length > 0 && <Buttons actions={actions} />} />
          {code}
        </div>
      </div>
    </div>
  );
}

function Body({ file, patches, notes, view, askAt }: { file: ReviewFile; patches: readonly string[]; notes: readonly Note[]; view: View; askAt: ((path: string) => Ask | undefined) | undefined }) {
  const send = askAt?.(file.path);
  // The page builds `send` on every scroll step, and the lines must not follow each of them.
  const latest = useRef(send);
  useEffect(() => { latest.current = send; });
  const ask = useCallback<Ask>(async (quote, question) => {
    await latest.current!(quote, question);
    toast.success("Sent to the thread");
  }, []);
  return <CodeLines path={file.path} patches={patches} notes={notes} view={view} ask={send && ask} />;
}

function FileCard<F extends ReviewFile>({ file, near, collapsed, viewed, onToggleCollapsed, onToggleViewed, children }: {
  file: F; near: boolean; collapsed: boolean; viewed: boolean; onToggleCollapsed(id: string): void; onToggleViewed(file: F, viewed: boolean): void; children(): ReactNode;
}) {
  const id = fileId(file);
  const common = { "data-path": id, "data-collapsed": collapsed, "aria-label": file.path, "data-testid": "code-file" };
  // Files far from the view are empty boxes of about the right height.
  if (!near) return <section {...common} className="shrink-0 rounded-lg border border-border" style={{ height: HEADER_PX + 2 + (collapsed ? 0 : estimate(file)) }} />;
  const dir = file.path.split("/").at(-2);
  return (
    <section {...common} className="shrink-0 overflow-clip rounded-lg border border-border">
      <header className="sticky top-0 z-10 flex h-11 items-center gap-2.5 bg-popover px-4 text-[13px] leading-4.5">
        <button type="button" data-section-toggle="" aria-expanded={!collapsed} title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path} onClick={() => onToggleCollapsed(id)}
          className={cn("flex h-full min-w-0 flex-1 items-center gap-2.5 text-left", focusInside)}>
          <span className="truncate font-semibold">{nameOf(file.path)}</span>
          <span className={cn("min-w-0 shrink-[999] truncate", secondary)}>{[dir, file.previousPath && `was ${file.previousPath}`].filter(Boolean).join(" · ")}</span>
        </button>
        {!file.binary && <>
          <span className="shrink-0 text-success">+{file.additions}</span>
          <span className="shrink-0 text-destructive">−{file.deletions}</span>
        </>}
        <label className={cn("flex shrink-0 cursor-pointer items-center gap-[7px] rounded-sm pl-2.5 select-none has-focus-visible:ring-2 has-focus-visible:ring-ring", secondary)}>
          <input type="checkbox" checked={viewed} onChange={e => onToggleViewed(file, e.target.checked)} aria-label={`Viewed ${file.path}`} data-testid="code-viewed" className="sr-only" />
          <Checkbox checked={viewed} />Viewed
        </label>
      </header>
      {!collapsed && <div style={{ contentVisibility: "auto", containIntrinsicSize: `auto ${estimate(file)}px` }}>{children()}</div>}
    </section>
  );
}
