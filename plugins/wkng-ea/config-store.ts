import { asProjectId, asThreadId, type ProjectId, type ThreadId } from "./ids.ts";
import { profileIds, type ProfileId, type Selection } from "./profile-config.ts";

export type Database = {
  exec(sql: string): unknown;
  prepare(sql: string): {
    run(...args: (string | number | null)[]): unknown;
    get(...args: (string | number | null)[]): unknown;
  };
};

export const configMigrations = [
  `CREATE TABLE ea_project_providers (
    project_id TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL,
    model TEXT NOT NULL,
    reasoning_level TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE ea_profiles (
    project_id TEXT NOT NULL,
    profile TEXT NOT NULL,
    override_provider_id TEXT,
    override_model TEXT,
    override_reasoning_level TEXT,
    skills TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (project_id, profile)
  )`,
  `CREATE TABLE ea_session_selections (
    thread_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    profile TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    model TEXT NOT NULL,
    reasoning_level TEXT NOT NULL,
    skills TEXT NOT NULL,
    captured_at INTEGER NOT NULL
  )`,
];

export type StoredProfile = { override: Selection | null; skills: string[] };
export type StoredConfig = { projectProvider: Selection | null; profiles: Record<ProfileId, StoredProfile> };
export type StoredSession = {
  threadId: ThreadId;
  project: ProjectId;
  profile: ProfileId;
  selection: Selection;
  skills: string[];
  capturedAt: number;
};

type ProviderRow = { provider_id: string; model: string; reasoning_level: string };
type ProfileRow = {
  profile: string;
  override_provider_id: string | null;
  override_model: string | null;
  override_reasoning_level: string | null;
  skills: string;
};
type SessionRow = {
  thread_id: string;
  project_id: string;
  profile: string;
  provider_id: string;
  model: string;
  reasoning_level: string;
  skills: string;
  captured_at: number;
};

const providerSelection = (provider: string, model: string, reasoningLevel: string): Selection => ({
  providerId: provider, model, reasoningLevel,
});

function parseSkills(raw: string, profile: ProfileId): string[] {
  const value: unknown = JSON.parse(raw);
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new Error(`The saved skills for profile ${profile} are damaged.`);
  }
  return value;
}

function emptyProfiles(): Record<ProfileId, StoredProfile> {
  const empty = { override: null, skills: [] } satisfies StoredProfile;
  return { ea: { ...empty }, planner: { ...empty }, ui: { ...empty }, motion: { ...empty }, builder: { ...empty }, reviewer: { ...empty } };
}

export function inTransaction<T>(db: Database, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], "A configuration change failed and its rollback also failed.");
    }
    throw error;
  }
}

export function createConfigStore(db: Database, now = Date.now) {
  function projectProvider(projectId: ProjectId): Selection | null {
    const row = db.prepare(
      "SELECT provider_id, model, reasoning_level FROM ea_project_providers WHERE project_id = ?",
    ).get(projectId) as ProviderRow | undefined;
    return row ? providerSelection(row.provider_id, row.model, row.reasoning_level) : null;
  }

  function setProjectProvider(projectId: ProjectId, selection: Selection) {
    db.prepare(
      `INSERT INTO ea_project_providers (project_id, provider_id, model, reasoning_level, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(project_id) DO UPDATE SET
         provider_id = excluded.provider_id, model = excluded.model,
         reasoning_level = excluded.reasoning_level, updated_at = excluded.updated_at`,
    ).run(projectId, selection.providerId, selection.model, selection.reasoningLevel, now());
  }

  function profile(projectId: ProjectId, id: ProfileId): StoredProfile {
    const row = db.prepare(
      `SELECT profile, override_provider_id, override_model, override_reasoning_level, skills
       FROM ea_profiles WHERE project_id = ? AND profile = ?`,
    ).get(projectId, id) as ProfileRow | undefined;
    if (!row) return { override: null, skills: [] };
    const override = row.override_provider_id !== null && row.override_model !== null && row.override_reasoning_level !== null
      ? providerSelection(row.override_provider_id, row.override_model, row.override_reasoning_level)
      : null;
    return { override, skills: parseSkills(row.skills, id) };
  }

  function saveProfile(projectId: ProjectId, id: ProfileId, value: StoredProfile) {
    const override = value.override;
    db.prepare(
      `INSERT INTO ea_profiles
       (project_id, profile, override_provider_id, override_model, override_reasoning_level, skills, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(project_id, profile) DO UPDATE SET
         override_provider_id = excluded.override_provider_id, override_model = excluded.override_model,
         override_reasoning_level = excluded.override_reasoning_level,
         skills = excluded.skills, updated_at = excluded.updated_at`,
    ).run(
      projectId, id,
      override?.providerId ?? null, override?.model ?? null, override?.reasoningLevel ?? null,
      JSON.stringify(value.skills), now(),
    );
  }

  function config(projectId: ProjectId): StoredConfig {
    const profiles = emptyProfiles();
    for (const id of profileIds) profiles[id] = profile(projectId, id);
    return { projectProvider: projectProvider(projectId), profiles };
  }

  function recordSession(session: Omit<StoredSession, "capturedAt">) {
    db.prepare(
      `INSERT INTO ea_session_selections
       (thread_id, project_id, profile, provider_id, model, reasoning_level, skills, captured_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(thread_id) DO UPDATE SET
         project_id = excluded.project_id, profile = excluded.profile, provider_id = excluded.provider_id,
         model = excluded.model, reasoning_level = excluded.reasoning_level,
         skills = excluded.skills, captured_at = excluded.captured_at`,
    ).run(
      session.threadId, session.project, session.profile,
      session.selection.providerId, session.selection.model, session.selection.reasoningLevel,
      JSON.stringify(session.skills), now(),
    );
  }

  function session(threadId: ThreadId): StoredSession | null {
    const row = db.prepare(
      `SELECT thread_id, project_id, profile, provider_id, model, reasoning_level, skills, captured_at
       FROM ea_session_selections WHERE thread_id = ?`,
    ).get(threadId) as SessionRow | undefined;
    if (!row) return null;
    const profileId = profileIds.find((id) => id === row.profile);
    if (!profileId) throw new Error(`The saved profile ${row.profile} for thread ${row.thread_id} is unknown.`);
    return {
      threadId: asThreadId(row.thread_id),
      project: asProjectId(row.project_id),
      profile: profileId,
      selection: providerSelection(row.provider_id, row.model, row.reasoning_level),
      skills: parseSkills(row.skills, profileId),
      capturedAt: row.captured_at,
    };
  }

  return { projectProvider, setProjectProvider, profile, saveProfile, config, recordSession, session };
}

export type ConfigStore = ReturnType<typeof createConfigStore>;
