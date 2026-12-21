import { z } from "zod";

const id = z.number().int().positive();
export const linkedPlanShape = z.object({ id, revision: id, next: z.enum(["to-spec", "to-tickets"]).nullable(), total: z.number(), completed: z.number() });
const fields = { title: z.string().trim().min(1).max(200), body: z.string().trim().max(60000) };
const saved = { id, revision: id };
const assignment = {
  spec: id, after: id.nullable().default(null), project: z.string().regex(/^proj_[a-z0-9]+$/).nullable(),
  status: z.enum(["todo", "ready", "review", "done"]),
};
const editable = z.object({ ...fields, id: id.optional(), revision: id.optional() });
export const specInput = editable.extend({ planningProject: assignment.project.optional() });
export const ticketInput = editable.extend(assignment);
export const storedTicket = z.object({ ...fields, ...saved, ...assignment, pr: z.string().nullable() });
export const storedSpec = z.object({ ...fields, ...saved, docsCommit: z.string().nullable(), docsPr: z.string().nullable(), thread: z.string().nullable(), planningProject: z.string().nullable(), branch: z.string() });
export type StoredTicket = z.infer<typeof storedTicket>;
export type StoredSpec = z.infer<typeof storedSpec>;

// Append only. Branch identity must also be unique across separate bb servers.
export const migrations = [
  `CREATE TABLE specs (
    id INTEGER PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
    thread TEXT UNIQUE, branch TEXT NOT NULL UNIQUE DEFAULT ('ting/spec-' || lower(hex(randomblob(8))))
  )`,
  `CREATE TABLE tickets (
    id INTEGER PRIMARY KEY, spec INTEGER NOT NULL REFERENCES specs(id), project TEXT,
    title TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL, pr TEXT, revision INTEGER NOT NULL DEFAULT 1
  )`,
  "ALTER TABLE tickets ADD COLUMN [after] INTEGER REFERENCES tickets(id)",
  `CREATE TABLE scratch_imports (
    project TEXT NOT NULL, slug TEXT NOT NULL, fingerprint TEXT NOT NULL,
    spec INTEGER NOT NULL REFERENCES specs(id), PRIMARY KEY(project, slug)
  )`,
  "ALTER TABLE specs ADD COLUMN planningProject TEXT",
  "ALTER TABLE specs ADD COLUMN needsSpec INTEGER NOT NULL DEFAULT 0",
  // Recover ideas created before we recorded publication separately.
  "UPDATE specs SET needsSpec=1 WHERE revision=1 AND thread IS NOT NULL AND title=substr(body,1,length(title))",
  "ALTER TABLE specs ADD COLUMN docsCommit TEXT",
  "ALTER TABLE specs ADD COLUMN docsPr TEXT",
];

export type Database = { prepare(sql: string): {
  get(...args: (string | number | null)[]): unknown;
  all(): unknown[];
} };

export const runId = (ticket: Pick<StoredTicket, "id" | "spec">) => ({ spec: `S-${ticket.spec}`, ticket: `T-${ticket.id}` });

