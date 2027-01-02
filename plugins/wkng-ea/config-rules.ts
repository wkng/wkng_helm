import type { Catalog, CatalogSkill } from "./catalog.ts";
import type { StoredConfig } from "./config-store.ts";
import { profiles, type ProfileId, type Selection } from "./profile-config.ts";

export function providerName(catalog: Catalog, providerId: Selection["providerId"]): string {
  return catalog.providers.find((provider) => provider.id === providerId)?.name ?? providerId;
}

function skillCompatibility(catalog: Catalog, selection: Selection, skill: CatalogSkill): string | null {
  if (skill.providers.length === 0 || skill.providers.includes(selection.providerId)) return null;
  const names = skill.providers.map((id) => providerName(catalog, id)).join(", ");
  return `Skill "${skill.name}" is not available for ${providerName(catalog, selection.providerId)} (available for ${names}).`;
}

export function skillIssues(catalog: Catalog, selection: Selection | null, skills: string[]): Array<{ skill: string; reason: string }> {
  return skills.flatMap((name) => {
    const skill = catalog.skills.find((candidate) => candidate.name === name);
    if (!skill) return [{ skill: name, reason: `Skill "${name}" is not installed in this project.` }];
    if (skill.userOnly) {
      return [{ skill: name, reason: `Skill "${name}" can only be started by a person, so agents cannot invoke it.` }];
    }
    if (selection === null) return [{ skill: name, reason: "Choose a project provider before choosing skills." }];
    const reason = skillCompatibility(catalog, selection, skill);
    return reason === null ? [] : [{ skill: name, reason }];
  });
}

export function selectionIssues(catalog: Catalog, selection: Selection): string[] {
  const provider = catalog.providers.find((candidate) => candidate.id === selection.providerId);
  if (!provider) return [`Provider "${selection.providerId}" is not available. Choose an installed provider.`];
  if (!provider.available) return [`${provider.name} is not available on this machine.`];
  if (provider.modelsError !== null) {
    return [`Models for ${provider.name} could not be loaded (${provider.modelsError}). Try again later.`];
  }
  const model = provider.models.find((candidate) => candidate.id === selection.model);
  if (!model) return [`Model "${selection.model}" is not supported by ${provider.name}.`];
  const efforts = model.efforts.map((effort) => effort.id);
  if (model.reasoningDiscovery === "known" && efforts.length > 0 && !efforts.includes(selection.reasoningLevel)) {
    return [`${provider.name} model ${model.label} does not support effort "${selection.reasoningLevel}". Supported efforts: ${efforts.join(", ")}.`];
  }
  return [];
}

export function permissionIssues(catalog: Catalog, selection: Selection, permissionMode: string): string[] {
  const provider = catalog.providers.find((candidate) => candidate.id === selection.providerId);
  if (!provider || provider.permissionModes.includes(permissionMode)) return [];
  return [`${provider.name} does not support permission mode "${permissionMode}".`];
}

export function effectiveSelection(config: StoredConfig, profile: ProfileId): { selection: Selection | null; source: "project" | "override" | "none" } {
  const override = config.profiles[profile].override;
  if (override !== null) return { selection: override, source: "override" };
  if (config.projectProvider !== null) return { selection: config.projectProvider, source: "project" };
  return { selection: null, source: "none" };
}

export function configIssues(catalog: Catalog, config: StoredConfig): string[] {
  const issues: string[] = [];
  if (config.projectProvider !== null) {
    issues.push(...selectionIssues(catalog, config.projectProvider).map((issue) => `Project provider: ${issue}`));
  }
  for (const info of profiles) {
    const stored = config.profiles[info.id];
    if (stored.override !== null) {
      issues.push(...selectionIssues(catalog, stored.override).map((issue) => `${info.label} override: ${issue}`));
    }
    const selection = stored.override ?? config.projectProvider;
    issues.push(...skillIssues(catalog, selection, stored.skills).map((issue) => `${info.label}: ${issue.reason}`));
  }
  return issues;
}
