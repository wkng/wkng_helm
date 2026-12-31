// The forms that write a spec or a ticket, and the question before one is deleted.
// The new spec and edit pages follow board 6 of the Paper page "Ting board · all states".
import { experimental_Diff as Diff, experimental_ProviderModelPicker as ProviderModelPicker, experimental_useRpcMutation, experimental_useRpcQuery, useBbNavigate, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { deletion } from "../backlog";
import { ticketFields, withTicketFields, type TicketFields } from "../board";
import { efforts } from "../effort";
import { approvedSpecialists, defaultSpecialists, INTERFACE_SKILL } from "../execution-skills";
import type { ModelChoice } from "../model-choice";
import { rpcContract } from "../rpc";
import { asks } from "../states";
import { textPatch } from "../text-patch";
import { chooseModels } from "./approve";
import { Glyph, secondary } from "./Overview";
import { clash, specHeading, ticketHeading, type Spec, type Ticket } from "./page";
import { Back, buttonLook, PageFrame } from "./PageParts";
import { PANEL_PATH } from "./route";
import { modelText, picked, unconfirmed } from "./run";
import { sharedPath } from "./shared";
import { Button, keepEscape } from "./ui";
import { useGrillMode } from "./useGrillMode";

export type Projects = PluginRpcResult<typeof rpcContract.projects>;
export const field = "w-full rounded-md border border-border bg-popover px-3 py-2 text-sm text-foreground focus:border-ring";

const body = "text-[var(--ting-text-body,var(--foreground))]";
/** A field of the edit pages, below its name. */
const box = "w-full rounded-md border border-input bg-popover px-3.5 py-3 text-[14px] leading-5.5 text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** A choice that reads as a line of text: "Project wkng_helm ⌄". */
function Choice({ label, value, options, onChange, disabled }: {
  label: string; value: string; options: readonly (readonly [value: string, text: string])[]; onChange(value: string): void; disabled?: boolean;
}) {
  return (
    <label className="flex min-w-0 items-center gap-2 text-[13px] leading-4.5">
      <span className={cn("shrink-0", secondary)}>{label}</span>
      <span className="relative flex min-w-0 items-center rounded-sm focus-within:ring-2 focus-within:ring-ring">
        <select value={value} disabled={disabled} onChange={e => onChange(e.target.value)}
          className="max-w-75 min-w-0 appearance-none truncate bg-transparent pr-5.5 font-medium outline-none [field-sizing:content] disabled:opacity-50">
          {options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
        </select>
        <Glyph d="M3.5 5.5L7 9l3.5-3.5" className="pointer-events-none absolute right-0" />
      </span>
    </label>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="flex flex-col gap-2"><span className={cn("text-[13px] leading-4.5", secondary)}>{label}</span>{children}</label>;
}

const Problem = ({ error }: { error: Error | null }) => error && <p role="alert" className="text-[14px] leading-5 text-destructive">{error.message}</p>;
const projectChoices = (projects: Projects) => projects.map(p => [p.id, p.name] as const);

/** A box for an idea. It opens a planning thread, where an agent asks what is unclear and writes the spec. */
export function NewSpec({ project, projects }: { project: string; projects: Projects }) {
  const navigate = useBbNavigate();
  const [idea, setIdea] = useState("");
  const [target, setTarget] = useState(project);
  const { withDocs, setWithDocs, skill } = useGrillMode();
  const start = experimental_useRpcMutation({ contract: rpcContract, method: "newIdea" });
  const ready = idea.trim() !== "" && !start.isPending;
  const submit = () => {
    if (ready) start.mutate({ project: target, shared: true, idea: idea.trim(), skill }).then(({ threadId }) => navigate.toThread(threadId)).catch(() => undefined);
  };
  return (
    <PageFrame gap="@min-[1000px]:gap-7" title="New spec" back={<Back label="Specs" onClick={() => navigate.toPluginPanel(PANEL_PATH, { subPath: "" })} />} alert={<Problem error={start.error} />}>
      <form className="flex max-w-190 flex-col gap-5" onSubmit={e => { e.preventDefault(); submit(); }}>
        <div className="flex flex-col gap-8 rounded-[14px] border border-input bg-popover p-5 has-[textarea:focus-visible]:ring-2 has-[textarea:focus-visible]:ring-ring">
          <textarea autoFocus required aria-label="What do you want to build?" placeholder="What do you want to build?" maxLength={4000} value={idea} onChange={e => setIdea(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); } }}
            className="min-h-26 w-full resize-none bg-transparent text-[16px] leading-6.5 outline-none [field-sizing:content] placeholder:text-[var(--ting-text-secondary,var(--muted-foreground))]" />
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-3">
              <Choice label="Project" value={target} onChange={setTarget} options={projectChoices(projects)} />
              <Choice label="Update docs" value={withDocs ? "yes" : "no"} onChange={value => setWithDocs(value === "yes")} options={[["yes", "Yes"], ["no", "No"]]} />
            </div>
            <button type="submit" disabled={!ready} className={buttonLook(true)}>Start planning</button>
          </div>
        </div>
        <p className={cn("text-[14px] leading-5", secondary)}>Already talking to an agent about it? Write “make this a Ting spec” in that thread.</p>
      </form>
    </PageFrame>
  );
}

/** Cancel and Save, in the header of the page whose form is `form`. */
function FormActions({ form, disabled, cancel }: { form: string; disabled: boolean; cancel(): void }) {
  return <>
    <button type="button" onClick={cancel} className={buttonLook()}>Cancel</button>
    <button type="submit" form={form} disabled={disabled} className={buttonLook(true)}>Save</button>
  </>;
}

/** Someone else saved while this form was open. The user's text stays until they choose. */
function Clash({ what, patch, keep, take }: { what: "spec" | "ticket"; patch: string; keep(): void; take(): void }) {
  return (
    <section role="alert" className="flex max-w-215 flex-col gap-3 rounded-lg bg-popover px-4.5 py-3.5">
      <div className="flex flex-col gap-0.5 text-[14px] leading-5">
        <p className="font-semibold">This {what} changed while you were editing</p>
        <p className={secondary}>Your text is still here and is not saved. This is what the other change did.</p>
      </div>
      <div className="max-h-80 overflow-y-auto"><Diff patch={patch} path={`${what}.md`} /></div>
      <div className="flex flex-wrap gap-2.5">
        <button type="button" onClick={take} className={buttonLook()}>Use the other version</button>
        <button type="button" onClick={keep} className={buttonLook()}>Keep my version</button>
      </div>
    </section>
  );
}

/** What new builders or reviewers of a spec work with. Null follows the settings. */
function ModelField({ label, value, setting, places, onChange }: {
  label: string; value: ModelChoice | null; setting: ModelChoice; places: PluginRpcResult<typeof rpcContract.modelSettings>; onChange(value: ModelChoice | null): void;
}) {
  const { environmentId, hostId, providers } = places;
  const provider = providers.find(p => p.id === value?.providerId);
  return (
    <div role="group" aria-label={label} className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
      <Choice label={label} value={value ? "own" : ""} onChange={own => onChange(own ? value ?? setting : null)}
        options={[["", `From settings (${modelText(setting)})`], ["own", "Only for this spec"]]} />
      {value && <ProviderModelPicker value={value} onChange={next => onChange(picked(value, next))}
        routing={environmentId ? { kind: "environment", environmentId } : hostId ? { kind: "host", hostId } : undefined} />}
      {value && provider?.needsFullAccess && <label className="flex w-full max-w-160 items-start gap-2.5 text-[14px] leading-5">
        <input type="checkbox" required className="mt-1 shrink-0" checked={!!value.fullAccess}
          onChange={e => { const { fullAccess: _, ...rest } = value; onChange(e.target.checked ? { ...rest, fullAccess: true } : rest); }} />
        <span>Give {provider.name} full access as {label}. It has no sandbox in bb, so it can read and change anything on the machine without asking you.</span>
      </label>}
    </div>
  );
}

const specAsText = (s: Pick<Spec, "title" | "body">) => `${s.title}\n\n${s.body}`;

export function EditSpec({ spec, projects, onClose }: { spec: Spec; projects: Projects; onClose(): void }) {
  const form = useId();
  /** What this form started from. */
  const [opened, setOpened] = useState(spec);
  const [title, setTitle] = useState(spec.title);
  const [text, setText] = useState(spec.body);
  const [target, setTarget] = useState(spec.planningProject ?? "");
  const [builder, setBuilder] = useState(spec.builder);
  const [reviewer, setReviewer] = useState(spec.reviewer);
  /** The models this form started from, so that it only saves what the user changed here. */
  const [before] = useState({ builder: spec.builder, reviewer: spec.reviewer });
  // Tickets are built on the machine of their own project.
  const settings = experimental_useRpcQuery({ contract: rpcContract, method: "modelSettings", input: { project: spec.tickets.find(t => t.project)?.project ?? spec.planningProject } });
  const saveText = experimental_useRpcMutation({ contract: rpcContract, method: "saveSpec" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const clashes = !saving && clash(opened, spec);
  const open = [builder, reviewer].some(choice => unconfirmed(choice, settings.data?.providers ?? []));
  async function save() {
    setSaving(true);
    setError(null);
    try {
      const changed = (from: ModelChoice | null, to: ModelChoice | null) => JSON.stringify(from) !== JSON.stringify(to);
      const models = { ...(changed(before.builder, builder) && { builder }), ...(changed(before.reviewer, reviewer) && { reviewer }) };
      if (Object.keys(models).length) await chooseModels({ id: spec.id, ...models });
      // Saving the same text again would only disturb a run.
      if (clash(opened, { ...opened, title, body: text, planningProject: target || null }))
        await saveText.mutate({ id: spec.id, revision: spec.revision, title, body: text, ...(target && { planningProject: target }) });
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason : Error(String(reason)));
      setSaving(false);
    }
  }
  function take() {
    setOpened(spec);
    setTitle(spec.title);
    setText(spec.body);
    setTarget(spec.planningProject ?? "");
  }
  return (
    <PageFrame gap="@min-[1000px]:gap-7" title="Edit spec" heading={specHeading(spec, new Date())} back={<Back label={spec.title} onClick={onClose} />}
      alert={clashes ? <Clash what="spec" patch={textPatch(specAsText(opened), specAsText(spec))} keep={() => setOpened(spec)} take={take} /> : <Problem error={error ?? settings.error ?? null} />}
      actions={<FormActions form={form} cancel={onClose} disabled={!title.trim() || saving || clashes || open} />}>
      <form id={form} className="flex max-w-215 flex-col gap-5" onSubmit={e => {
        e.preventDefault();
        void save();
      }}>
        <Field label="Name"><input autoFocus required maxLength={200} value={title} onChange={e => setTitle(e.target.value)} className={box} /></Field>
        <Field label="Spec"><textarea maxLength={60000} value={text} onChange={e => setText(e.target.value)} className={cn(box, body, "min-h-75 [field-sizing:content]")} /></Field>
        <Choice label="Project for new tickets" value={target} onChange={setTarget} options={[...(spec.planningProject ? [] : [["", "None"] as const]), ...projectChoices(projects)]} />
        {settings.data && <div className="flex flex-col gap-3">
          <ModelField label="Builder" value={builder} setting={settings.data.builder} places={settings.data} onChange={setBuilder} />
          <ModelField label="Reviewer" value={reviewer} setting={settings.data.reviewer} places={settings.data} onChange={setReviewer} />
          <p className={cn("text-[14px] leading-5", secondary)}>Counts from the next builder or reviewer that starts. A ticket that already has a builder keeps its model, also for fixes and Retry.</p>
        </div>}
        {(spec.approved || spec.oldText) && <p className={cn("text-[14px] leading-5", secondary)}>Running tickets finish with the old text. Nothing new starts until you say so.</p>}
      </form>
    </PageFrame>
  );
}

const statusNames: Record<Ticket["status"], string> = { todo: "To do", ready: "Ready", review: "Review", done: "Done" };

/** Edits `ticket`, or adds one to the spec. */
export function TicketForm({ spec, ticket, projects, onClose }: { spec: Spec; ticket?: Ticket; projects: Projects; onClose(): void }) {
  const navigate = useBbNavigate();
  const form = useId();
  const save = experimental_useRpcMutation({ contract: rpcContract, method: "saveTicket" });
  const start = (): Pick<Ticket, "title" | "after" | "project" | "status" | "specialists" | "effort"> & TicketFields => ticket
    ? { title: ticket.title, after: ticket.after, project: ticket.project, status: ticket.status, specialists: ticket.specialists, effort: ticket.effort, ...ticketFields(ticket.body) }
    : { title: "", after: null, project: spec.planningProject ?? null, status: "ready", specialists: [], effort: null, build: "", doneWhen: "" };
  /** What this form started from. */
  const [opened, setOpened] = useState(ticket);
  const [draft, setDraft] = useState(start);
  const set = (change: Partial<typeof draft>) => setDraft({ ...draft, ...change });
  const clashes = !!ticket && !!opened && !save.isPending && clash(opened, ticket);
  const asText = (t: Ticket) => [t.title, `Project: ${projects.find(p => p.id === t.project)?.name ?? "None"}`, `Waits for: ${spec.tickets.find(other => other.id === t.after)?.title ?? "Nothing"}`,
    `Status: ${statusNames[t.status]}`, `Effort: ${t.effort ?? "From settings"}`, `Specialists: ${t.specialists.join(", ") || "None"}`, "", t.body].join("\n");
  const started = ticket?.running ? Error("This ticket is running. Stop it before you edit it.") : null;
  const others = spec.tickets.filter(t => t.id !== ticket?.id);
  return (
    <PageFrame gap="@min-[1000px]:gap-7" title={ticket ? "Edit ticket" : "Add a ticket"} heading={ticket ? ticketHeading(spec, ticket, new Date()) : specHeading(spec, new Date())}
      back={<Back label={spec.title} onClick={onClose} />}
      alert={clashes ? <Clash what="ticket" patch={textPatch(asText(opened), asText(ticket))} keep={() => setOpened(ticket)} take={() => { setOpened(ticket); setDraft(start()); }} />
        : <><Problem error={started ?? save.error} />
          {save.error && ticket && asks(ticket) && ticket.run?.thread && <button type="button" onClick={() => navigate.toThread(ticket.run!.thread!)} className={cn(buttonLook(), "self-start")}>Open thread</button>}</>}
      actions={<FormActions form={form} cancel={onClose} disabled={!draft.title.trim() || save.isPending || clashes || !!started} />}>
      <form id={form} className="flex max-w-215 flex-col gap-5" onSubmit={e => {
        e.preventDefault();
        const { build, doneWhen, ...rest } = draft;
        save.mutate({ ...rest, body: withTicketFields(ticket?.body ?? "", { build, doneWhen }), spec: spec.id, ...(ticket && { id: ticket.id, revision: ticket.revision }) }).then(onClose).catch(() => undefined);
      }}>
        <Field label="Name"><input autoFocus required maxLength={200} value={draft.title} onChange={e => set({ title: e.target.value })} className={box} /></Field>
        <Field label="What to build"><textarea maxLength={50000} value={draft.build} onChange={e => set({ build: e.target.value })} className={cn(box, body, "min-h-27.5 [field-sizing:content]")} /></Field>
        <Field label="Done when"><textarea maxLength={9000} placeholder="One item per line" value={draft.doneWhen} onChange={e => set({ doneWhen: e.target.value })}
          className={cn(box, body, "min-h-27.5 [field-sizing:content] placeholder:text-[var(--ting-text-secondary,var(--muted-foreground))]")} /></Field>
        <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
          <Choice label="Project" disabled={!!ticket?.pr} value={draft.project ?? ""} onChange={project => set({ project: project || null })} options={[["", "None"], ...projectChoices(projects)]} />
          <Choice label="Waits for" value={String(draft.after ?? "")} onChange={after => set({ after: Number(after) || null })} options={[["", "Nothing"], ...others.map(t => [String(t.id), t.title] as const)]} />
          <Choice label="Status" value={draft.status} onChange={status => set({ status: status as Ticket["status"] })} options={Object.entries(statusNames)} />
          <Choice label="Effort" value={draft.effort ?? ""} onChange={level => set({ effort: efforts.find(e => e === level) ?? null })} options={[["", spec.builder ? "From the spec" : "From settings"], ...efforts.map(level => [level, level] as const)]} />
        </div>
        <Specialists config={projects.find(p => p.id === draft.project)?.tracker?.specialists ?? defaultSpecialists} chosen={draft.specialists} onChange={specialists => set({ specialists })} />
      </form>
    </PageFrame>
  );
}

function Specialists({ config, chosen, onChange }: { config: typeof defaultSpecialists; chosen: string[]; onChange(names: string[]): void }) {
  const inStages = approvedSpecialists(config.skills);
  const approved = [...new Set(inStages.map(s => s.name))].map(name => ({ name, stages: inStages.filter(s => s.name === name).map(s => s.stage === "implement" ? "Implement" : "Review").sort().join(", ") }));
  const checkOff = config.interfaceCheck === "off";
  const unapproved = chosen.filter(name => name !== INTERFACE_SKILL && !approved.some(s => s.name === name));
  const offered: { name: string; note: string; refused?: true }[] = [...approved.map(s => ({ name: s.name, note: s.stages })),
    ...(chosen.includes(INTERFACE_SKILL) || !checkOff ? [{ name: INTERFACE_SKILL, note: checkOff ? "Off in this project" : "Review" }] : []),
    ...unapproved.map(name => ({ name, note: "Not approved", refused: true as const }))];
  if (!offered.length) return null;
  return (
    <fieldset className="flex flex-col gap-1 text-[13px] leading-4.5">
      <legend className={cn("pb-2", secondary)}>Specialists</legend>
      {offered.map(({ name, note, refused }) => <label key={name} className="flex items-center gap-2 py-1">
        <input type="checkbox" checked={chosen.includes(name)} onChange={e => onChange(e.target.checked ? [...chosen, name] : chosen.filter(other => other !== name))} />
        <span className="min-w-0 wrap-anywhere">{name}</span>
        <span className={refused ? "text-destructive" : secondary}>{note}</span>
      </label>)}
      {unapproved.length > 0 && <p role="status" className={secondary}>Runs stop until you untick these or approve them in the implementation project’s settings.</p>}
    </fieldset>
  );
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