export function createBacklog(db: Database, busy: (ticket: StoredTicket) => boolean = () => false) {
  function spec(id: number) {
    return storedSpec.parse(db.prepare("SELECT * FROM specs WHERE id=?").get(id));
  }
  function ticket(id: number) {
    return storedTicket.parse(db.prepare("SELECT * FROM tickets WHERE id=?").get(id));
  }
  function list() {
    const tickets = new Map<number, StoredTicket[]>();
    for (const row of db.prepare("SELECT * FROM tickets ORDER BY id").all()) {
      const t = storedTicket.parse(row);
      const group = tickets.get(t.spec) ?? [];
      group.push(t);
      tickets.set(t.spec, group);
    }
    return db.prepare("SELECT * FROM specs ORDER BY id DESC").all().map(row => {
      const s = storedSpec.parse(row);
      return { ...s, tickets: tickets.get(s.id) ?? [] };
    });
  }
  function createPlan(thread: string, input: { title: string; body: string }, project: string | null = null) {
    const { title, body } = specInput.parse(input);
    const row = db.prepare("INSERT INTO specs(title,body,thread,planningProject) VALUES(?,?,?,?) ON CONFLICT(thread) DO NOTHING RETURNING *")
      .get(title, body, thread, project);
    if (!row) throw new Error("This thread already has a plan. Use show-plan before editing it.");
    return storedSpec.parse(row);
  }
  function saveSpec(input: z.input<typeof specInput>, mode: "edit" | "idea" | "publish" = "edit") {
    const { id, revision, title, body, planningProject } = specInput.parse(input);
    const row = id
      ? db.prepare("UPDATE specs SET title=?,body=?,needsSpec=COALESCE(?,needsSpec),planningProject=COALESCE(?,planningProject),revision=revision+1 WHERE id=? AND revision=? RETURNING *")
          .get(title, body, mode === "publish" ? 0 : null, planningProject ?? null, id, revision ?? null)
      : db.prepare("INSERT INTO specs(title,body,needsSpec,planningProject) VALUES(?,?,?,?) RETURNING *")
          .get(title, body, Number(mode === "idea"), planningProject ?? null);
    if (!row) throw new Error("Spec changed. Reload before editing.");
    return storedSpec.parse(row);
  }
  function saveTicket(input: z.input<typeof ticketInput>) {
    const { id, revision, title, body, project, status, after, spec: parent } = ticketInput.parse(input);
    spec(parent);
    for (let next = after; next !== null;) {
      if (next === id) throw new Error("This dependency would create a cycle.");
      const dependency = ticket(next);
      if (dependency.spec !== parent) throw new Error("Choose a dependency in the same spec.");
      next = dependency.after;
    }
    if (id) {
      const current = ticket(id);
      if (busy(current)) throw new Error("Stop this ticket before editing it.");
      if (current.pr && current.project !== project) throw new Error("A ticket with a PR cannot change projects.");
    }
    const row = id
      ? db.prepare("UPDATE tickets SET title=?,body=?,project=?,status=?,[after]=?,revision=revision+1 WHERE spec=? AND id=? AND revision=? RETURNING *")
          .get(title, body, project, status, after, parent, id, revision ?? null)
      : db.prepare("INSERT INTO tickets(title,body,project,status,[after],spec) VALUES(?,?,?,?,?,?) RETURNING *")
          .get(title, body, project, status, after, parent);
    if (!row) throw new Error("Ticket changed. Reload before editing.");
    return storedTicket.parse(row);
  }
  function recordDocs(id: number, revision: number, commit: string, pr: string | null) {
    if (list().find(s => s.id === id)?.tickets.some(busy)) throw new Error("Wait for running tickets before publishing docs.");
    const row = db.prepare("UPDATE specs SET docsCommit=?,docsPr=?,revision=revision+1 WHERE id=? AND revision=? AND docsPr IS NULL RETURNING *")
      .get(commit, pr, id, revision);
    if (!row) throw new Error("Spec changed. Check show-plan before publishing docs.");
    return storedSpec.parse(row);
  }
  function prepareRun(id: number) {
    const t = ticket(id);
    if (t.status !== "ready") throw new Error("Mark this ticket ready before running it.");
    if (!t.project) throw new Error("Choose a project to implement this ticket.");
    if (t.after && ticket(t.after).status !== "done") throw new Error(`Waiting for T-${t.after} to finish.`);
    const parent = spec(t.spec);
    if (parent.docsCommit && !parent.docsPr) throw new Error("Finish publishing the planning docs before starting tickets.");
    return {
      docsPr: parent.docsPr, docsCommit: parent.docsCommit,
      project: t.project, specThread: parent.thread, branch: parent.branch, title: parent.title,
      ticket: { kind: "ting" as const, ...runId(t), title: t.title, text: t.body, specText: parent.body },
    };
  }
  function passed(id: number, repo: string, pr: number) {
    return storedTicket.parse(db.prepare("UPDATE tickets SET status='review', pr=?, revision=revision+1 WHERE id=? RETURNING *")
      .get(`https://github.com/${repo}/pull/${pr}`, id));
  }
  function attach(id: number, thread: string, project: string) {
    return storedSpec.parse(db.prepare("UPDATE specs SET thread=?,planningProject=? WHERE id=? RETURNING *").get(thread, project, id));
  }
  // The thread header needs only the link and progress, never the entire shared backlog.
  function linkedPlan(thread: string) {
    const row = db.prepare(`SELECT s.id, s.revision, COUNT(t.id) AS total,
      CASE WHEN COUNT(t.id)>0 THEN NULL WHEN s.needsSpec THEN 'to-spec' ELSE 'to-tickets' END AS next,
      COUNT(CASE WHEN t.status='done' THEN 1 END) AS completed
      FROM specs s LEFT JOIN tickets t ON t.spec=s.id WHERE s.thread=? GROUP BY s.id`).get(thread);
    return row ? linkedPlanShape.parse(row) : null;
  }
  function forThread(thread: string) {
    const row = db.prepare("SELECT * FROM specs WHERE thread=?").get(thread);
    if (!row) throw new Error("Use this command in a Ting planning thread.");
    return storedSpec.parse(row);
  }
  return { recordDocs, linkedPlan, list, spec, ticket, createPlan, saveSpec, saveTicket, prepareRun, passed, attach, forThread };
}

export function exportPlan(spec: StoredSpec & { tickets: StoredTicket[] }) {
  return [
    `# S-${spec.id} · ${spec.title}`, spec.body,
    ...spec.tickets.flatMap(t => [
      `## T-${t.id} · ${t.title}`,
      [t.status, t.project ?? "Unassigned", t.after && `After T-${t.after}`, t.pr].filter(Boolean).join(" · "),
      t.body,
    ]),
  ].join("\n\n");
}
