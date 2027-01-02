import { useState } from "react";
import { experimental_useRpcMutation } from "@get-bb/plugin-sdk/app";
import { describeSelection, initialSelection, providerName, skillBlocker, type ProviderView } from "./config-ui.ts";
import { ProviderFields } from "./ConfigForm.tsx";
import type { ConfigView, ProfileView, Selection } from "./profile-config.ts";
import { rpcContract } from "./rpc.ts";

function SkillsField({ view, profile, selection, skills, onChange, disabled }: {
  view: ConfigView; profile: ProfileView; selection: Selection | null; skills: string[]; onChange(next: string[]): void; disabled: boolean;
}) {
  const known = new Set(view.skills.map((skill) => skill.name));
  const missing = skills.filter((name) => !known.has(name)).map((name) => ({ name, description: null, providers: [], userOnly: false }));
  const rows = [...view.skills, ...missing];
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="text-xs font-medium text-muted-foreground">Skills</legend>
      {profile.skillIssues.length > 0 ? (
        <ul role="alert" className="flex flex-col gap-0.5 text-xs text-destructive">
          {profile.skillIssues.map((issue) => <li key={issue.skill}>{issue.reason}</li>)}
        </ul>
      ) : null}
      {rows.length === 0 ? <p className="text-sm text-muted-foreground">No skills are installed in this project.</p> : null}
      <div className="flex flex-col gap-1.5">
        {rows.map((skill) => {
          const checked = skills.includes(skill.name);
          const blocked = skillBlocker(view, selection, skill);
          return (
            <label key={skill.name} className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5" checked={checked} disabled={disabled || (!checked && blocked !== null)}
                onChange={(event) => onChange(event.target.checked ? [...skills, skill.name] : skills.filter((name) => name !== skill.name))} />
              <span className="min-w-0">
                <span className="font-medium">{skill.name}</span>
                {skill.description ? <span className="text-muted-foreground"> — {skill.description}</span> : null}
                {blocked ? <span className={checked ? "block text-xs text-destructive" : "block text-xs text-muted-foreground"}>{blocked}</span> : null}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

export function ProfileCard({ view, profile, projectId }: { view: ConfigView; profile: ProfileView; projectId: ConfigView["project"]["id"] }) {
  const [inherit, setInherit] = useState(profile.inherited);
  const [override, setOverride] = useState<Selection>(() => profile.selection ?? view.projectProvider ?? initialSelection(view, null));
  const [skills, setSkills] = useState<string[]>(profile.skills);
  const [confirmReplaceEa, setConfirmReplaceEa] = useState(false);
  const [saved, setSaved] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const save = experimental_useRpcMutation({ contract: rpcContract, method: "saveProfile" });
  const selection = inherit ? view.projectProvider : override;
  const proposedProvider = selection?.providerId ?? null;
  const hasLiveEa = profile.id === "ea" && view.ea.threadId !== null && view.ea.status !== "missing" && view.ea.status !== "starting" && view.ea.providerId !== null;
  const replacement = hasLiveEa && proposedProvider !== view.ea.providerId;
  const ready = (inherit ? view.projectProvider !== null : override.providerId !== "" && override.model !== "" && override.reasoningLevel !== "")
    && (!replacement || confirmReplaceEa);
  const provider: ProviderView | undefined = view.providers.find((candidate) => candidate.id === override.providerId);

  const change = (task: () => void) => { task(); setSaved(false); setActionError(null); setConfirmReplaceEa(false); };
  const submit = async () => {
    setSaved(false);
    setActionError(null);
    try {
      await save.mutate({ projectId, profile: profile.id, override: inherit ? null : override, skills, confirmReplaceEa });
      setConfirmReplaceEa(false);
      setSaved(true);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  };
  const error = actionError ?? save.error?.message ?? null;

  return (
    <section className="flex flex-col gap-3 rounded-lg border p-4">
      <div>
        <h2 className="text-base font-semibold">{profile.label}{profile.id === "ea" ? " (project EA)" : ""}</h2>
        <p className="text-sm text-muted-foreground">{profile.description}</p>
      </div>
      <div className="flex flex-col gap-2">
        <label className="flex flex-wrap items-center gap-2 text-sm">
          <span>Selection:</span>
          <select aria-label={`${profile.label} selection source`} className="rounded-md border border-input bg-popover px-2.5 py-1.5 text-sm"
            value={inherit ? "inherit" : "override"} disabled={save.isPending}
            onChange={(event) => change(() => {
              const nextInherit = event.target.value === "inherit";
              setInherit(nextInherit);
              if (!nextInherit) setOverride(profile.selection ?? view.projectProvider ?? initialSelection(view, null));
            })}>
            <option value="inherit">Inherit project default</option>
            <option value="override">Override for this profile</option>
          </select>
          <span className="text-muted-foreground">
            Effective: <span className="font-medium text-foreground">{describeSelection(view, selection)}</span>
            {inherit ? " (inherits project default)" : " (override)"}
          </span>
        </label>
        {inherit && view.projectProvider === null ? <p className="text-xs text-muted-foreground">Set a project provider first, or choose an override for this profile.</p> : null}
        {inherit ? null : <ProviderFields view={view} value={override} onChange={(next) => change(() => setOverride(next))} disabled={save.isPending} />}
        {replacement && view.ea.providerId && proposedProvider ? (
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={confirmReplaceEa} onChange={(event) => setConfirmReplaceEa(event.target.checked)} />
            <span>Replace the project EA thread with {providerName(view, proposedProvider)}? The current {providerName(view, view.ea.providerId)} conversation stays as an ordinary thread, and the next time Project EA is opened a new thread starts with the new provider.</span>
          </label>
        ) : null}
      </div>
      <SkillsField view={view} profile={profile} selection={selection} skills={skills} disabled={save.isPending}
        onChange={(next) => change(() => setSkills(next))} />
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {saved ? <p role="status" className="text-sm text-muted-foreground">Saved. New sessions for {profile.label} use this selection and these skills.</p> : null}
      <div className="flex items-center gap-3">
        <button type="button" disabled={!ready || save.isPending} className="rounded-md border px-3 py-1.5 text-sm disabled:opacity-50"
          onClick={() => { void submit(); }}>
          {save.isPending ? "Saving…" : `Save ${profile.label}`}
        </button>
        {!inherit && provider === undefined && override.providerId ? <span className="text-xs text-muted-foreground">Selected provider is no longer installed.</span> : null}
      </div>
    </section>
  );
}
