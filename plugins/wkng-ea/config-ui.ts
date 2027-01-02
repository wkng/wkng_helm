import type { ConfigView, ProfileView, Selection } from "./profile-config.ts";

export type ProviderView = ConfigView["providers"][number];
export type SkillView = ConfigView["skills"][number];

export function providerOf(view: ConfigView, providerId: Selection["providerId"]): ProviderView | undefined {
  return view.providers.find((provider) => provider.id === providerId);
}

export function providerName(view: ConfigView, providerId: Selection["providerId"]): string {
  return providerOf(view, providerId)?.name ?? providerId;
}

export function providerSelection(provider: ProviderView): Selection {
  const model = provider.models.find((candidate) => candidate.isDefault) ?? provider.models[0];
  if (!model) return { providerId: provider.id, model: "", reasoningLevel: "" };
  const effort = model.efforts.find((candidate) => candidate.id === model.defaultEffort)?.id
    ?? model.efforts[0]?.id ?? model.defaultEffort;
  return { providerId: provider.id, model: model.id, reasoningLevel: effort };
}

export function initialSelection(view: ConfigView, current: Selection | null): Selection {
  if (current?.providerId) {
    const provider = providerOf(view, current.providerId);
    if (provider) return current;
  }
  const provider = view.providers.find((candidate) => candidate.available && candidate.models.length > 0);
  return provider ? providerSelection(provider) : { providerId: "", model: "", reasoningLevel: "" };
}

export function changedProvider(view: ConfigView, providerId: Selection["providerId"]): Selection {
  const provider = providerOf(view, providerId);
  return provider ? providerSelection(provider) : { providerId, model: "", reasoningLevel: "" };
}

export function changedModel(provider: ProviderView, modelId: Selection["model"], current: Selection): Selection {
  const model = provider.models.find((candidate) => candidate.id === modelId);
  if (!model) return { ...current, model: modelId };
  const effort = model.efforts.find((candidate) => candidate.id === current.reasoningLevel)?.id
    ?? model.efforts.find((candidate) => candidate.id === model.defaultEffort)?.id
    ?? model.efforts[0]?.id ?? model.defaultEffort;
  return { ...current, model: model.id, reasoningLevel: effort };
}

export function describeSelection(view: ConfigView, selection: Selection | null): string {
  if (!selection) return "Not configured";
  const provider = providerOf(view, selection.providerId);
  const model = provider?.models.find((candidate) => candidate.id === selection.model);
  return `${provider?.name ?? selection.providerId} · ${model?.label ?? selection.model} · ${selection.reasoningLevel}`;
}

export function effectiveForProfile(view: ConfigView, profile: ProfileView): Selection | null {
  return profile.selection ?? view.projectProvider;
}

export function skillBlocker(view: ConfigView, selection: Selection | null, skill: SkillView): string | null {
  if (skill.userOnly) return "Only a person can start this skill, so agents cannot invoke it.";
  if (!selection) return "Choose a provider before choosing skills.";
  if (skill.providers.length === 0 || skill.providers.includes(selection.providerId)) return null;
  const names = skill.providers.map((id) => providerName(view, id)).join(", ");
  return `Not available for ${providerName(view, selection.providerId)} (works with ${names}).`;
}
