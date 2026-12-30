import { experimental_useRpcMutation, experimental_useRpcQuery, useBbNavigate, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { useState, useEffect, useRef } from "react";
import { exportPlan, unmergedPull, type deletion } from "../backlog";
import { rpcContract } from "../rpc";
import { efforts, type Effort } from "../effort";
import { approvedSpecialists, defaultSpecialists, INTERFACE_SKILL } from "../execution-skills";
import { eligible, mergeBefore, runnable } from "../states";
import { approve } from "./approve";
import { setupPrompt } from "./setup-prompt";
import { PANEL_PATH } from "./route";
import { DocsToggle } from "./DocsToggle";
import { useGrillMode } from "./useGrillMode";
import { reviewText, sharedPath, specView, ticketView } from "./shared";
import { Button } from "./ui";

type Projects = PluginRpcResult<typeof rpcContract.projects>;
type Spec = PluginRpcResult<typeof rpcContract.backlog>[number];
type Ticket = Spec["tickets"][number];
const field = "w-full rounded-md border border-border bg-popover px-3 py-2 text-sm text-foreground focus:border-ring";

export function SharedBoard({ project, projects, path, children }: {
  project: string; projects: Projects; path: string; children: (props: SharedProps) => React.ReactNode;
}) {
  const { data, error } = experimental_useRpcQuery({ contract: rpcContract, method: "backlog", input: null });
  const { withDocs, setWithDocs, skill } = useGrillMode();
  const selected = path.split("/")[2];
  const navigate = useBbNavigate();
  const open = (id?: number) => navigate.toPluginPanel(PANEL_PATH, { subPath: sharedPath(project, id ? String(id) : null) });
  const [targetProject, setTargetProject] = useState(project);
  const [strategy, setStrategy] = useState<Spec["strategy"]>("single");
  const [exporting, setExporting] = useState(false);
  const [editingSpec, editSpec] = useState<Spec | null>(null);
  const saveSpec = experimental_useRpcMutation({ contract: rpcContract, method: "saveSpec" });
  const plan = experimental_useRpcMutation({ contract: rpcContract, method: "planSpec" });
  const link = experimental_useRpcMutation({ contract: rpcContract, method: "linkSpecPr" });
  const [linking, setLinking] = useState<string | null>(null);
  const current = projects.find(p => p.id === project);
  const spec = data?.find(s => String(s.id) === selected);
  const message = error ?? saveSpec.error ?? plan.error;
  const alert = message && <p role="alert" className="text-sm text-destructive">{message.message}</p>;
  if (selected === "new" || editingSpec) return (
    <div className="mx-auto flex h-full max-w-[640px] flex-col gap-4 overflow-y-auto px-6 py-9">
      <h1 className="text-xl font-semibold">{editingSpec ? "Edit spec" : "New spec"}</h1>
      {alert}
      <Editor initial={editingSpec ?? undefined} pending={saveSpec.isPending}
        cancel={() => { setStrategy("single"); editingSpec ? editSpec(null) : open(); }}
        submit={fields => saveSpec.mutate({ ...fields, strategy: editingSpec?.strategy ?? strategy, planningProject: targetProject, ...(editingSpec && { id: editingSpec.id, revision: editingSpec.revision }) })
          .then(s => {
            setStrategy("single");
            editSpec(null);
            navigate.toPluginPanel(PANEL_PATH, { subPath: sharedPath(targetProject, String(s.id)) });
          }).catch(() => undefined)}>
        <label className="text-sm">Default project
          <select className={field} value={targetProject} onChange={e => setTargetProject(e.target.value)}>
            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        {!editingSpec && <label className="text-sm">Pull request strategy
          <select className={field} value={strategy} onChange={e => setStrategy(e.target.value === "stacked" ? "stacked" : "single")}>
            <option value="single">Single PR per repository</option>
            <option value="stacked">Spec PR + one PR per ticket into it</option>
          </select>
        </label>}
        {editingSpec && <p className="text-xs text-muted-foreground">Existing ticket assignments stay unchanged.</p>}
      </Editor>
    </div>
  );
  if (!spec) return (
    <div className="mx-auto flex h-full max-w-[640px] flex-col justify-center gap-3 overflow-y-auto p-6 text-sm text-muted-foreground">
      {alert}
      <p className="text-center">{!data ? "Loading specs…" : selected ? "Spec not found." : data.length ? "Pick a spec on the left." : "No specs found. Choose New spec to get started."}</p>
      <details className="rounded-lg border border-border px-4 py-3">
        <summary className="cursor-pointer font-medium">Set up skills and import .scratch</summary>
        <p className="my-3 text-xs leading-5 text-muted-foreground">
          Copy this prompt into a project thread in {current?.name}. It previews local plans before sharing them across this bb server.
          Existing files stay in place.
        </p>
        <textarea readOnly aria-label="Setup and migration prompt" className={field} rows={9}
          value={setupPrompt(project)} onFocus={e => e.currentTarget.select()} />
      </details>
    </div>
  );
  const linkKey = project + "/" + spec.id;
  const showLink = linking === linkKey;
  const planning = projects.find(p => p.id === spec.planningProject) ?? current;
  return <SharedActions spec={spec} project={project} projects={projects} ticket={path.split("/")[3]}>
    {props => children({
      ...props,
      heading: <>
        {spec.strategy === "stacked" && <span className="text-xs text-muted-foreground" title="Each ticket gets its own PR into the spec PR">Spec PR + ticket PRs</span>}
        {spec.pulls.map(p => <a className="text-sm underline" key={p.repository} title={p.branch}
          href={`https://github.com/${p.repository}/pull/${p.number}`} target="_blank" rel="noreferrer">
          {p.repository}#{p.number}
        </a>)}
        {spec.docsPr ? <a className="text-sm underline" href={spec.docsPr} target="_blank" rel="noreferrer">
          {spec.strategy === "stacked" ? "Planning PR" : "Spec PR"} #{spec.docsPr.split("/").pop()}
        </a> : spec.docsCommit && <span className="text-sm text-muted-foreground">Planning docs pending · retry publish-docs in the spec thread</span>}
        {spec.pullRequests.filter(p => p.url !== spec.docsPr && !spec.pulls.some(o => o.repository === p.repository && o.number === p.number)).map(p =>
          <a className="text-sm underline" key={p.url} href={p.url} target="_blank" rel="noreferrer">{p.repository}#{p.number}</a>)}
        {!spec.thread && <DocsToggle withDocs={withDocs} onChange={setWithDocs} />}
        <Button variant="secondary" disabled={plan.isPending} onClick={() => spec.thread ? navigate.toThread(spec.thread)
          : plan.mutate({ id: spec.id, project: planning?.id ?? project, skill }).then(id => navigate.toThread(id)).catch(() => undefined)}>
          {spec.thread ? "Open spec thread" : `Plan in ${planning?.name}`}
        </Button>
      </>,
      specActions: <>
        <Button variant="secondary" onClick={() => { setTargetProject(planning?.id ?? project); editSpec(spec); }}>Edit spec</Button>
        <Button variant="ghost" onClick={() => setExporting(!exporting)}>{exporting ? "Hide export" : "Export Markdown"}</Button>
        {!spec.pulls.some(p => p.project === project) &&
          <Button variant="ghost" onClick={() => setLinking(showLink ? null : linkKey)}>{showLink ? "Cancel" : "Link PR"}</Button>}
        <DeleteItem spec={spec} project={project} />
      </>,
      extra: <>{alert}<Workflow key={spec.id} spec={spec} />{showLink && <form key={linkKey} className="space-y-2" onSubmit={e => {
        e.preventDefault();
        const url = String(new FormData(e.currentTarget).get("url"));
        link.mutate({ id: spec.id, revision: spec.revision, project, url }).then(() => setLinking(null)).catch(() => undefined);
      }}>
        <label className="text-sm">{spec.strategy === "stacked" ? "Use this PR as the spec PR" : "Publish tickets to this PR"} in {current?.name}.
          <input required type="url" name="url" placeholder="https://github.com/owner/repo/pull/123" className={field} />
        </label>
        {link.error && <p role="alert" className="text-sm text-destructive">{link.error.message}</p>}
        <Button variant="secondary" type="submit" disabled={link.isPending}>Link PR</Button>
      </form>}{props.extra}{exporting && <textarea aria-label="Export Markdown" className={field} readOnly rows={8}
        onFocus={e => e.currentTarget.select()} value={exportPlan(spec)} />}</>,
    })}
  </SharedActions>;
}

export type SharedProps = {
  data: ReturnType<typeof specView>;
  heading: React.ReactNode;
  specActions: React.ReactNode;
  add: React.ReactNode;
  extra: React.ReactNode;
  implement(id: string): void;
  panel?: {
    project: string;
    detail: ReturnType<typeof ticketView>;
    specialists: string[];
    effort: string | null;
    actions: React.ReactNode;
    /** Approve this ticket and the spec as shown, before starting work on it. */
    approve(): Promise<void>;
    editor?: React.ReactNode;
    result: string | null;
  };
};

function Editor({ initial, submit, cancel, pending, children, ticket = false }: {
  ticket?: boolean;
  initial?: { title: string; body: string }; submit(fields: { title: string; body: string }): void;
  cancel?: () => void; pending: boolean; children?: React.ReactNode;
}) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [body, setBody] = useState(initial?.body ?? "");
  return <form className="flex flex-col gap-3" onSubmit={e => { e.preventDefault(); submit({ title, body }); }}>
    <input aria-label="Title" className={field} value={title} onChange={e => setTitle(e.target.value)} placeholder="Title" required maxLength={200} />
    <textarea aria-label="Description" className={field} rows={ticket ? 5 : 10} value={body} onChange={e => setBody(e.target.value)} placeholder="Describe the work in Markdown" maxLength={60000} />
    {children}
    <div className="flex justify-end gap-2">
      {cancel && <Button variant="ghost" onClick={cancel}>Cancel</Button>}
      <Button variant="primary" type="submit" disabled={!title.trim() || pending}>Save {ticket ? "ticket" : "spec"}</Button>
    </div>
  </form>;
}

function SharedActions({ spec, projects, project, ticket, children }: {
  spec: Spec; projects: Projects; project: string; ticket?: string;
  children: (props: Omit<SharedProps, "heading" | "specActions">) => React.ReactNode;
}) {
  const [editing, edit] = useState<Ticket | "new" | null>(null);
  const save = experimental_useRpcMutation({ contract: rpcContract, method: "saveTicket" });
  const { data: slots } = experimental_useRpcQuery({ contract: rpcContract, method: "slots", input: null });
  const run = experimental_useRpcMutation({ contract: rpcContract, method: "runTicket" });
  const stop = experimental_useRpcMutation({ contract: rpcContract, method: "stopTicket" });
  const [refused, setRefused] = useState<Error | null>(null);
  const error = save.error ?? refused ?? run.error ?? stop.error;
  const editor = (t?: Ticket) => <Editor ticket key={t?.id ?? "new"} initial={t} pending={save.isPending} cancel={() => edit(null)}
    submit={fields => save.mutate({ ...fields, ...(t && { id: t.id, revision: t.revision }), spec: spec.id, project: target || null, status, after, specialists, effort })
      .then(() => edit(null)).catch(() => undefined)}>
    <div className="flex flex-col gap-2">
      <select aria-label="Implementation project" className={field} disabled={!!t?.pr} value={target} onChange={e => setTarget(e.target.value)}>
        <option value="">Unassigned</option>
        {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <select aria-label="Dependency" className={field} value={after ?? ""} onChange={e => setAfter(Number(e.target.value) || null)}>
        <option value="">No dependency</option>
        {spec.tickets.filter(item => item.id !== t?.id).map(item =>
          <option key={item.id} value={item.id}>After T-{item.id} · {item.title}</option>)}
      </select>
      <select aria-label="Status" className={field} value={status} onChange={e => setStatus(e.target.value as Ticket["status"])}>
        <option value="todo">To do</option><option value="ready">Ready</option><option value="review">Review</option><option value="done">Done</option>
      </select>
      <select aria-label="Effort" className={field} value={effort ?? ""} onChange={e => setEffort(efforts.find(level => level === e.target.value) ?? null)}>
        <option value="">Effort from the Implementer reasoning setting</option>
        {efforts.map(level => <option key={level} value={level}>Effort {level}</option>)}
      </select>
      {(approved.length + unapproved.length > 0 || offersCheck) && <fieldset className="flex flex-col gap-1 rounded-md border border-border px-3 py-2 text-sm">
        <legend className="px-1 text-xs text-muted-foreground">Specialists</legend>
        {approved.map(s => <label key={s.name} className="flex items-center gap-2 py-1">
          <input type="checkbox" checked={specialists.includes(s.name)}
            onChange={e => setSpecialists(e.target.checked ? [...specialists, s.name] : specialists.filter(name => name !== s.name))} />
          <span className="min-w-0 flex-1 wrap-anywhere">{s.name}</span>
          <span className="text-xs text-muted-foreground">{s.stage === "implement" ? "Implement" : "Review"}</span>
        </label>)}
        {offersCheck && <label className="flex items-center gap-2 py-1">
          <input type="checkbox" checked={namesCheck}
            onChange={e => setSpecialists(e.target.checked ? [...specialists, INTERFACE_SKILL] : specialists.filter(name => name !== INTERFACE_SKILL))} />
          <span className="min-w-0 flex-1 wrap-anywhere">{INTERFACE_SKILL}</span>
          <span className="text-xs text-muted-foreground">{checkOff ? "Off in this project" : "Review"}</span>
        </label>}
        {unapproved.map(name => <label key={name} className="flex items-center gap-2 py-1">
          <input type="checkbox" checked onChange={() => setSpecialists(specialists.filter(other => other !== name))} />
          <span className="min-w-0 flex-1 wrap-anywhere">{name}</span>
          <span className="text-xs text-destructive">Not approved</span>
        </label>)}
        {unapproved.length > 0 && <p role="status" className="text-xs text-muted-foreground">
          Runs stop until you untick these or approve them in the implementation project’s settings.</p>}
      </fieldset>}
    </div>
  </Editor>;
  const [after, setAfter] = useState<number | null>(null);
  const [target, setTarget] = useState("");
  const [specialists, setSpecialists] = useState<string[]>([]);
  const [effort, setEffort] = useState<Effort | null>(null);
  const config = projects.find(p => p.id === target)?.tracker?.specialists ?? defaultSpecialists;
  const approved = approvedSpecialists(config.skills);
  const namesCheck = specialists.includes(INTERFACE_SKILL);
  const checkOff = config.interfaceCheck === "off";
  const offersCheck = namesCheck || !checkOff;
  const unapproved = specialists.filter(name => name !== INTERFACE_SKILL && !approved.some(s => s.name === name));
  const [status, setStatus] = useState<Ticket["status"]>("todo");
  function begin(t?: Ticket) {
    setAfter(t?.after ?? null);
    setTarget(t ? t.project ?? "" : spec.planningProject ?? project);
    setStatus(t?.status ?? "todo");
    setSpecialists(t?.specialists ?? []);
    setEffort(t?.effort ?? null);
    edit(t ?? "new");
  }
  useEffect(() => { edit(null); }, [ticket]);
  const selected = spec.tickets.find(t => "T-" + t.id === ticket);
  const implement = (id: string) => {
    const t = spec.tickets.find(t => "T-" + t.id === id);
    if (t && !run.isPending) void approveTicket(t).then(() => run.mutate({ id: t.id, revision: t.revision })).catch(() => undefined);
  };
  async function approveTicket(t: Ticket) {
    setRefused(null);
    try {
      await approve(spec, [t]);
    } catch (reason) {
      setRefused(reason instanceof Error ? reason : Error(String(reason)));
      throw reason;
    }
  }
  const detail = selected && ticketView(spec, selected, projects);
  const alert = error && <p role="alert" className="text-sm text-destructive">{error.message}</p>;
  return children({
    data: specView(spec, projects), implement,
    add: <Button variant="primary" disabled={!!editing} onClick={() => begin()}>Add ticket</Button>,
    extra: <>{alert}{editing === "new" && editor()}</>,
    panel: selected && detail ? {
      project: selected.project ?? project, detail, approve: () => approveTicket(selected), specialists: selected.specialists, effort: selected.effort, result: reviewText(selected, selected.result),
      editor: editing && editing !== "new" && editing.id === selected.id ? <div className="overflow-y-auto p-5">{alert}{editor(editing)}</div> : undefined,
      actions: <>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {projects.find(p => p.id === selected.project)?.name ?? (selected.project ? "Missing project" : "Unassigned")}
        </span>
        {selected.running ? <Button variant="secondary" disabled={stop.isPending}
          onClick={() => stop.mutate({ id: selected.id }).catch(() => undefined)}>Stop</Button> : <>
          <DeleteItem key={selected.id} spec={spec} project={project} ticket={selected} />
          <Button variant="secondary" onClick={() => begin(selected)}>Edit</Button>
          {(detail.status === "ready" || detail.status === "failed") && <Button variant="primary" disabled={run.isPending}
            onClick={() => implement(detail.id)}>{detail.status === "failed" ? "Retry" : slots && slots.used >= slots.max ? "Queue" : "Implement"}</Button>}
        </>}
      </>,
    } : undefined,
  });
}

type Deletion = ReturnType<typeof deletion.parse>;

function DeleteItem({ project, spec, ticket }: { project: string; spec: Spec; ticket?: Ticket }) {
  const navigate = useBbNavigate();
  const dialog = useRef<HTMLDialogElement>(null);
  const remove = experimental_useRpcMutation({ contract: rpcContract, method: "deleteBacklogItem" });
  const [confirmation, setConfirmation] = useState<{ target: Deletion; title: string }>();
  const [error, setError] = useState("");
  const running = ticket ? ticket.running : spec.tickets.some(t => t.running);
  const label = ticket ? "Delete ticket" : "Delete spec";

  useEffect(() => {
    if (confirmation) dialog.current?.showModal();
  }, [confirmation]);

  function ask() {
    // Capture the exact scope at click time, before any subsequent backlog refresh.
    const target: Deletion = ticket
      ? { kind: "ticket", spec: spec.id, id: ticket.id, revision: ticket.revision }
      : { kind: "spec", id: spec.id, revision: spec.revision, tickets: spec.tickets.map(({ id, revision }) => ({ id, revision })) };
    setConfirmation({ target, title: ticket?.title ?? spec.title });
    setError("");
  }

  async function confirm(target: Deletion) {
    try {
      await remove.mutate(target);
      dialog.current?.close();
      navigate.toPluginPanel(PANEL_PATH, {
        subPath: sharedPath(project, target.kind === "ticket" ? String(target.spec) : null), replace: true,
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  const target = confirmation?.target;
  const count = target?.kind === "spec" ? target.tickets.length : 0;
  return <>
    <Button variant="ghost" className="text-destructive" onClick={ask} disabled={running}
      title={running ? "Stop queued or running tickets first" : label}>{label}</Button>
    <dialog ref={dialog} aria-label={label} onClose={() => setConfirmation(undefined)} onCancel={event => { if (remove.isPending) event.preventDefault(); }}
      className="m-auto w-[400px] max-w-[90vw] rounded-xl border border-border bg-popover p-5 text-foreground shadow-xl backdrop:bg-black/40">
      {target && <div className="flex flex-col gap-3 text-left text-sm">
        <h2 className="text-base font-semibold">Delete {target.kind === "spec" ? "S" : "T"}-{target.id}
          {count > 0 && ` and ${count} ${count === 1 ? "ticket" : "tickets"}`}?</h2>
        <p className="break-words font-medium">{confirmation.title}</p>
        <p className="text-muted-foreground">This permanently removes the {target.kind}{count > 0 && " and its tickets"} from
          the shared Ting backlog across all projects. Threads, worktrees, files and GitHub PRs stay unchanged.</p>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={remove.isPending} onClick={() => dialog.current?.close()}>Cancel</Button>
          <Button variant="primary" className="bg-destructive text-white hover:bg-destructive/90"
            disabled={remove.isPending || !!error || running} onClick={() => confirm(target)}>Confirm delete</Button>
        </div>
      </div>}
    </dialog>
  </>;
}

function Workflow({ spec }: { spec: Spec }) {
  const request = experimental_useRpcMutation({ contract: rpcContract, method: "manageSpec" });
  const [choosing, choose] = useState(false);
  const [refused, setRefused] = useState<Error | null>(null);
  const error = refused ?? request.error;
  const [limit, setLimit] = useState(1);
  const session = spec.manager;
  const tickets = spec.tickets.filter(eligible);
  const next = tickets.find(t => runnable(spec, t));
  const active = spec.tickets.some(t => t.running);
  const ahead = spec.strategy === "stacked" ? tickets.map(t => unmergedPull(spec.tickets, t)).find(Boolean) : undefined;
  const elsewhere = next ? undefined : tickets.map(t => mergeBefore(spec, t)).find(Boolean);
  const merge = ahead ? `T-${ahead.id} has an open PR. It must merge before the next ticket.`
    : elsewhere && `Merge PR #${elsewhere.split("/").pop()} to continue.`;
  const reviewing = spec.state.state === "Final review";
  // Nothing is left to start, so what stopped is the final review.
  const reviewStopped = spec.state.state === "Stopped" && spec.tickets.every(t => t.status === "done");
  // After the last ticket, and while a pull request holds up the rest, the spec's own line says what happens.
  const following = ["Fixing checks", "Ready to merge"].includes(spec.state.state) || (spec.state.state === "Needs you" && spec.tickets.every(t => t.status === "done"));
  if (!reviewing && !reviewStopped && !following && !spec.reviewTurnedDown && ((!spec.thread && !elsewhere) || (!session && !next && !merge))) return null;
  const control = (action: "start" | "next" | "pause" | "stop") => {
    const selection = action === "next" && next ? [next] : action === "start" ? tickets : [];
    setRefused(null);
    // Until there is an approval page, starting is what approves the plan.
    const approved = action === "next" || action === "start" ? approve(spec, selection) : Promise.resolve();
    void approved.then(() => request.mutate({ id: spec.id, revision: spec.revision, action, limit,
      tickets: selection.map(({ id, revision }) => ({ id, revision })) }).then(() => choose(false)).catch(() => undefined),
      reason => setRefused(reason instanceof Error ? reason : Error(String(reason))));
  };
  const approveReview = () => {
    setRefused(null);
    // Approving the spec as it is lets a stopped final review go on, or accepts findings closed without a fix.
    void approve(spec, []).catch(reason => setRefused(reason instanceof Error ? reason : Error(String(reason))));
  };
  return <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
    {session && !session.paused ? <>
      <span className="flex-1">{session.message || "Spec running"} · {session.remaining} left to start · {session.limit} at a time</span>
      <Button size="sm" variant="secondary" disabled={request.isPending} onClick={() => control("pause")}>Pause</Button>
    </> : <>
      <span className="flex-1">{spec.state.state === "Needs you" || reviewing || reviewStopped || following ? spec.state.line : session?.message || merge || (spec.state.state === "Stopped" ? spec.state.line : "Ticket by ticket")}</span>
      {reviewStopped && <Button size="sm" variant="secondary" onClick={approveReview}>Run final review</Button>}
      {spec.reviewTurnedDown && <Button size="sm" variant="secondary" onClick={approveReview}>Accept without changes</Button>}
      {!active && next && !choosing && <Button size="sm" variant="secondary" onClick={() => choose(true)}>Start spec</Button>}
      {choosing && next && !active && <div className="flex w-full flex-wrap items-center gap-2 rounded-lg border border-border p-3">
        <p className="w-full font-medium text-foreground">How should this spec run?</p>
        <p className="w-full">Ask after T-{next.id}, or run {tickets.map(t => "T-" + t.id).join(", ")} until blocked or finished. PR approval and merge stay with you.</p>
        <Button size="sm" variant="primary" disabled={request.isPending} onClick={() => control("next")}>Run T-{next.id} and ask</Button>
        <Button size="sm" variant="secondary" disabled={request.isPending} onClick={() => control("start")}>Run automatically</Button>
        <select aria-label="Automatic parallelism" value={limit} onChange={e => setLimit(Number(e.target.value))}>
          {[1, 2, 3].map(n => <option key={n} value={n}>{n} at a time</option>)}
        </select>
        <Button size="sm" variant="ghost" onClick={() => choose(false)}>Cancel</Button>
      </div>}
    </>}
    {(reviewing || (session && (!session.paused || active))) && <Button size="sm" variant="ghost" disabled={request.isPending} onClick={() => control("stop")}>Stop spec</Button>}
    {error && <p className="w-full text-destructive" role="alert">{error.message}</p>}
  </div>;
}
