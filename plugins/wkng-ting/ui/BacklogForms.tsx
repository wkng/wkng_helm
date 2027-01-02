// The forms that write a spec or a ticket, and the question before one is deleted.
// The new spec and edit pages follow board 6 of the Paper page "Ting board · all states".
import { experimental_Diff as Diff, experimental_ProviderModelPicker as ProviderModelPicker, experimental_useRpcMutation, experimental_useRpcQuery, useBbNavigate, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { deletion } from "../backlog";
import { ticketFields, withTicketFields, type TicketFields } from "../board";
import { efforts } from "../effort";
import { approvedSpecialists, defaultSpecialists, installedName, INTERFACE_SKILL, isInterfaceSkill } from "../execution-skills";
import { roleNames, type ModelChoice, type SpecRole } from "../model-choice";
import { rpcContract } from "../rpc";
import { asks } from "../states";
import type { GrillSkill } from "../skill-thread";
import { textPatch } from "../text-patch";
import { chooseModels, startSpec } from "./approve";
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
const box = "w-full rounded-md border border-input bg-popover px-3.5 py-3 text-[14px] leading-5.5 text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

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
  const [models, setModels] = useState(noChoice);
  const settings = experimental_useRpcQuery({ contract: rpcContract, method: "modelSettings", input: { project: target } });
  const { busy, error, attempt } = useAttempt();
  const ready = idea.trim() !== "" && !busy && allConfirmed(models, settings.data);
  const submit = () => {
    if (ready) void attempt(async () => navigate.toThread((await startSpec({ project: target, idea: idea.trim(), skill, ...models })).threadId));
  };
  return (
    <PageFrame gap="@min-[1000px]:gap-7" title="New spec" back={<Back label="Specs" onClick={() => navigate.toPluginPanel(PANEL_PATH, { subPath: "" })} />} alert={<Problem error={error ?? settings.error ?? null} />}>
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
        {settings.data ? <RoleFields value={models} places={settings.data} onChange={setModels} /> : null}
        <p className={cn("text-[14px] leading-5", secondary)}>Already talking to an agent about it? Write “make this a Ting spec” in that thread.</p>
      </form>
    </PageFrame>
  );
}

/** Plan in chat: who leads, builds and reviews, before the planning thread opens. */
export function PlanSpec({ spec, project, skill, onClose }: { spec: Spec; project: string; skill: GrillSkill; onClose(): void }) {
  const navigate = useBbNavigate();
  const [withDocs, setWithDocs] = useState(skill === "grill-with-docs");
  const [models, setModels] = useState<Models>({ boss: spec.boss, builder: spec.builder, reviewer: spec.reviewer });
  /** The models that Ting has, so that going back after a refused start is saved too. */
  const [before, setBefore] = useState(models);
  const settings = experimental_useRpcQuery({ contract: rpcContract, method: "modelSettings", input: { project } });
  const plan = experimental_useRpcMutation({ contract: rpcContract, method: "planSpec" });
  const { busy, error, attempt, shown } = useAttempt();
  const submit = () => void attempt(async () => {
    const changed = changedModels(before, models);
    if (changed) {
      await chooseModels({ id: spec.id, ...changed });
      setBefore(models);
    }
    const thread = await plan.mutate({ id: spec.id, project, skill: withDocs ? "grill-with-docs" : "grill-me" });
    if (shown.current) navigate.toThread(thread);
  });
  return (
    <PageFrame gap="@min-[1000px]:gap-7" title="Plan in chat" heading={specHeading(spec, new Date())} back={<Back label={spec.title} onClick={onClose} />} alert={<Problem error={error ?? settings.error ?? null} />}>
      <form className="flex max-w-190 flex-col items-start gap-5" onSubmit={e => { e.preventDefault(); submit(); }}>
        {settings.data ? <RoleFields value={models} places={settings.data} onChange={setModels} /> : null}
        <Choice label="Update docs" value={withDocs ? "yes" : "no"} onChange={value => setWithDocs(value === "yes")} options={[["yes", "Yes"], ["no", "No"]]} />
        <button type="submit" disabled={busy || !allConfirmed(models, settings.data)} className={buttonLook(true)}>Start planning</button>
      </form>
    </PageFrame>
  );
}

