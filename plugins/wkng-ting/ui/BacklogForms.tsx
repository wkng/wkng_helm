// The forms that write a spec or a ticket, and the question before one is deleted.
import { experimental_useRpcMutation, useBbNavigate, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState } from "react";
import type { deletion } from "../backlog";
import { efforts, type Effort } from "../effort";
import { approvedSpecialists, defaultSpecialists, INTERFACE_SKILL } from "../execution-skills";
import { rpcContract } from "../rpc";
import type { Spec, Ticket } from "./page";
import { PANEL_PATH } from "./route";
import { sharedPath } from "./shared";
import { Button, keepEscape } from "./ui";

export type Projects = PluginRpcResult<typeof rpcContract.projects>;
export const field = "w-full rounded-md border border-border bg-popover px-3 py-2 text-sm text-foreground focus:border-ring";

function FormPage({ title, error, children }: { title: string; error: Error | null; children: React.ReactNode }) {
  return (
    <div className="mx-auto flex h-full max-w-[640px] flex-col gap-4 overflow-y-auto px-6 py-9">
      <h1 className="text-xl font-semibold">{title}</h1>
      {error && <p role="alert" className="text-sm text-destructive">{error.message}</p>}
      {children}
    </div>
  );
}

/** Edits `spec`, or writes a new one. */
export function SpecForm({ spec, project, projects, onSaved, onCancel }: {
  spec?: Spec; project: string; projects: Projects; onSaved(id: number, project: string): void; onCancel(): void;
}) {
  const [target, setTarget] = useState(projects.find(p => p.id === spec?.planningProject)?.id ?? project);
  const [strategy, setStrategy] = useState<Spec["strategy"]>(spec?.strategy ?? "single");
  const save = experimental_useRpcMutation({ contract: rpcContract, method: "saveSpec" });
  return (
    <FormPage title={spec ? "Edit spec" : "New spec"} error={save.error}>
      <Editor initial={spec} pending={save.isPending} cancel={onCancel}
        submit={fields => save.mutate({ ...fields, strategy, planningProject: target, ...(spec && { id: spec.id, revision: spec.revision }) })
          .then(s => onSaved(s.id, target)).catch(() => undefined)}>
        <label className="text-sm">Default project
          <select className={field} value={target} onChange={e => setTarget(e.target.value)}>
            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        {spec ? <p className="text-xs text-muted-foreground">Existing ticket assignments stay unchanged.</p> : <label className="text-sm">Pull request strategy
          <select className={field} value={strategy} onChange={e => setStrategy(e.target.value === "stacked" ? "stacked" : "single")}>
            <option value="single">Single PR per repository</option>
            <option value="stacked">Spec PR + one PR per ticket into it</option>
          </select>
        </label>}
      </Editor>
    </FormPage>
  );
}

