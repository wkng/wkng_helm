import { useState } from "react";
import { experimental_useRpcMutation } from "@get-bb/plugin-sdk/app";
import { changedModel, changedProvider, describeSelection, initialSelection, providerName, providerOf, providerSelection } from "./config-ui.ts";
import type { ConfigView, Selection } from "./profile-config.ts";
import { rpcContract } from "./rpc.ts";

const field = "w-full min-w-0 rounded-md border border-input bg-popover px-2.5 py-1.5 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

export function ProviderFields({ view, value, onChange, disabled }: {
  view: ConfigView; value: Selection; onChange(next: Selection): void; disabled?: boolean;
}) {
  const provider = providerOf(view, value.providerId);
  const model = provider?.models.find((candidate) => candidate.id === value.model);
  const efforts = model?.efforts ?? [];
  const effortKnown = efforts.some((candidate) => candidate.id === value.reasoningLevel);
  const providerKnown = provider !== undefined;
  const modelKnown = model !== undefined;
  return (
    <div className="flex min-w-0 flex-wrap items-end gap-2">
      <label className="flex min-w-32 flex-col gap-1 text-xs text-muted-foreground">Provider
        <select aria-label="Provider" className={field} value={value.providerId} disabled={disabled}
          onChange={(event) => onChange(changedProvider(view, event.target.value))}>
          {!providerKnown ? <option value={value.providerId}>{value.providerId || "Choose a provider"}</option> : null}
          {view.providers.map((candidate) => (
            <option key={candidate.id} value={candidate.id} disabled={!candidate.available && candidate.id !== value.providerId}>
              {candidate.name}{candidate.available ? "" : " (unavailable)"}
            </option>
          ))}
        </select>
      </label>
      <label className="flex min-w-32 flex-col gap-1 text-xs text-muted-foreground">Model
        <select aria-label="Model" className={field} value={value.model} disabled={disabled || !provider}
          onChange={(event) => provider && onChange(changedModel(provider, event.target.value, value))}>
          {!modelKnown ? <option value={value.model}>{value.model ? `${value.model} (unavailable)` : "No model"}</option> : null}
          {provider?.models.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.label}</option>)}
        </select>
      </label>
      <label className="flex min-w-24 flex-col gap-1 text-xs text-muted-foreground">Effort
        {efforts.length === 0 ? (
          <input aria-label="Effort" className={field} value={value.reasoningLevel} disabled={disabled || !provider}
            onChange={(event) => onChange({ ...value, reasoningLevel: event.target.value })} />
        ) : (
          <select aria-label="Effort" className={field} value={value.reasoningLevel} disabled={disabled || !provider}
            onChange={(event) => onChange({ ...value, reasoningLevel: event.target.value })}>
            {!effortKnown ? <option value={value.reasoningLevel}>{value.reasoningLevel || "Choose effort"}</option> : null}
            {efforts.map((effort) => <option key={effort.id} value={effort.id}>{effort.label}</option>)}
          </select>
        )}
      </label>
    </div>
  );
}

function replacementText(view: ConfigView, fromProviderId: Selection["providerId"], toProviderId: Selection["providerId"]): string {
  return `Replace the project EA thread with ${providerName(view, toProviderId)}? The current ${providerName(view, fromProviderId)} conversation stays as an ordinary thread, and the next time Project EA is opened a new thread starts with the new provider.`;
}

export function ProjectProviderForm({ view, projectId }: { view: ConfigView; projectId: ConfigView["project"]["id"] }) {
  const first = initialSelection(view, view.projectProvider);
  const [value, setValue] = useState(first);
  const [confirmReplaceEa, setConfirmReplaceEa] = useState(false);
  const [saved, setSaved] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const save = experimental_useRpcMutation({ contract: rpcContract, method: "saveProjectProvider" });
  const ea = view.profiles.find((profile) => profile.id === "ea");
  const eaIsOverride = ea?.source === "override";
  const proposedEaProvider = eaIsOverride ? ea?.selection?.providerId ?? null : value.providerId;
  const hasLiveEa = view.ea.threadId !== null && view.ea.status !== "missing" && view.ea.status !== "starting" && view.ea.providerId !== null;
  const replacement = hasLiveEa && !eaIsOverride && proposedEaProvider !== view.ea.providerId;
  const ready = value.providerId !== "" && value.model !== "" && value.reasoningLevel !== "" && (!replacement || confirmReplaceEa);

  const update = (next: Selection) => { setValue(next); setSaved(false); setActionError(null); setConfirmReplaceEa(false); };
  const submit = async () => {
    setSaved(false);
    setActionError(null);
    try {
      await save.mutate({ projectId, selection: value, confirmReplaceEa });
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
        <h2 className="text-base font-semibold">Project provider</h2>
        <p className="text-sm text-muted-foreground">The default provider, model and effort for this project. Agents inherit it unless their profile overrides it. Changes apply to new sessions only.</p>
      </div>
      <ProviderFields view={view} value={value} onChange={update} disabled={save.isPending} />
      <p className="text-sm text-muted-foreground">Effective default: <span className="font-medium text-foreground">{describeSelection(view, value)}</span></p>
      {replacement && view.ea.providerId ? (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={confirmReplaceEa} onChange={(event) => setConfirmReplaceEa(event.target.checked)} />
          <span>{replacementText(view, view.ea.providerId, value.providerId)}</span>
        </label>
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {saved ? <p role="status" className="text-sm text-muted-foreground">Saved. New sessions use this project provider.</p> : null}
      <div className="flex items-center gap-3">
        <button type="button" disabled={!ready || save.isPending} className="rounded-md border px-3 py-1.5 text-sm disabled:opacity-50"
          onClick={() => { void submit(); }}>
          {save.isPending ? "Saving…" : "Save project provider"}
        </button>
        <span className="text-xs text-muted-foreground">Scoped to this project.</span>
      </div>
    </section>
  );
}