/** Runs what the user asked for once at a time, and keeps why it failed. */
function useAttempt() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  /** Whether the form is still there. What it asked for goes on after the user leaves it, but must not close or replace what they opened since. */
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => { shown.current = false; };
  }, []);
  async function attempt(task: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (reason) {
      setError(reason instanceof Error ? reason : Error(String(reason)));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, attempt, shown };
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

type Places = PluginRpcResult<typeof rpcContract.modelSettings>;
type Models = Record<SpecRole, ModelChoice | null>;
const noChoice: Models = { boss: null, builder: null, reviewer: null };
const allConfirmed = (models: Models, places: Places | undefined) => !Object.values(models).some(choice => unconfirmed(choice, places?.providers ?? []));
const differs = (from: ModelChoice | null, to: ModelChoice | null) => JSON.stringify(from) !== JSON.stringify(to);
/** The roles whose choice is another one now, or null when there are none. */
function changedModels(before: Models, now: Models): Partial<Models> | null {
  const changed = (Object.keys(now) as SpecRole[]).filter(role => differs(before[role], now[role]));
  return changed.length ? Object.fromEntries(changed.map(role => [role, now[role]])) : null;
}

/** A choice for each role of a spec whose thread has not started. */
function RoleFields({ value, places, onChange }: { value: Models; places: Places; onChange(value: Models): void }) {
  return (
    <div className="flex flex-col gap-3">
      <ModelField role="boss" value={value.boss} unset="Claude Code, default model" first={places.builder} places={places} onChange={boss => onChange({ ...value, boss })} />
      <WorkerFields value={value} places={places} onChange={onChange} />
    </div>
  );
}

function WorkerFields({ value, places, onChange }: { value: Models; places: Places; onChange(value: Models): void }) {
  return (["builder", "reviewer"] as const).map(role => <ModelField key={role} role={role} value={value[role]} unset={`From settings (${modelText(places[role])})`} first={places[role]}
    places={places} onChange={choice => onChange({ ...value, [role]: choice })} />);
}

/** What a role of a spec works with. Null is what `unset` says. `first`: what the picker starts from. */
function ModelField({ role, value, unset, first, places, onChange }: {
  role: SpecRole; value: ModelChoice | null; unset: string; first: ModelChoice; places: Places; onChange(value: ModelChoice | null): void;
}) {
  const label = roleNames[role];
  return (
    <div role="group" aria-label={label} className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
      <Choice label={label} value={value ? "own" : ""} onChange={own => onChange(own ? value ?? first : null)} options={[["", unset], ["own", "Only for this spec"]]} />
      {value ? <Picker value={value} places={places} onChange={onChange} /> : null}
      {value ? <FullAccess role={role} value={value} places={places} onChange={onChange} /> : null}
    </div>
  );
}

/** The boss of a spec that has a thread. That thread keeps its provider, so another one needs the user's yes to a new thread. */
function LeaderField({ now, value, places, agreed, onAgree, onChange }: {
  now: ModelChoice; value: ModelChoice; places: Places; agreed: boolean; onAgree(agreed: boolean): void; onChange(value: ModelChoice): void;
}) {
  const moves = value.providerId !== now.providerId;
  const name = places.providers.find(p => p.id === value.providerId)?.name ?? value.providerId;
  return (
    <div role="group" aria-label={roleNames.boss} className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
      <span className={cn("text-[13px] leading-4.5", secondary)}>{roleNames.boss}</span>
      <Picker value={value} places={places} onChange={onChange} />
      {moves ? <FullAccess role="boss" value={value} places={places} onChange={onChange} /> : null}
      {moves ? <Confirm checked={agreed} onChange={onAgree}>
        Start a new thread with {name} as {roleNames.boss}. The conversation doesn’t come along: the new Boss starts by reading the spec, its tickets and what has happened so far. Glossary and ADR changes that aren’t published stay in the old worktree. Running tickets go on, and the old thread stays open for reading.
      </Confirm> : null}
    </div>
  );
}

function Picker({ value, places: { environmentId, hostId }, onChange }: { value: ModelChoice; places: Places; onChange(value: ModelChoice): void }) {
  return <ProviderModelPicker value={value} onChange={next => onChange(picked(value, next))}
    routing={environmentId ? { kind: "environment", environmentId } : hostId ? { kind: "host", hostId } : undefined} />;
}

function FullAccess({ role, value, places, onChange }: { role: SpecRole; value: ModelChoice; places: Places; onChange(value: ModelChoice): void }) {
  const provider = places.providers.find(p => p.id === value.providerId);
  const { fullAccess, ...rest } = value;
  return provider?.needsFullAccess && <Confirm checked={!!fullAccess} onChange={yes => onChange(yes ? { ...rest, fullAccess: true } : rest)}>
    Give {provider.name} full access as {roleNames[role]}. It has no sandbox in bb, so it can read and change anything on the machine without asking you.
  </Confirm>;
}

function Confirm({ checked, onChange, children }: { checked: boolean; onChange(checked: boolean): void; children: ReactNode }) {
  return (
    <label className="flex w-full max-w-160 items-start gap-2.5 text-[14px] leading-5">
      <input type="checkbox" required className="mt-1 shrink-0" checked={checked} onChange={e => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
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
  const [models, setModels] = useState<Models>({ boss: spec.boss, builder: spec.builder, reviewer: spec.reviewer });
  /** The models this form started from, so that it only saves what the user changed here. */
  const [before] = useState(models);
  /** Another choice for the thread that leads the spec, and whether the user agreed to a new thread for it. */
  const [leader, setLeader] = useState<ModelChoice | null>(null);
  const [agreed, setAgreed] = useState(false);
  const boss = experimental_useRpcQuery({ contract: rpcContract, method: "boss", input: { thread: spec.thread ?? "" }, enabled: !!spec.thread });
  const now = boss.data?.choice ?? null;
  const moves = !!leader && !!now && leader.providerId !== now.providerId;
  // Tickets are built on the machine of their own project.
  const settings = experimental_useRpcQuery({ contract: rpcContract, method: "modelSettings", input: { project: spec.tickets.find(t => t.project)?.project ?? spec.planningProject } });
  const saveText = experimental_useRpcMutation({ contract: rpcContract, method: "saveSpec" });
  const { busy: saving, error, attempt, shown } = useAttempt();
  const clashes = !saving && clash(opened, spec);
  const open = !allConfirmed({ ...models, boss: spec.thread ? moves ? leader : null : models.boss }, settings.data) || (moves && !agreed);
  const save = () => attempt(async () => {
    // First, because a new boss starts by reading it. Saving the same text again would only disturb a run.
    if (clash(opened, { ...opened, title, body: text, planningProject: target || null })) {
      await saveText.mutate({ id: spec.id, revision: spec.revision, title, body: text, ...(target && { planningProject: target }) });
      setOpened({ ...opened, title, body: text, planningProject: target || null });
    }
    const changed = { ...changedModels(before, models), ...(leader && now && differs(now, leader) && { boss: leader, ...(moves && { newThread: true as const }) }) };
    if (Object.keys(changed).length) await chooseModels({ id: spec.id, ...changed });
    if (shown.current) onClose();
  });
  function take() {
    setOpened(spec);
    setTitle(spec.title);
    setText(spec.body);
    setTarget(spec.planningProject ?? "");
  }
  return (
    <PageFrame gap="@min-[1000px]:gap-7" title="Edit spec" heading={specHeading(spec, new Date())} back={<Back label={spec.title} onClick={onClose} />}
      alert={clashes ? <Clash what="spec" patch={textPatch(specAsText(opened), specAsText(spec))} keep={() => setOpened(spec)} take={take} /> : <Problem error={error ?? settings.error ?? boss.error ?? null} />}
      actions={<FormActions form={form} cancel={onClose} disabled={!title.trim() || saving || clashes || open} />}>
      <form id={form} onSubmit={e => {
        e.preventDefault();
        void save();
      }}>
        {/* Off while it saves, because the form then closes with what it was sent. */}
        <fieldset disabled={saving} className="flex max-w-215 min-w-0 flex-col gap-5">
          <Field label="Name"><input autoFocus required maxLength={200} value={title} onChange={e => setTitle(e.target.value)} className={box} /></Field>
          <Field label="Spec"><textarea maxLength={60000} value={text} onChange={e => setText(e.target.value)} className={cn(box, body, "min-h-75 [field-sizing:content]")} /></Field>
          <Choice label="Project for new tickets" value={target} onChange={setTarget} options={[...(spec.planningProject ? [] : [["", "None"] as const]), ...projectChoices(projects)]} />
          {settings.data ? <div className="flex flex-col gap-3">
            {!spec.thread ? <RoleFields value={models} places={settings.data} onChange={setModels} /> : <>
              {now ? <LeaderField now={now} value={leader ?? now} places={settings.data} agreed={agreed} onAgree={setAgreed}
                onChange={next => { if (next.providerId !== (leader ?? now).providerId) setAgreed(false); setLeader(next); }} /> : null}
              {saving && moves ? <p role="status" className="text-[14px] leading-5">Starting the new Boss. Setting up its worktree can take minutes. This goes on if you close the form, and the spec page then shows who leads.</p> : null}
              <WorkerFields value={models} places={settings.data} onChange={setModels} />
            </>}
            <p className={cn("text-[14px] leading-5", secondary)}>Another model for the Boss counts from its next turn. The others count from the next builder or reviewer that starts. A ticket that already has a builder keeps its model, also for fixes and Retry.</p>
          </div> : null}
          {(spec.approved || spec.oldText) ? <p className={cn("text-[14px] leading-5", secondary)}>Running tickets finish with the old text. Nothing new starts until you say so.</p> : null}
        </fieldset>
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
          {save.error && ticket && asks(ticket) && ticket.run?.thread ? <button type="button" onClick={() => navigate.toThread(ticket.run!.thread!)} className={cn(buttonLook(), "self-start")}>Open thread</button> : null}</>}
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

function Specialists({ config, chosen: saved, onChange }: { config: typeof defaultSpecialists; chosen: string[]; onChange(names: string[]): void }) {
  const inStages = approvedSpecialists(config.skills);
  const approved = [...new Set(inStages.map(s => s.name))].map(name => ({ name, stages: inStages.filter(s => s.name === name).map(s => s.stage === "implement" ? "Implement" : "Review").sort().join(", ") }));
  // A ticket can still name a skill with the plugin it had.
  const chosen = [...new Set(saved.map(name => installedName(name, known => approved.some(s => s.name === known)) ?? name))];
  const checkOff = config.interfaceCheck === "off";
  const check = chosen.find(isInterfaceSkill);
  const unapproved = chosen.filter(name => !isInterfaceSkill(name) && !approved.some(s => s.name === name));
  const offered: { name: string; note: string; refused?: true }[] = [...approved.map(s => ({ name: s.name, note: s.stages })),
    ...(check || !checkOff ? [{ name: check ?? INTERFACE_SKILL, note: checkOff ? "Off in this project" : "Review" }] : []),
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
        {error ? <p role="alert" className="text-destructive">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={remove.isPending} onClick={() => dialog.current?.close()}>Cancel</Button>
          <Button variant="primary" className="bg-destructive text-white hover:bg-destructive/90"
            disabled={remove.isPending || !!error || running} onClick={() => void confirm()}>Confirm delete</Button>
        </div>
      </div>
    </dialog>
  );
}
