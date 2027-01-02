import { asProjectId, asThreadId, type ProjectId, type ThreadId } from "./ids.ts";
export { asProjectId, asThreadId, type ProjectId, type ThreadId };

export type StoredBinding = {
  projectId: ProjectId;
  threadId: ThreadId | null;
  createdAt: number;
  claimToken: string | null;
};

export type BoundBinding = StoredBinding & { threadId: ThreadId };

export type Database = {
  exec(sql: string): unknown;
  prepare(sql: string): {
    run(...args: (string | number | null)[]): unknown;
    get(...args: (string | number | null)[]): unknown;
  };
};

export const migrations = [
  `CREATE TABLE ea_bindings (
    project_id TEXT PRIMARY KEY,
    thread_id TEXT UNIQUE,
    created_at INTEGER NOT NULL
  )`,
  "ALTER TABLE ea_bindings ADD COLUMN claim_token TEXT",
];

type BindingRow = {
  project_id: string;
  thread_id: string | null;
  created_at: number;
  claim_token: string | null;
};

const toBinding = (row: BindingRow): StoredBinding => ({
  projectId: asProjectId(row.project_id),
  threadId: row.thread_id === null ? null : asThreadId(row.thread_id),
  createdAt: row.created_at,
  claimToken: row.claim_token,
});

export type Claim =
  | { kind: "existing"; binding: BoundBinding }
  | { kind: "busy" }
  | { kind: "claimed" };

export type BindClaimResult =
  | { kind: "bound"; binding: BoundBinding }
  | { kind: "conflict" }
  | { kind: "invalid" };

const selectColumns = "project_id, thread_id, created_at, claim_token";

export function createBindingStore(db: Database, now = Date.now) {
  function byProject(projectId: ProjectId): StoredBinding | null {
    const row = db.prepare(`SELECT ${selectColumns} FROM ea_bindings WHERE project_id = ?`).get(projectId) as BindingRow | undefined;
    return row ? toBinding(row) : null;
  }

  function byThread(threadId: ThreadId): BoundBinding | null {
    const row = db.prepare(`SELECT ${selectColumns} FROM ea_bindings WHERE thread_id = ?`).get(threadId) as BindingRow | undefined;
    return row && row.thread_id !== null ? toBinding(row) as BoundBinding : null;
  }

  function ensurePending(projectId: ProjectId): StoredBinding {
    db.prepare("INSERT OR IGNORE INTO ea_bindings (project_id, thread_id, created_at, claim_token) VALUES (?, NULL, ?, NULL)").run(projectId, now());
    const binding = byProject(projectId);
    if (binding === null) throw new Error(`The project EA binding for ${projectId} was not created.`);
    return binding;
  }

  function claim(projectId: ProjectId, claimToken: string): Claim {
    ensurePending(projectId);
    const result = db.prepare(
      "UPDATE ea_bindings SET claim_token = ? WHERE project_id = ? AND thread_id IS NULL AND claim_token IS NULL",
    ).run(claimToken, projectId) as { changes?: number };
    if (result?.changes === 1) return { kind: "claimed" };

    const binding = byProject(projectId);
    if (binding?.threadId) return { kind: "existing", binding: binding as BoundBinding };
    if (binding) return { kind: "busy" };
    throw new Error(`The project EA binding for ${projectId} disappeared while starting.`);
  }

  function bindClaim(projectId: ProjectId, claimToken: string, threadId: ThreadId): BindClaimResult {
    const existing = byProject(projectId);
    if (existing === null) return { kind: "invalid" };
    if (existing.threadId !== null) {
      return existing.threadId === threadId ? { kind: "bound", binding: existing as BoundBinding } : { kind: "conflict" };
    }
    if (existing.claimToken !== claimToken) return { kind: "invalid" };

    db.prepare(
      "UPDATE ea_bindings SET thread_id = ? WHERE project_id = ? AND thread_id IS NULL AND claim_token = ?",
    ).run(threadId, projectId, claimToken);
    const binding = byProject(projectId);
    if (binding?.threadId === threadId) return { kind: "bound", binding: binding as BoundBinding };
    if (binding?.threadId) return { kind: "conflict" };
    return { kind: "invalid" };
  }

  function finishClaim(projectId: ProjectId, claimToken: string): BoundBinding {
    const result = db.prepare(
      "UPDATE ea_bindings SET claim_token = NULL WHERE project_id = ? AND claim_token = ? AND thread_id IS NOT NULL",
    ).run(projectId, claimToken) as { changes?: number };
    const binding = byProject(projectId);
    if (result?.changes === 1 && binding?.threadId) return binding as BoundBinding;
    throw new Error(`The project EA binding for ${projectId} was not completed for claim ${claimToken}.`);
  }

  function releaseClaim(projectId: ProjectId, claimToken: string) {
    db.prepare("DELETE FROM ea_bindings WHERE project_id = ? AND claim_token = ?").run(projectId, claimToken);
  }

  function clearStaleClaims() {
    db.prepare("UPDATE ea_bindings SET claim_token = NULL WHERE claim_token IS NOT NULL").run();
  }

  function detachThread(projectId: ProjectId, threadId: ThreadId) {
    const result = db.prepare(
      "UPDATE ea_bindings SET thread_id = NULL, claim_token = NULL WHERE project_id = ? AND thread_id = ?",
    ).run(projectId, threadId) as { changes?: number };
    if (result?.changes !== 1) throw new Error(`The project EA binding for ${projectId} changed while replacing its provider.`);
  }

  return { byProject, byThread, ensurePending, claim, bindClaim, finishClaim, releaseClaim, clearStaleClaims, detachThread };
}

export type BindingStore = ReturnType<typeof createBindingStore>;