/** Edits `ticket`, or adds one to the spec. */
export function TicketForm({ spec, ticket, project, projects, onClose }: {
  spec: Spec; ticket?: Ticket; project: string; projects: Projects; onClose(): void;
}) {
  const save = experimental_useRpcMutation({ contract: rpcContract, method: "saveTicket" });
  const [after, setAfter] = useState(ticket?.after ?? null);
  const [target, setTarget] = useState(ticket ? ticket.project ?? "" : spec.planningProject ?? project);
  const [status, setStatus] = useState<Ticket["status"]>(ticket?.status ?? "todo");
  const [specialists, setSpecialists] = useState<string[]>(ticket?.specialists ?? []);
  const [effort, setEffort] = useState<Effort | null>(ticket?.effort ?? null);
  const config = projects.find(p => p.id === target)?.tracker?.specialists ?? defaultSpecialists;
  const inStages = approvedSpecialists(config.skills);
  const approved = [...new Set(inStages.map(s => s.name))].map(name => ({ name, stages: inStages.filter(s => s.name === name).map(s => s.stage === "implement" ? "Implement" : "Review").sort().join(", ") }));
  const namesCheck = specialists.includes(INTERFACE_SKILL);
  const checkOff = config.interfaceCheck === "off";
  const offersCheck = namesCheck || !checkOff;
  const unapproved = specialists.filter(name => name !== INTERFACE_SKILL && !approved.some(s => s.name === name));
  return (
    <FormPage title={ticket ? "Edit ticket" : "Add a ticket"} error={save.error}>
      <Editor ticket initial={ticket} pending={save.isPending} cancel={onClose}
        submit={fields => save.mutate({ ...fields, ...(ticket && { id: ticket.id, revision: ticket.revision }), spec: spec.id, project: target || null, status, after, specialists, effort })
          .then(onClose).catch(() => undefined)}>
        <div className="flex flex-col gap-2">
          <select aria-label="Implementation project" className={field} disabled={!!ticket?.pr} value={target} onChange={e => setTarget(e.target.value)}>
            <option value="">Unassigned</option>
            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <select aria-label="Dependency" className={field} value={after ?? ""} onChange={e => setAfter(Number(e.target.value) || null)}>
            <option value="">No dependency</option>
            {spec.tickets.filter(item => item.id !== ticket?.id).map(item =>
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
              <span className="text-xs text-muted-foreground">{s.stages}</span>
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
      </Editor>
    </FormPage>
  );
}

function Editor({ initial, submit, cancel, pending, children, ticket = false }: {
  ticket?: boolean;
  initial?: { title: string; body: string }; submit(fields: { title: string; body: string }): void;
  cancel?: () => void; pending: boolean; children?: React.ReactNode;
}) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [body, setBody] = useState(initial?.body ?? "");
  return <form className="flex flex-col gap-3" onSubmit={e => { e.preventDefault(); submit({ title, body }); }}>
    <input autoFocus aria-label="Title" className={field} value={title} onChange={e => setTitle(e.target.value)} placeholder="Title" required maxLength={200} />
    <textarea aria-label="Description" className={field} rows={ticket ? 5 : 10} value={body} onChange={e => setBody(e.target.value)} placeholder="Describe the work in Markdown" maxLength={60000} />
    {children}
    <div className="flex justify-end gap-2">
      {cancel && <Button variant="ghost" onClick={cancel}>Cancel</Button>}
      <Button variant="primary" type="submit" disabled={!title.trim() || pending}>Save {ticket ? "ticket" : "spec"}</Button>
    </div>
  </form>;
}

type Deletion = ReturnType<typeof deletion.parse>;

/** Asks before it deletes a spec, or one of its tickets. */
export function DeleteDialog({ project, spec, ticket, onClose }: { project: string; spec: Spec; ticket?: Ticket; onClose(): void }) {
  const navigate = useBbNavigate();
  const dialog = useRef<HTMLDialogElement>(null);
  const remove = experimental_useRpcMutation({ contract: rpcContract, method: "deleteBacklogItem" });
  // The exact scope at click time, before any subsequent backlog refresh.
  const [{ target, title }] = useState<{ target: Deletion; title: string }>(() => ({
    title: ticket?.title ?? spec.title,
    target: ticket
      ? { kind: "ticket", spec: spec.id, id: ticket.id, revision: ticket.revision }
      : { kind: "spec", id: spec.id, revision: spec.revision, tickets: spec.tickets.map(({ id, revision }) => ({ id, revision })) },
  }));
  const [error, setError] = useState("");
  const running = ticket ? ticket.running : spec.tickets.some(t => t.running);
  const label = ticket ? "Delete ticket" : "Delete spec";

  useEffect(() => dialog.current?.showModal(), []);

  async function confirm() {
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

  const count = target.kind === "spec" ? target.tickets.length : 0;
  return (
    <dialog ref={dialog} aria-label={label} onClose={onClose} onKeyDown={keepEscape} onCancel={event => { if (remove.isPending) event.preventDefault(); }}
      className="m-auto w-[400px] max-w-[90vw] rounded-xl border border-border bg-popover p-5 text-foreground shadow-xl backdrop:bg-black/40">
      <div className="flex flex-col gap-3 text-left text-sm">
        <h2 className="text-base font-semibold">Delete {target.kind === "spec" ? "S" : "T"}-{target.id}
          {count > 0 && ` and ${count} ${count === 1 ? "ticket" : "tickets"}`}?</h2>
        <p className="break-words font-medium">{title}</p>
        <p className="text-muted-foreground">This permanently removes the {target.kind}{count > 0 && " and its tickets"} from
          the shared Ting backlog across all projects. Threads, worktrees, files and GitHub PRs stay unchanged.</p>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={remove.isPending} onClick={() => dialog.current?.close()}>Cancel</Button>
          <Button variant="primary" className="bg-destructive text-white hover:bg-destructive/90"
            disabled={remove.isPending || !!error || running} onClick={() => void confirm()}>Confirm delete</Button>
        </div>
      </div>
    </dialog>
  );
}
