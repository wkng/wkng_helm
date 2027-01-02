import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { ProjectId } from "./ids.ts";
import type { ConfigView } from "./profile-config.ts";

type Sdk = Pick<BbPluginApi["sdk"], "providers" | "skills">;

export type CatalogProvider = ConfigView["providers"][number];
export type CatalogSkill = ConfigView["skills"][number];
export type Catalog = { providers: CatalogProvider[]; skills: CatalogSkill[] };

const TIMEOUT_MS = 20_000;

/** A skill whose frontmatter reserves invocation for a person cannot be loaded by an agent. */
export function isUserOnlySkill(content: string): boolean {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content)?.[1] ?? "";
  return /^disable-model-invocation:\s*true\s*$/m.test(frontmatter);
}

function modelCatalog(found: Awaited<ReturnType<Sdk["providers"]["models"]>>): CatalogProvider["models"] {
  return found.models.map((model) => ({
    id: model.model,
    label: model.displayName,
    description: model.description,
    isDefault: model.isDefault,
    reasoningDiscovery: model.reasoningDiscovery,
    defaultEffort: model.defaultReasoningEffort,
    efforts: model.supportedReasoningEfforts.map((effort) => ({
      id: effort.reasoningEffort,
      label: effort.label ?? effort.reasoningEffort,
      description: effort.description,
    })),
  }));
}

async function discoverProvider(sdk: Sdk, projectId: ProjectId, provider: Awaited<ReturnType<Sdk["providers"]["list"]>>[number]): Promise<CatalogProvider> {
  const base = {
    id: provider.id,
    name: provider.displayName,
    available: provider.available,
    permissionModes: [...provider.capabilities.permissionModes],
  };
  if (!provider.available) return { ...base, modelsError: null, models: [] };
  const found = await sdk.providers.models({
    projectId,
    providerId: provider.id,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const error = found.modelLoadError;
  return {
    ...base,
    modelsError: error === null ? null : `${error.code}${error.detail ? `: ${error.detail}` : ""}`,
    models: error === null ? modelCatalog(found) : [],
  };
}

async function discoverSkills(sdk: Sdk, projectId: ProjectId): Promise<CatalogSkill[]> {
  const listed = await sdk.skills.list({ projectId, environmentId: null, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const entries = await Promise.all(listed.skills.map(async (raw) => {
    const content = await sdk.skills.getContent({
      projectId,
      environmentId: null,
      skillId: raw.id,
      path: "SKILL.md",
    });
    return { raw, userOnly: isUserOnlySkill(content.content) };
  }));
  const byName = new Map<string, CatalogSkill>();
  for (const { raw, userOnly } of entries) {
    const existing = byName.get(raw.name);
    if (!existing) {
      byName.set(raw.name, {
        name: raw.name,
        description: raw.description,
        providers: [...raw.providers],
        userOnly,
      });
      continue;
    }
    byName.set(raw.name, {
      ...existing,
      description: existing.description ?? raw.description,
      providers: [...new Set([...existing.providers, ...raw.providers])],
      userOnly: existing.userOnly || userOnly,
    });
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function discoverCatalog(sdk: Sdk, projectId: ProjectId): Promise<Catalog> {
  const [listed, skills] = await Promise.all([
    sdk.providers.list({ signal: AbortSignal.timeout(TIMEOUT_MS) }),
    discoverSkills(sdk, projectId),
  ]);
  const providers = await Promise.all(listed.map((provider) => discoverProvider(sdk, projectId, provider)));
  return { providers, skills };
}
