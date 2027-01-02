import { experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { isMissingThread } from "./bb-errors.ts";
import type { BindingStore, BoundBinding, StoredBinding } from "./binding-store.ts";
import { discoverCatalog, type Catalog } from "./catalog.ts";
import { configIssues, effectiveSelection, permissionIssues, providerName, selectionIssues, skillIssues } from "./config-rules.ts";
import { inTransaction, type ConfigStore, type Database, type StoredConfig, type StoredProfile } from "./config-store.ts";
import { asProjectId, type ProjectId, type ThreadId } from "./ids.ts";
import { profiles, profileIdSchema, type ConfigView, type ProfileId, type Selection } from "./profile-config.ts";

type Sdk = Pick<BbPluginApi["sdk"], "projects" | "providers" | "skills" | "threads">;
type Thread = Awaited<ReturnType<Sdk["threads"]["get"]>>;

export const EA_PROFILE: ProfileId = "ea";

const refuse = (code: "conflict" | "invalid" | "not_found", message: string) =>
  new experimental_PluginRpcRefusal({ code, message });

const sameSelection = (a: Selection, b: Selection) =>
  a.providerId === b.providerId && a.model === b.model && a.reasoningLevel === b.reasoningLevel;

const selectionText = (catalog: Catalog, selection: Selection) => {
  const provider = catalog.providers.find((candidate) => candidate.id === selection.providerId);
  const model = provider?.models.find((candidate) => candidate.id === selection.model);
  return `${provider?.name ?? selection.providerId} / ${model?.label ?? selection.model} / ${selection.reasoningLevel}`;
};

export function createConfigService(deps: {
  store: ConfigStore;
  bindings: BindingStore;
  db: Database;
  sdk: Sdk;
  changed?: (projectId: ProjectId) => void;
}) {
  const { store, bindings, db, sdk } = deps;

  async function projectFor(projectId: ProjectId) {
    const found = await sdk.projects.get({ projectId });
    return { id: asProjectId(found.id), name: found.name };
  }

  async function findThread(threadId: ThreadId): Promise<{ kind: "found"; thread: Thread } | { kind: "missing" }> {
    try {
      return { kind: "found", thread: await sdk.threads.get({ threadId }) };
    } catch (error) {
      if (isMissingThread(error)) return { kind: "missing" };
      throw error;
    }
  }

  async function eaStatus(binding: StoredBinding | null): Promise<ConfigView["ea"]> {
    if (!binding || binding.threadId === null) {
      return { threadId: null, status: binding?.claimToken ? "starting" : "unbound", providerId: null, active: null };
    }
    const found = await findThread(binding.threadId);
    const saved = store.session(binding.threadId);
    const active = saved === null ? null : {
      threadId: saved.threadId,
      profile: saved.profile,
      selection: saved.selection,
      skills: saved.skills,
      capturedAt: new Date(saved.capturedAt).toISOString(),
    };
    if (found.kind === "missing" || found.thread.deletedAt !== null) {
      return { threadId: binding.threadId, status: "missing", providerId: saved?.selection.providerId ?? null, active };
    }
    const status = found.thread.archivedAt !== null ? "archived" : "bound";
    return { threadId: binding.threadId, status, providerId: found.thread.providerId, active };
  }

  function buildView(project: { id: ProjectId; name: string }, catalog: Catalog, config: StoredConfig, ea: ConfigView["ea"]): ConfigView {
    return {
      project,
      projectProvider: config.projectProvider,
      providers: catalog.providers,
      skills: catalog.skills,
      profiles: profiles.map((info) => {
        const stored = config.profiles[info.id];
        const effective = effectiveSelection(config, info.id);
        return {
          id: info.id,
          label: info.label,
          description: info.description,
          source: effective.source,
          inherited: stored.override === null,
          selection: effective.selection,
          skills: stored.skills,
          skillIssues: skillIssues(catalog, effective.selection, stored.skills),
        };
      }),
      ea,
    };
  }

  async function read(projectId: ProjectId): Promise<ConfigView> {
    const project = await projectFor(projectId);
    const [catalog, ea] = await Promise.all([
      discoverCatalog(sdk, projectId),
      eaStatus(bindings.byProject(projectId)),
    ]);
    return buildView(project, catalog, store.config(projectId), ea);
  }

  function assertValid(catalog: Catalog, config: StoredConfig) {
    const issues = configIssues(catalog, config);
    if (issues.length > 0) throw refuse("invalid", issues.join("\n"));
  }

  type ProviderKey = Selection["providerId"];
  type Replacement = { threadId: ThreadId; fromProviderId: ProviderKey; toProviderId: ProviderKey };

  async function replacementFor(projectId: ProjectId, config: StoredConfig): Promise<Replacement | null> {
    const binding = bindings.byProject(projectId);
    if (binding?.claimToken) throw refuse("conflict", "The project EA is starting. Wait for it to finish before changing its provider.");
    if (!binding?.threadId) return null;
    const effective = effectiveSelection(config, EA_PROFILE).selection;
    if (effective === null) return null;
    const found = await findThread(binding.threadId);
    if (found.kind === "missing" || found.thread.deletedAt !== null) return null;
    if (found.thread.providerId === effective.providerId) return null;
    return { threadId: binding.threadId, fromProviderId: found.thread.providerId, toProviderId: effective.providerId };
  }

  function replacementMessage(catalog: Catalog, replacement: Replacement): string {
    const from = providerName(catalog, replacement.fromProviderId);
    const to = providerName(catalog, replacement.toProviderId);
    return `Changing the project EA provider from ${from} to ${to} replaces its thread ${replacement.threadId}. The old conversation stays as an ordinary thread, and the next time Project EA is opened a new thread starts with ${to}. Confirm the EA replacement to save.`;
  }

  async function apply(projectId: ProjectId, catalog: Catalog, proposed: StoredConfig, confirmReplaceEa: boolean, write: () => void): Promise<ConfigView> {
    const replacement = await replacementFor(projectId, proposed);
    if (replacement !== null && !confirmReplaceEa) throw refuse("conflict", replacementMessage(catalog, replacement));
    inTransaction(db, () => {
      write();
      if (replacement !== null) bindings.detachThread(projectId, replacement.threadId);
    });
    deps.changed?.(projectId);
    return read(projectId);
  }

  function withProfile(config: StoredConfig, profile: ProfileId, stored: StoredProfile): StoredConfig {
    return { ...config, profiles: { ...config.profiles, [profile]: stored } };
  }

  const profileLabel = (profile: ProfileId) => profiles.find((info) => info.id === profile)?.label ?? profile;

  async function saveProjectProvider(projectId: ProjectId, selection: Selection, confirmReplaceEa = false): Promise<ConfigView> {
    await projectFor(projectId);
    const catalog = await discoverCatalog(sdk, projectId);
    const proposed = { ...store.config(projectId), projectProvider: selection };
    assertValid(catalog, proposed);
    return apply(projectId, catalog, proposed, confirmReplaceEa, () => store.setProjectProvider(projectId, selection));
  }

  async function saveProfile(projectId: ProjectId, profile: ProfileId, override: Selection | null, skills: string[], confirmReplaceEa = false): Promise<ConfigView> {
    profileIdSchema.parse(profile);
    await projectFor(projectId);
    const catalog = await discoverCatalog(sdk, projectId);
    const current = store.config(projectId);
    if (override === null && current.projectProvider === null) {
      throw refuse("invalid", `Choose a project provider before returning ${profileLabel(profile)} to inheritance.`);
    }
    const proposed = withProfile(current, profile, { override, skills });
    assertValid(catalog, proposed);
    return apply(projectId, catalog, proposed, confirmReplaceEa, () => store.saveProfile(projectId, profile, { override, skills }));
  }

  async function resetProfile(projectId: ProjectId, profile: ProfileId, confirmReplaceEa = false): Promise<ConfigView> {
    profileIdSchema.parse(profile);
    await projectFor(projectId);
    const catalog = await discoverCatalog(sdk, projectId);
    const current = store.config(projectId);
    if (current.projectProvider === null) {
      throw refuse("invalid", `Choose a project provider before returning ${profileLabel(profile)} to inheritance.`);
    }
    const stored = current.profiles[profile];
    const next = { override: null, skills: stored.skills };
    const proposed = withProfile(current, profile, next);
    assertValid(catalog, proposed);
    return apply(projectId, catalog, proposed, confirmReplaceEa, () => store.saveProfile(projectId, profile, next));
  }

  async function prepareEaLaunch(projectId: ProjectId, requested: Selection, permissionMode: string) {
    await projectFor(projectId);
    const catalog = await discoverCatalog(sdk, projectId);
    const config = store.config(projectId);
    const effective = effectiveSelection(config, EA_PROFILE);
    const selection = effective.selection ?? requested;
    const skills = effective.selection === null ? [] : config.profiles[EA_PROFILE].skills;
    if (effective.selection !== null && !sameSelection(effective.selection, requested)) {
      throw refuse("invalid", `The project EA is configured for ${selectionText(catalog, effective.selection)}. Start it with that selection or update the project EA configuration first.`);
    }
    const issues = [
      ...selectionIssues(catalog, selection),
      ...permissionIssues(catalog, selection, permissionMode),
      ...skillIssues(catalog, selection, skills).map((issue) => issue.reason),
    ];
    if (issues.length > 0) throw refuse("invalid", issues.join("\n"));
    const initialProjectProvider = effective.selection === null ? requested : null;
    if (initialProjectProvider !== null) {
      assertValid(catalog, { ...config, projectProvider: initialProjectProvider });
    }
    return { selection, skills, initialProjectProvider };
  }

  function saveInitialProjectProvider(projectId: ProjectId, selection: Selection) {
    if (store.projectProvider(projectId) !== null) return;
    store.setProjectProvider(projectId, selection);
    deps.changed?.(projectId);
  }

  function recordLaunch(projectId: ProjectId, threadId: ThreadId, profile: ProfileId, selection: Selection, skills: string[]) {
    store.recordSession({ threadId, project: projectId, profile, selection, skills });
    deps.changed?.(projectId);
  }

  function session(threadId: ThreadId) {
    return store.session(threadId);
  }

  async function requireEaBound(projectId: ProjectId, threadId: ThreadId): Promise<BoundBinding> {
    const binding = bindings.byThread(threadId);
    if (!binding || binding.projectId !== projectId || binding.threadId !== threadId) {
      throw refuse("not_found", "Only the project's bound EA thread can change its configuration.");
    }
    const found = await findThread(threadId);
    if (found.kind === "missing" || found.thread.deletedAt !== null) {
      throw refuse("not_found", "The project EA thread no longer exists, so its configuration cannot be changed from it.");
    }
    if (found.thread.archivedAt !== null) throw refuse("conflict", "The project EA thread is archived. Unarchive it before changing configuration.");
    if (found.thread.originKind === "fork" || found.thread.sourceThreadId !== null) {
      throw refuse("conflict", "Forks cannot change the project EA configuration.");
    }
    return binding;
  }

  return { read, saveProjectProvider, saveProfile, resetProfile, prepareEaLaunch, saveInitialProjectProvider, recordLaunch, session, requireEaBound };
}

export type ConfigService = ReturnType<typeof createConfigService>;
