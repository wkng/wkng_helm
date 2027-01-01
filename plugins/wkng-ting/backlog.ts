import { z } from "zod";
import { effort } from "./effort.ts";
import { specialistNames } from "./execution-skills.ts";
import { forStorage, fromStorage, modelChoice, type ModelChoice, type SpecRole } from "./model-choice.ts";
import { passedChangeShape, type PassedChange } from "./run-record.ts";

const id = z.number().int().positive();
export const linkedPlanShape = z.object({ id, revision: id, next: z.enum(["to-spec", "to-tickets"]).nullable(), total: z.number(), completed: z.number() });
const fields = { title: z.string().trim().min(1).max(200), body: z.string().trim().max(60000) };
const saved = { id, revision: id };
export const deletion = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("spec"), ...saved, tickets: z.array(z.object(saved)) }),
  z.object({ kind: z.literal("ticket"), ...saved, spec: id }),
]);
const assignment = {
  spec: id, after: id.nullable().default(null), project: z.string().regex(/^proj_[a-z0-9]+$/).nullable(),
  status: z.enum(["todo", "ready", "review", "done"]),
};
const editable = z.object({ ...fields, id: id.optional(), revision: id.optional() });
export const specInput = editable.extend({ strategy: z.enum(["single", "stacked"]).optional(), planningProject: assignment.project.optional() });
// Omitted specialists or effort keep the saved choice, so older callers cannot clear it.
export const ticketInput = editable.extend({ ...assignment, specialists: specialistNames.optional(), effort: effort.nullable().optional() });
export const storedTicket = z.object({ ...fields, ...saved, ...assignment, specialists: z.array(z.string()), effort: effort.nullable(), syncNote: z.string().nullish(), syncedHead: z.string().nullish(), pr: z.string().nullable(),
  /** What a final review found that this ticket still has to solve. A Done ticket that has one was closed by hand. */
  finding: z.string().nullish(),
  /** `queuedAt` of the run that was finished before that review. It says nothing about the work that is left. */
  oldRun: z.string().nullish(),
  /** Missing for a ticket from before Ting kept it. */
  createdAt: z.string().nullish() });
export const specPull = z.object({
  spec: id, project: z.string(), repository: z.string(), number: id, branch: z.string(), base: z.string(), anchor: z.string(),
});
export type SpecPull = z.infer<typeof specPull>;
const savedCommits = z.object({ ticket: z.number(), repository: z.string(), base: z.string(), tip: z.string(),
  /** The ticket was published before these, when Ting did not keep commits yet. */
  earlierMissing: z.number().transform(Boolean) });
/** The commit a run started from and the last one it published. */
export type Commits = Pick<z.infer<typeof savedCommits>, "base" | "tip">;
export const storedSpec = z.object({ ...fields, ...saved, strategy: z.enum(["single", "stacked"]), docsCommit: z.string().nullable(), docsPr: z.string().nullable(), thread: z.string().nullable(), planningProject: z.string().nullable(), branch: z.string(),
  /** When the user dropped the spec. */
  droppedAt: z.string().nullish(),
  /** What the user chose for new builders and new reviewers. Null follows the settings. Only `chooseModels` changes them. */
  builder: modelChoice.nullable(), reviewer: modelChoice.nullable(),
  /** What the user last chose for the spec's thread. Once there is one, bb knows what it works with. */
  boss: modelChoice.nullable() });
export type StoredTicket = z.infer<typeof storedTicket>;
/** A ticket's last run when the ticket is sent back: when it was queued, and the passed change that is on the PR. */
export type OldRun = { queuedAt: string; change: PassedChange | null };
export type StoredSpec = z.infer<typeof storedSpec>;

const CLOSE_MERGED = `INSERT INTO spec_suggestions SELECT id, '{"status":"closed"}' FROM specs s
    WHERE EXISTS (SELECT 1 FROM tickets WHERE spec=s.id)
      AND NOT EXISTS (SELECT 1 FROM tickets t WHERE t.spec=s.id AND (t.status<>'done' OR (t.pr IS NOT NULL AND t.syncNote IS NOT 'Merged'
        AND NOT EXISTS (SELECT 1 FROM pull_states p WHERE p.state='merged' AND lower(t.pr)=lower('https://github.com/' || p.repository || '/pull/' || p.number)))))
      AND NOT EXISTS (SELECT 1 FROM spec_pulls l WHERE l.spec=s.id
        AND NOT EXISTS (SELECT 1 FROM pull_states p WHERE p.state='merged' AND p.repository=l.repository AND p.number=l.number))`;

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
  // SQLite can reuse the highest deleted rowid. Links and run records outlive the board entry.
  `CREATE TABLE backlog_ids AS SELECT
    (SELECT COALESCE(MAX(id),0)+1 FROM specs) AS nextSpec,
    (SELECT COALESCE(MAX(id),0)+1 FROM tickets) AS nextTicket`,
  "CREATE TRIGGER advanceSpec AFTER INSERT ON specs BEGIN UPDATE backlog_ids SET nextSpec=NEW.id+1; END",
  "CREATE TRIGGER advanceTicket AFTER INSERT ON tickets BEGIN UPDATE backlog_ids SET nextTicket=NEW.id+1; END",
  `CREATE TABLE spec_pulls (
    spec INTEGER NOT NULL REFERENCES specs(id), project TEXT NOT NULL, repository TEXT NOT NULL COLLATE NOCASE,
    number INTEGER NOT NULL, branch TEXT NOT NULL, base TEXT NOT NULL, anchor TEXT NOT NULL,
    PRIMARY KEY(spec,repository), UNIQUE(repository,number), UNIQUE(repository,branch)
  )`,
  "ALTER TABLE specs ADD COLUMN strategy TEXT NOT NULL DEFAULT 'single'",
  // The PR remains part of the stack even if its backlog ticket is deleted.
  `CREATE TABLE stack_layers (
    position INTEGER PRIMARY KEY, spec INTEGER NOT NULL REFERENCES specs(id),
    repository TEXT NOT NULL COLLATE NOCASE, project TEXT NOT NULL, number INTEGER NOT NULL,
    branch TEXT NOT NULL, UNIQUE(repository, number)
  )`,
  // One reviewed commit per ticket on its way to its PR. Named before single PRs used it too.
  `CREATE TABLE stack_pending (
    ticket INTEGER PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE,
    repository TEXT NOT NULL COLLATE NOCASE, base TEXT NOT NULL, parentTip TEXT, tip TEXT NOT NULL, body TEXT NOT NULL
  )`,
  `ALTER TABLE tickets ADD COLUMN syncNote TEXT`,
  `ALTER TABLE tickets ADD COLUMN syncedHead TEXT`,
  `ALTER TABLE tickets ADD COLUMN specialists TEXT NOT NULL DEFAULT '[]'`,
  // Done used to mean merged. Now it means reviewed and in the spec's PR. A NULL note is a pass that was never synced.
  // Tickets whose PR moved on after their review say In review, and the next sync settles those from their run records.
  `UPDATE tickets SET status='done' WHERE status='review' AND pr IS NOT NULL AND CASE (SELECT strategy FROM specs WHERE id=spec)
    WHEN 'stacked' THEN syncNote='Spec PR open' ELSE syncNote IS NULL OR syncNote='Approved' END`,
  // What GitHub last said about a PR that ships a spec. Not every such PR belongs to a ticket.
  `CREATE TABLE pull_states (
    repository TEXT NOT NULL COLLATE NOCASE, number INTEGER NOT NULL, state TEXT NOT NULL, PRIMARY KEY(repository, number)
  )`,
  // The revisions the user approved. Any other revision is a change that nobody has approved yet.
  "CREATE TABLE spec_approvals (spec INTEGER PRIMARY KEY REFERENCES specs(id) ON DELETE CASCADE, revision INTEGER NOT NULL)",
  "CREATE TABLE ticket_approvals (ticket INTEGER PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE, revision INTEGER NOT NULL)",
  // A spec's run as JSON, so it can continue after a restart.
  "CREATE TABLE spec_runs (spec INTEGER PRIMARY KEY REFERENCES specs(id) ON DELETE CASCADE, run TEXT NOT NULL)",
  // Tickets Ting started and nobody stopped. After a restart, the unfinished ones were cut off.
  "CREATE TABLE launched_tickets (ticket INTEGER PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE)",
  // Work that started before approval was stored was approved by starting it. Tickets with only a run record follow when the service resumes.
  `INSERT INTO spec_approvals SELECT id, revision FROM specs
    WHERE id IN (SELECT spec FROM tickets WHERE pr IS NOT NULL OR status IN ('review','done'))`,
  "INSERT INTO ticket_approvals SELECT id, revision FROM tickets WHERE spec IN (SELECT spec FROM spec_approvals)",
  // The PR's latest commit as far as Ting knows. NULL after Ting or a merge moved the branch, until GitHub is asked again.
  "ALTER TABLE pull_states ADD COLUMN head TEXT",
  "ALTER TABLE tickets ADD COLUMN finding TEXT",
  "ALTER TABLE tickets ADD COLUMN oldRun TEXT",
  // A spec's final review as JSON.
  "CREATE TABLE final_reviews (spec INTEGER PRIMARY KEY REFERENCES specs(id) ON DELETE CASCADE, review TEXT NOT NULL)",
  // The branch the PR merges into, as GitHub last said.
  "ALTER TABLE pull_states ADD COLUMN target TEXT",
  // What GitHub last said about the checks and conflicts of one commit, as JSON.
  "ALTER TABLE pull_states ADD COLUMN checks TEXT",
  // What Ting did about it, as JSON. It outlives the commit.
  "ALTER TABLE pull_states ADD COLUMN followUp TEXT",
  // When GitHub merged the PR. NULL for one that merged before Ting kept this, until GitHub is asked again.
  "ALTER TABLE pull_states ADD COLUMN mergedAt TEXT",
  // NULL unless the user dropped the spec.
  "ALTER TABLE specs ADD COLUMN droppedAt TEXT",
  // NULL follows the Implementer reasoning setting.
  "ALTER TABLE tickets ADD COLUMN effort TEXT",
  // NULL for a ticket from before Ting kept it.
  "ALTER TABLE tickets ADD COLUMN createdAt TEXT",
  // The spec's text as the user approved it, to show what changed since. NULL when it had already changed before Ting kept this.
  "ALTER TABLE spec_approvals ADD COLUMN title TEXT",
  "ALTER TABLE spec_approvals ADD COLUMN body TEXT",
  `UPDATE spec_approvals SET (title, body) = (SELECT title, body FROM specs WHERE id=spec AND specs.revision=spec_approvals.revision)`,
  // Every thread that worked on a ticket. `implementer`: whose work a review judged, NULL for an implementer itself.
  // `found`: looked up afterwards, so nobody followed it. `turn`: the event that ended its last turn. `read`: the one up to
  // which its usage is saved, NULL while it never could be read. `review`: old (nobody kept count), open (no verdict) or done.
  `CREATE TABLE ticket_threads (
    thread TEXT PRIMARY KEY, ticket INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE, implementer TEXT, round INTEGER,
    startedAt TEXT NOT NULL, endedAt TEXT, found INTEGER NOT NULL, turn INTEGER, read INTEGER, review TEXT, bugs INTEGER
  )`,
  // One row per message in Claude's logs, so that reading them again changes nothing. It never holds their text.
  `CREATE TABLE thread_usage (
    message TEXT PRIMARY KEY, thread TEXT NOT NULL REFERENCES ticket_threads(thread) ON DELETE CASCADE, at TEXT NOT NULL, model TEXT NOT NULL, effort TEXT,
    input INTEGER NOT NULL, cacheWrite INTEGER NOT NULL, cacheRead INTEGER NOT NULL, output INTEGER NOT NULL
  )`,
  "CREATE INDEX thread_usage_thread ON thread_usage(thread)",
  // What the implementer said about each bug of a review. `agreed`: whether the next review found it wrong too, NULL until one says so.
  `CREATE TABLE review_answers (
    thread TEXT NOT NULL REFERENCES ticket_threads(thread) ON DELETE CASCADE, bug INTEGER NOT NULL, wrong INTEGER NOT NULL, reason TEXT NOT NULL, agreed INTEGER,
    PRIMARY KEY(thread, bug)
  )`,
  // The finished work whose lines are counted, and the lines of each commit in it. Two runs can share commits.
  "CREATE TABLE ticket_work (ticket INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE, implementer TEXT NOT NULL, base TEXT NOT NULL, tip TEXT NOT NULL, PRIMARY KEY(ticket, base, tip))",
  "CREATE TABLE ticket_commits (ticket INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE, [commit] TEXT NOT NULL, lines INTEGER NOT NULL, PRIMARY KEY(ticket, [commit]))",
  // Bugs that got past a ticket's review. `ticket` is NULL when nobody knows which one caused it, `severity` when the review did not say.
  `CREATE TABLE escaped_bugs (
    id INTEGER PRIMARY KEY, spec INTEGER NOT NULL REFERENCES specs(id) ON DELETE CASCADE, ticket INTEGER REFERENCES tickets(id) ON DELETE CASCADE,
    source TEXT NOT NULL, severity TEXT, proof TEXT NOT NULL, createdAt TEXT NOT NULL
  )`,
  // What each run of a ticket published: the commit it started from and its last one. None for a ticket published before Ting kept them.
  "CREATE TABLE ticket_ranges (id INTEGER PRIMARY KEY, ticket INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE, repository TEXT NOT NULL, base TEXT NOT NULL, tip TEXT NOT NULL, earlierMissing INTEGER NOT NULL DEFAULT 0)",
  // The bugs a review listed, in its own words. NULL without a list, and for a review from before Ting kept them here.
  "ALTER TABLE ticket_threads ADD COLUMN findings TEXT",
  // What Ting suggests after a spec's merge, as JSON. No row until it has looked.
  "CREATE TABLE spec_suggestions (spec INTEGER PRIMARY KEY REFERENCES specs(id) ON DELETE CASCADE, suggestion TEXT NOT NULL)",
  // Specs that merged before Ting made suggestions get none.
  CLOSE_MERGED,
  // Why a person sent a Done ticket back, as JSON, until it passes again. Apart from the ticket, because agents can read that.
  "CREATE TABLE ticket_requests (ticket INTEGER PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE, request TEXT NOT NULL)",
  // The open reviews on GitHub that request changes, as JSON.
  "ALTER TABLE pull_states ADD COLUMN requests TEXT",
  // Every thread that did a final review.
  "CREATE TABLE final_review_threads (thread TEXT PRIMARY KEY, spec INTEGER NOT NULL REFERENCES specs(id) ON DELETE CASCADE)",
  // How often a person sent the ticket back. NULL for one that was finished before Ting counted that.
  "ALTER TABLE tickets ADD COLUMN corrections INTEGER DEFAULT 0",
  "UPDATE tickets SET corrections=NULL WHERE status='done' OR oldRun IS NOT NULL",
  // What was on the PR when the ticket was last sent back, as JSON. The run that made it is overwritten by the next one.
  "ALTER TABLE tickets ADD COLUMN passedChange TEXT",
  // The provider, model and effort the user chose for each role, as JSON. NULL follows the settings.
  "ALTER TABLE specs ADD COLUMN builder TEXT",
  "ALTER TABLE specs ADD COLUMN reviewer TEXT",
  // The provider that did the work. NULL until Ting has read the thread, and for threads that were read before other providers could be chosen.
  "ALTER TABLE ticket_threads ADD COLUMN provider TEXT",
  // The provider, model and effort the user chose for the spec's own thread, as JSON. NULL is Claude Code with its default model.
  "ALTER TABLE specs ADD COLUMN boss TEXT",
  // The threads that led a spec before another one took over.
  "CREATE TABLE former_bosses (thread TEXT PRIMARY KEY, spec INTEGER NOT NULL REFERENCES specs(id) ON DELETE CASCADE)",
  // A spec with one bug in its reviews had nothing to compare before Ting looked at earlier specs too. Those that already merged get no suggestion.
  CLOSE_MERGED + " ON CONFLICT DO NOTHING",
];

/** Holds only for this commit and base branch. */
export const pullChecks = z.object({
  head: z.string(), target: z.string(),
  /** The PR's own branch. */
  branch: z.string(),
  checks: z.enum(["passing", "failing", "pending", "unknown", "unreadable"]),
  failing: z.array(z.string()),
  /** How many checks there are. Missing while Ting does not know. */
  total: z.number().optional(),
  conflict: z.boolean().nullable(),
  /** When Ting first asked about this commit. */
  since: z.number(),
});
export type PullChecks = z.infer<typeof pullChecks>;
/** What someone wrote on GitHub. It is untrusted, so it only reaches an agent once the user has chosen it. */
export const githubComment = z.object({
  /** Changes with the text, so that the user never chooses a text they have not seen. */
  key: z.string(),
  author: z.string(), text: z.string(), path: z.string().nullable(), line: z.number().nullable(),
  /** The author can write to the repository. */
  trusted: z.boolean(),
  /** The ticket that last changed the file. Null when that is unclear. */
  ticket: id.nullable(),
});
export type GithubComment = z.infer<typeof githubComment>;
/** A review on GitHub that requests changes. */
const changeRequest = z.object({ review: z.number(),
  /** Its author can write to the repository, so the spec waits for the user. One saved before Ting kept this counts until GitHub is asked again. */
  trusted: z.boolean().default(true), comments: z.array(githubComment) });
export type ChangeRequest = z.infer<typeof changeRequest>;
/** Why a person sent a Done ticket back. */
const ticketRequest = z.discriminatedUnion("from", [
  z.object({ from: z.literal("user"), note: z.string() }),
  z.object({ from: z.literal("github"), pull: z.number(), comments: z.array(githubComment.pick({ author: true, text: true, path: true, line: true })) }),
]);
export type TicketRequest = z.infer<typeof ticketRequest>;
const followUp = z.object({
  /** The one try to fix the PR since it was last good. `ticket` is null when no ticket could take it. `asked`: what that ticket said then. */
  fix: z.object({ ticket: id.nullable(), notes: z.string(), asked: z.string().nullable() }).nullable(),
  /** What the user was last told to solve. */
  told: z.string().nullable(),
  /** The last commit the user was told is ready to merge. */
  announced: z.string().nullable(),
  /** The reviews with requested changes that the user was told about, and those they have dealt with. */
  toldReviews: z.array(z.number()).default([]),
  handledReviews: z.array(z.number()).default([]),
});
type FollowUp = z.infer<typeof followUp>;
const noFollowUp: FollowUp = { fix: null, told: null, announced: null, toldReviews: [], handledReviews: [] };

/** A spec's run as it is stored. `ask`: the user chose one ticket. `remaining`: tickets it has yet to start. */
export const savedRun = z.object({
  limit: z.number(), ask: z.boolean(), remaining: z.array(id), started: z.array(id),
  paused: z.boolean(), halted: z.enum(["user", "blocked"]).nullable(), message: z.string(),
  /** Missing in a run that was saved before Ting kept it. */
  haltedAt: z.string().nullable().default(null),
  /** The user let it start work with few tokens left. Holds until the limit resets. */
  anyway: z.boolean().default(false),
  /** Paused because the spec was brought back, and not by the user. */
  broughtBack: z.boolean().default(false),
});
export type SavedRun = z.infer<typeof savedRun>;
/** Commits by `reviewKey`. */
const commits = z.record(z.string(), z.string());
/** The final review of a spec. `findings` is a review that found problems or missing parts. */
export const finalReview = z.object({
  status: z.enum(["running", "passed", "findings", "stopped"]),
  /** Reviews in a row without a pass. */
  failed: z.number(),
  /** What the last completed review covered. */
  reviewed: commits,
  /** What the last review that started covers. */
  started: commits,
  /** The reports of the reviews in a row without a pass, oldest first. */
  reports: z.array(z.string()),
  thread: z.string().nullable(),
  /** When the last review started. Missing in one from before Ting kept it. */
  startedAt: z.string().optional(),
  /** Why it stopped. */
  reason: z.string().nullable(),
  /** Findings whose ticket was deleted before it solved them. The user has not accepted that yet. */
  deleted: z.array(z.string()).default([]),
  /** Findings the user chose to leave as they are. */
  accepted: z.array(z.string()).default([]),
});
export type FinalReview = z.infer<typeof finalReview>;
/** `asking`: a thread compares the bugs. `closed`: there is nothing to suggest, or the user has answered. */
export const suggestion = z.discriminatedUnion("status", [
  z.object({ status: z.literal("asking"), thread: z.string() }),
  z.object({ status: z.literal("open"), /** How often reviews found it. */ times: z.number(), what: z.string(), title: z.string(), body: z.string(), project: z.string().nullable() }),
  z.object({ status: z.literal("closed") }),
]);
export type Suggestion = z.infer<typeof suggestion>;
export const bugSources = ["final-review", "ci", "user", "spot-check", "after-merge"] as const;
/** Serious is data loss, security or a broken main flow. */
export const severities = ["serious", "normal"] as const;
/** A proven bug in finished work. `ticket` is null when nobody knows which one caused it. */
export type EscapedBug = { ticket: number | null; source: (typeof bugSources)[number]; severity: (typeof severities)[number] | null; proof: string };
/** Problems by ticket, and what becomes a new ticket. `bugs`: each problem by itself, also one that names no ticket. */
export type FinalFindings = { problems: { ticket: number; text: string }[]; missing: { title: string; body: string }[]; bugs: Omit<EscapedBug, "source">[] };
/** What the user saw and approved. */
export const approval = z.object({ ...saved, tickets: z.array(z.object(saved)) });
export type Approval = z.infer<typeof approval>;

const pullRow = z.object({ state: z.enum(["open", "merged", "closed"]), head: z.string().nullable(), target: z.string().nullable(), checks: z.string().nullable(), followUp: z.string().nullable(), mergedAt: z.string().nullable(), requests: z.string().nullable() });

// SQLite holds the list as JSON text.
const storedRow = z.object({ specialists: z.string() }).loose()
  .transform(row => ({ ...row, specialists: JSON.parse(row.specialists) as unknown })).pipe(storedTicket);

const json = (text: string | null) => text === null ? null : JSON.parse(text) as unknown;
const specRow = z.object({ boss: z.string().nullable(), builder: z.string().nullable(), reviewer: z.string().nullable() }).loose()
  .transform(row => ({ ...row, boss: fromStorage(json(row.boss)), builder: fromStorage(json(row.builder)), reviewer: fromStorage(json(row.reviewer)) })).pipe(storedSpec);

export type Database = { exec(sql: string): unknown; prepare(sql: string): {
  run(...args: (string | number | null)[]): unknown;
  get(...args: (string | number | null)[]): unknown;
  all(...args: (string | number | null)[]): unknown[];
} };

export const runId = (ticket: Pick<StoredTicket, "id" | "spec">) => ({ spec: `S-${ticket.spec}`, ticket: `T-${ticket.id}` });

/** Nothing of this Done ticket is waiting for a merge. One without a PR was finished by hand. */
export function isMerged(t: StoredTicket) {
  return t.status === "done" && (!t.pr || t.syncNote === "Merged");
}

export function canSync(t: StoredTicket) {
  return t.status === "ready" || t.status === "review" || (t.status === "done" && !isMerged(t));
}

/**
 * The note on a ticket whose own PR is the spec PR, once it is approved or a ticket PR merged into it.
 * Its work is in the spec PR, so the ticket is Done and never blocks the next one.
 */
export const SPEC_PR_OPEN = "Spec PR open";

/** Another ticket's PR that must merge into the spec PR before `t` can start on a stacked spec. */
export function unmergedPull<T extends StoredTicket>(tickets: T[], t: StoredTicket) {
  return tickets.find(o => o.id !== t.id && o.project === t.project && o.status === "review" && !!o.pr);
}

export function inRepository(pr: string | null, repository: string | null) {
  return !!pr && !!repository && pr.toLowerCase().startsWith(`https://github.com/${repository}/pull/`.toLowerCase());
}

/** What decides whether a ticket can build on another one's work. Two projects can share a repository. */
export type Placement = {
  repository: string | null;
  /** The PR that has to merge before another repository can use this Done ticket's work. */
  unmerged: string | null;
};

/** The next ticket builds on the spec's PR, which another repository cannot see until it merges. */
export function dependencyReady(current: Pick<StoredTicket, "project"> & Pick<Placement, "repository">, previous: StoredTicket & Pick<Placement, "unmerged">) {
  return previous.status === "done" && (current.project === previous.project || inRepository(previous.pr, current.repository) || !previous.unmerged);
}

/** The PRs that ship a spec, one or more per repository. A ticket's own PR into the spec PR is not one of them. */
export function specPulls(plan: StoredSpec & { pulls: SpecPull[]; tickets: StoredTicket[] }) {
  const found = new Map<string, { url: string; repository: string; number: number; project: string | null; state: "open" | "merged" | "closed" }>();
  function add(url: string, project: string | null, note?: string | null) {
    const [, repository, number] = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url) ?? [];
    if (!repository) return;
    const key = url.toLowerCase();
    const pull = found.get(key) ?? { url, repository, number: Number(number), project, state: "open" };
    if (note === "Merged") pull.state = "merged";
    else if (note === "Closed without merge" && pull.state === "open") pull.state = "closed";
    found.set(key, pull);
  }
  for (const p of plan.pulls) add(`https://github.com/${p.repository}/pull/${p.number}`, p.project);
  if (plan.docsPr) add(plan.docsPr, plan.planningProject);
  const roots = new Set([...found.values()].map(p => p.repository.toLowerCase()));
  for (const t of plan.tickets) {
    if (!t.pr) continue;
    const repository = /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(t.pr)?.[1]?.toLowerCase();
    if (plan.strategy === "single" || found.has(t.pr.toLowerCase()) || (repository && !roots.has(repository))) add(t.pr, t.project, t.syncNote);
  }
  return [...found.values()];
}

export const approvedText = z.object({ title: z.string().nullable(), body: z.string().nullable() });

export const notApproved = (what: string, spec: number) =>
  `${what} is not approved. Only the user can approve it, on the Ting page: open S-${spec}, then choose Approve.`;

export function createBacklog(db: Database, busy: (ticket: StoredTicket) => boolean = () => false) {
  function spec(id: number) {
    return specRow.parse(db.prepare("SELECT * FROM specs WHERE id=?").get(id));
  }
  function ticket(id: number) {
    return storedRow.parse(db.prepare("SELECT * FROM tickets WHERE id=?").get(id));
  }
  function list() {
    const tickets = new Map<number, StoredTicket[]>();
    for (const row of db.prepare("SELECT * FROM tickets ORDER BY id").all()) {
      const t = storedRow.parse(row);
      const group = tickets.get(t.spec) ?? [];
      group.push(t);
      tickets.set(t.spec, group);
    }
    const pulls = db.prepare("SELECT * FROM spec_pulls").all().map(row => specPull.parse(row));
    return db.prepare("SELECT * FROM specs ORDER BY id DESC").all().map(row => {
      const s = specRow.parse(row);
      return { ...s, pulls: pulls.filter(p => p.spec === s.id), tickets: tickets.get(s.id) ?? [] };
    });
  }
  function createPlan(thread: string, input: z.input<typeof specInput>, project: string | null = null) {
    const { title, body, strategy = "single" } = specInput.parse(input);
    const row = db.prepare("INSERT INTO specs(id,title,body,thread,planningProject,strategy) VALUES((SELECT nextSpec FROM backlog_ids),?,?,?,?,?) ON CONFLICT(thread) DO NOTHING RETURNING *")
      .get(title, body, thread, project, strategy);
    if (!row) throw new Error("This thread already has a plan. Use show-plan before editing it.");
    return specRow.parse(row);
  }
  function saveSpec(input: z.input<typeof specInput>, mode: "edit" | "idea" | "publish" = "edit") {
    const { id, revision, title, body, planningProject, strategy = "single" } = specInput.parse(input);
    const row = id
      ? db.prepare("UPDATE specs SET title=?,body=?,needsSpec=COALESCE(?,needsSpec),planningProject=COALESCE(?,planningProject),revision=revision+1 WHERE id=? AND revision=? RETURNING *")
          .get(title, body, mode === "publish" ? 0 : null, planningProject ?? null, id, revision ?? null)
      : db.prepare("INSERT INTO specs(id,title,body,needsSpec,planningProject,strategy) VALUES((SELECT nextSpec FROM backlog_ids),?,?,?,?,?) RETURNING *")
          .get(title, body, Number(mode === "idea"), planningProject ?? null, strategy);
    if (!row) throw new Error("Spec changed. Reload before editing.");
    // Approval is about the text, which a new default project leaves as it was.
    if (id) db.prepare("UPDATE spec_approvals SET revision=revision+1 WHERE spec=? AND revision=? AND title=? AND body=?").run(id, revision!, title, body);
    return specRow.parse(row);
  }
  /** Leaves the revision alone, because the models are not part of what the user approves. A role that is left out keeps its choice. */
  function chooseModels(id: number, choice: Partial<Record<SpecRole, ModelChoice | null>>) {
    const current = spec(id);
    const text = (role: SpecRole) => { const chosen = choice[role] === undefined ? current[role] : choice[role]; return chosen && JSON.stringify(forStorage(chosen)); };
    db.prepare("UPDATE specs SET boss=?,builder=?,reviewer=? WHERE id=?").run(text("boss"), text("builder"), text("reviewer"), id);
  }
  function saveTicket(input: z.input<typeof ticketInput>) {
    const { id, revision, title, body, project, status, after, spec: parent, specialists, effort } = ticketInput.parse(input);
    const extra = specialists ? JSON.stringify(specialists) : null;
    const plan = spec(parent);
    for (let next = after; next !== null;) {
      if (next === id) throw new Error("This dependency would create a cycle.");
      const dependency = ticket(next);
      if (dependency.spec !== parent) throw new Error("Choose a dependency in the same spec.");
      next = dependency.after;
    }
    let outdated = false, level = effort ?? null;
    if (id) {
      const current = ticket(id);
      if (effort === undefined) level = current.effort;
      if (busy(current)) throw new Error("Stop this ticket before editing it.");
      if (current.pr && status === "done" && current.status !== "done" && current.syncNote !== "Merged")
        throw Error("Sync this ticket's PR before marking it done.");
      if (plan.strategy === "stacked" && current.pr && status === "ready")
        throw new Error("This ticket already has a stack PR. Use another ticket for follow-up work.");
      if (pending(id)) {
        if (plan.strategy === "stacked") throw new Error("Retry the pending stack publication before editing.");
        // The reviewed commit no longer answers the ticket, or a human finished it.
        outdated = title !== current.title || body !== current.body || project !== current.project || status === "done";
      }
      if (current.pr && current.project !== project) throw new Error("A ticket with a PR cannot change projects.");
    }
    // A savepoint, because the scratch import saves tickets inside its own transaction.
    db.exec("SAVEPOINT saveTicket");
    try {
      const row = id
        ? db.prepare("UPDATE tickets SET title=?,body=?,project=?,status=?,[after]=?,specialists=COALESCE(?,specialists),effort=?,revision=revision+1 WHERE spec=? AND id=? AND revision=? RETURNING *")
            .get(title, body, project, status, after, extra, level, parent, id, revision ?? null)
        : db.prepare("INSERT INTO tickets(id,title,body,project,status,[after],spec,specialists,effort,createdAt) VALUES((SELECT nextTicket FROM backlog_ids),?,?,?,?,?,?,COALESCE(?,'[]'),?,?) RETURNING *")
            .get(title, body, project, status, after, parent, extra, level, new Date().toISOString());
      if (!row) throw new Error("Ticket changed. Reload before editing.");
      if (outdated) forget(id!);
      if (id && status === "done") forgetRequest(id);
      const saved = storedRow.parse(row);
      db.exec("RELEASE saveTicket");
      return saved;
    } catch (error) {
      db.exec("ROLLBACK TO saveTicket");
      db.exec("RELEASE saveTicket");
      throw error;
    }
  }
  /** Everything Ting keeps about the tickets that this query selects. */
  function forgetWork(tickets: string, id: number) {
    for (const table of ["thread_usage", "review_answers"])
      db.prepare(`DELETE FROM ${table} WHERE thread IN (SELECT thread FROM ticket_threads WHERE ticket IN (${tickets}))`).run(id);
    for (const table of ["stack_pending", "ticket_approvals", "launched_tickets", "ticket_threads", "ticket_work", "ticket_commits", "ticket_ranges", "ticket_requests", "escaped_bugs"])
      db.prepare(`DELETE FROM ${table} WHERE ticket IN (${tickets})`).run(id);
  }
  function remove(target: z.infer<typeof deletion>) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const parent = list().find(s => s.id === (target.kind === "spec" ? target.id : target.spec));
      const stale = new Error("The backlog changed. Review it again before deleting.");
      if (!parent) throw stale;
      const active = new Error("Stop queued or running work before deleting.");
      if (target.kind === "ticket") {
        const current = parent.tickets.find(t => t.id === target.id);
        if (!current || current.revision !== target.revision) throw stale;
        if (busy(current)) throw active;
        const dependents = parent.tickets.filter(t => t.after === target.id).map(t => `T-${t.id}`);
        if (dependents.length) throw new Error(`Change the dependency on ${dependents.join(", ")} before deleting T-${target.id}.`);
        forgetWork("SELECT ?", target.id);
        const review = current.finding ? finalReviewOf(parent.id) : null;
        if (review) saveFinalReview(parent.id, { ...review, deleted: [...review.deleted, current.finding!] });
        db.prepare("DELETE FROM tickets WHERE id=?").run(target.id);
      } else {
        const revisions = new Map(target.tickets.map(t => [t.id, t.revision]));
        if (parent.revision !== target.revision || revisions.size !== parent.tickets.length ||
            parent.tickets.some(t => revisions.get(t.id) !== t.revision)) throw stale;
        if (parent.tickets.some(busy)) throw active;
        forgetWork("SELECT id FROM tickets WHERE spec=?", target.id);
        db.prepare("DELETE FROM escaped_bugs WHERE spec=?").run(target.id);
        db.prepare("DELETE FROM spec_approvals WHERE spec=?").run(target.id);
        db.prepare("DELETE FROM spec_runs WHERE spec=?").run(target.id);
        db.prepare("DELETE FROM final_reviews WHERE spec=?").run(target.id);
        db.prepare("DELETE FROM final_review_threads WHERE spec=?").run(target.id);
        db.prepare("DELETE FROM former_bosses WHERE spec=?").run(target.id);
        db.prepare("DELETE FROM spec_suggestions WHERE spec=?").run(target.id);
        db.prepare("DELETE FROM stack_layers WHERE spec=?").run(target.id);
        db.prepare("DELETE FROM spec_pulls WHERE spec=?").run(target.id);
        db.prepare("DELETE FROM scratch_imports WHERE spec=?").run(target.id);
        db.prepare("DELETE FROM tickets WHERE spec=?").run(target.id);
        db.prepare("DELETE FROM specs WHERE id=?").run(target.id);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function requireLinkable(link: SpecPull) {
    const plans = list();
    const plan = plans.find(s => s.id === link.spec)!;
    const prefix = `https://github.com/${link.repository}/pull/`.toLowerCase();
    if (plans.some(s => s.id !== link.spec && (s.branch === link.branch ||
        [s.docsPr, ...s.tickets.map(t => t.pr)].some(url => url?.toLowerCase() === prefix + link.number))))
      throw new Error("That branch or PR belongs to another spec.");
    if (db.prepare("SELECT 1 FROM stack_layers WHERE repository=? AND (spec=? OR number=? OR branch=?)")
          .get(link.repository, link.spec, link.number, link.branch) || plan.tickets.some(t => pending(t.id)))
      throw new Error("Finish existing publications before linking another PR.");
    if (plan.docsCommit && !plan.docsPr) throw new Error("Finish planning publication before linking a PR.");
    if ([plan.docsPr, ...plan.tickets.map(t => t.pr)].some(url => url?.toLowerCase().startsWith(prefix)) ||
        plan.pulls.some(p => p.repository.toLowerCase() === link.repository.toLowerCase()))
      throw new Error("This spec already has a PR in that repository.");
  }
  function insertPull(link: SpecPull) {
    db.prepare("INSERT INTO spec_pulls(spec,project,repository,number,branch,base,anchor) VALUES(?,?,?,?,?,?,?)")
      .run(link.spec, link.project, link.repository, link.number, link.branch, link.base, link.anchor);
  }
  /** Save the spec PR that Ting opened. The approved plan is the same, so its revision stays. */
  function recordSpecPull(link: SpecPull) {
    requireLinkable(link);
    insertPull(link);
  }
  function linkPull(link: SpecPull, revision: number) {
    const plan = list().find(s => s.id === link.spec);
    if (!plan || plan.revision !== revision) throw new Error("Spec changed. Reload before linking a PR.");
    if (plan.tickets.some(busy)) throw new Error("Stop queued or running work before linking a PR.");
    requireLinkable(link);
    db.exec("BEGIN IMMEDIATE");
    try {
      const row = db.prepare("UPDATE specs SET revision=revision+1 WHERE id=? AND revision=? RETURNING id").get(link.spec, revision);
      if (!row) throw new Error("Spec changed. Reload before linking a PR.");
      insertPull(link);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function codePull(t: StoredTicket, repository: string) {
    const repo = repository.toLowerCase();
    const prefix = `https://github.com/${repo}/pull/`;
    if (t.pr) return t.pr.toLowerCase().startsWith(prefix) ? Number(t.pr.split("/").pop()) : undefined;
    const plan = list().find(s => s.id === t.spec);
    if (!plan || plan.strategy === "stacked") return;
    return currentPull(plan, repository)?.number;
  }
  /** The PR that takes a spec's next commits in a repository. A merged one takes no more. */
  function currentPull(plan: ReturnType<typeof list>[number], repository: string) {
    const left = pullsOf(plan).filter(p => p.repository.toLowerCase() === repository.toLowerCase() && p.state !== "merged");
    return left.find(p => p.state === "open") ?? left[0];
  }
  function runBranch(id: number, project: string, repository: string, base: string) {
    const parent = list().find(s => s.id === id)!;
    const repo = repository.toLowerCase();
    const current = currentPull(parent, repository);
    const linked = parent.pulls.find(p => p.repository.toLowerCase() === repo);
    if (linked && linked.number === current?.number) {
      if (linked.base !== base) throw new Error("The linked PR targets a different base. Check project settings.");
      return { branch: linked.branch, planningPr: linked.number, docsCommit: linked.anchor };
    }
    if (!linked && parent.pulls.some(p => p.project === project)) throw new Error("The project's linked PR belongs to another repository.");
    // Work after a merge starts from the base again, on a branch and PR of its own.
    const merged = pullsOf(parent).filter(p => p.repository.toLowerCase() === repo && p.state === "merged").length;
    return { branch: merged ? `${parent.branch}-${merged + 1}` : parent.branch, planningPr: current?.number,
      docsCommit: current && current.url === parent.docsPr ? parent.docsCommit ?? undefined : undefined };
  }
  function recordDocs(id: number, revision: number, commit: string, pr: string | null) {
    const plan = list().find(s => s.id === id);
    if (plan?.strategy === "stacked" && (db.prepare("SELECT 1 FROM stack_layers WHERE spec=?").get(id) || plan.tickets.some(t => pending(t.id))))
      throw new Error("Publish planning docs before starting a stack.");
    if (plan?.pulls.length) throw new Error("Planning publication is unavailable after linking a PR.");
    if (plan?.tickets.some(busy)) throw new Error("Wait for running tickets before publishing docs.");
    const row = db.prepare("UPDATE specs SET docsCommit=?,docsPr=?,revision=revision+1 WHERE id=? AND revision=? AND docsPr IS NULL RETURNING *")
      .get(commit, pr, id, revision);
    if (!row) throw new Error("Spec changed. Check show-plan before publishing docs.");
    return specRow.parse(row);
  }
  function prepareRun(id: number, repository: string | null = null) {
    const run = runInput(id);
    const t = ticket(id);
    const parent = spec(t.spec);
    const after = t.after ? ticket(t.after) : null;
    const prior = after && { ...after, unmerged: unmerged(list().find(s => s.id === t.spec)!, after) };
    if (prior && !dependencyReady({ ...t, repository }, prior)) throw new Error(prior.unmerged ? `Waiting for T-${prior.id}. Merge PR #${prior.unmerged.split("/").pop()} to continue.`
      : `Waiting for T-${prior.id} to finish${parent.strategy === "stacked" ? " and merge" : ""}.`);
    return run;
  }
  /** The same for a run that has started. A ticket it builds on can be sent back meanwhile, which leaves that one's code where it was. */
  function prepareTarget(id: number, repository: string | null) {
    const { after } = ticket(id);
    return after && requestOf(after) ? runInput(id) : prepareRun(id, repository);
  }
  function runInput(id: number) {
    const t = ticket(id);
    if (t.status !== "ready") throw new Error("Mark this ticket ready before running it.");
    if (!t.project) throw new Error("Choose a project to implement this ticket.");
    const parent = spec(t.spec);
    if (parent.docsCommit && !parent.docsPr) throw new Error("Finish publishing the planning docs before starting tickets.");
    return {
      docsPr: parent.docsPr, docsCommit: parent.docsCommit,
      project: t.project, specThread: parent.thread, branch: parent.branch, title: parent.title,
      ticket: { kind: "ting" as const, ...runId(t), title: t.title, text: t.body, specText: parent.body },
    };
  }
  function pending(id: number) {
    const row = db.prepare("SELECT * FROM stack_pending WHERE ticket=?").get(id);
    return row == null ? null : z.object({ repository: z.string(), base: z.string(), parentTip: z.string().nullable(), tip: z.string(), body: z.string() }).parse(row);
  }
  const forget = (id: number) => { db.prepare("DELETE FROM stack_pending WHERE ticket=?").run(id); };
  function remember(id: number, repository: string, base: string, parentTip: string | null, tip: string, body: string) {
    db.prepare("INSERT INTO stack_pending(ticket,repository,base,parentTip,tip,body) VALUES(?,?,?,?,?,?)").run(id, repository, base, parentTip, tip, body);
  }
  function stackLayers(spec: number, repository: string) {
    return z.array(z.object({ number: z.number(), branch: z.string() })).parse(
      db.prepare("SELECT number,branch FROM stack_layers WHERE spec=? AND repository=? COLLATE NOCASE ORDER BY position").all(spec, repository));
  }
  /** The spec's layers in one repository, bottom first. */
  function layersOf(plan: ReturnType<typeof list>[number], repository: string): { number: number; branch: string; anchor?: string }[] {
    const seed =
      plan.pulls.find(p => p.repository.toLowerCase() === repository.toLowerCase()) ??
      (plan.docsPr?.toLowerCase().startsWith(`https://github.com/${repository}/pull/`.toLowerCase())
        ? { number: Number(plan.docsPr.split("/").pop()), branch: plan.branch, anchor: plan.docsCommit ?? undefined } : undefined);
    return [...(seed ? [seed] : []), ...stackLayers(plan.id, repository)];
  }
  function needsSpecPull(id: number, repository: string) {
    const plan = list().find(s => s.id === id)!;
    return plan.strategy === "stacked" && !layersOf(plan, repository).length;
  }
  /** Whether this ticket's own PR is the lowest unmerged layer, and whether the layer that targets it has merged. */
  function specPullOwner(t: StoredTicket) {
    const plan = list().find(s => s.id === t.spec)!;
    const repository = t.pr?.match(/github\.com\/([^/]+\/[^/]+)\/pull\//)?.[1];
    if (plan.strategy !== "stacked" || !repository) return null;
    const prefix = `https://github.com/${repository}/pull/`.toLowerCase();
    const owners = layersOf(plan, repository).map(l => plan.tickets.find(other => other.pr?.toLowerCase() === prefix + l.number));
    const bottom = owners.findIndex(o => o?.syncNote !== "Merged");
    return owners[bottom]?.id === t.id ? { accepted: owners[bottom + 1]?.syncNote === "Merged" } : null;
  }
  function stackPlan(id: number, repository: string, base: string) {
    const t = ticket(id);
    const plan = list().find(s => s.id === t.spec)!;
    if (plan.strategy !== "stacked") return null;
    if (t.pr) throw new Error("Already published this ticket.");
    const repo = repository.toLowerCase();
    const running = plan.tickets.find(other => other.id !== id && other.project === t.project && busy(other));
    if (running) throw Error(`T-${running.id} is running. A stacked spec runs one ticket at a time.`);
    const open = unmergedPull(plan.tickets, t);
    if (open) throw Error(specPullOwner(open) ? `T-${open.id} owns the spec PR. Wait for its approval before starting the next ticket.`
      : `Merge the PR for T-${open.id} into the spec PR before starting the next ticket.`);
    const saved = pending(id);
    if (saved && saved.repository.toLowerCase() !== repo) throw new Error("Restore the pending ticket’s repository.");
    const waiting = db.prepare(`SELECT t.id FROM tickets t JOIN stack_pending p ON p.ticket=t.id
      WHERE t.spec=? AND p.repository=? AND t.id<>?`).get(plan.id, repository, id);
    if (waiting) throw new Error(`Finish publishing T-${z.object({ id: z.number() }).parse(waiting).id} first.`);
    if (db.prepare("SELECT 1 FROM stack_layers WHERE spec=? AND project=? AND repository<>?").get(plan.id, t.project, repository))
      throw new Error("The project repository changed during the stack.");
    return { layers: layersOf(plan, repository), trunk: base, branch: `${plan.branch}-t${id}`, saved };
  }
  function syncLayer(t: StoredTicket, note: string, link: SpecPull & { from: string }, trunk: string, previous: number) {
    const plan = stackPlan(t.id, link.repository, trunk);
    const top = plan?.layers.at(-1);
    if (!top || top.number !== previous || top.branch !== link.base || link.project !== t.project ||
        t.spec !== link.spec || t.pr || plan?.layers.some(l => l.number === link.number || l.branch === link.branch) ||
        db.prepare("SELECT 1 FROM spec_pulls WHERE repository=? AND (number=? OR branch=?)").get(link.repository, link.number, link.branch))
      throw Error("Stack changed. Refresh before linking this PR.");
    db.exec("BEGIN IMMEDIATE");
    try {
      sync(t, note, link.anchor);
      saveCommits(t.id, link.repository, { base: link.from, tip: link.anchor });
      db.prepare("INSERT INTO stack_layers(spec,repository,project,number,branch) VALUES(?,?,?,?,?)")
        .run(t.spec, link.repository, t.project, link.number, link.branch);
      db.prepare("UPDATE tickets SET status='review', pr=? WHERE id=?")
        .run(`https://github.com/${link.repository}/pull/${link.number}`, t.id);
      db.exec("COMMIT");
      return true;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  /** `link`: the PR the user opened for this ticket, whose work starts at `from`. */
  function sync(t: StoredTicket, reviewed: string, head: string, link?: SpecPull & { from: string }) {
    const owner = reviewed === "Approved" || reviewed === "In review" ? specPullOwner(t) : null;
    const note = owner && (owner.accepted || reviewed === "Approved") ? SPEC_PR_OPEN : reviewed;
    if (busy(t) || pending(t.id) || !t.project || !canSync(t) || ticket(t.id).revision !== t.revision)
      throw Error("Ticket changed or busy. Refresh before syncing.");
    if (link) {
      const plan = list().find(s => s.id === t.spec)!;
      const root = plan.pulls.find(p => p.repository.toLowerCase() === link.repository.toLowerCase());
      if (link.spec !== t.spec || link.project !== t.project || t.pr ||
          (root && (root.number !== link.number || root.branch !== link.branch || root.base !== link.base || root.project !== link.project)) ||
          (plan.strategy === "stacked" && plan.tickets.some(other => other.pr?.toLowerCase() === `https://github.com/${link.repository}/pull/${link.number}`.toLowerCase())))
        throw Error("Check the existing spec PR before linking this ticket.");
      if (!root) {
        linkPull(link, plan.revision);
        db.prepare("UPDATE spec_approvals SET revision=revision+1 WHERE spec=? AND revision=?").run(plan.id, plan.revision);
      }
    }
    const pr = link ? `https://github.com/${link.repository}/pull/${link.number}` : t.pr;
    // With a PR per ticket, an approved one still has to merge into the spec PR.
    const done = note === "Merged" || note === SPEC_PR_OPEN || (note === "Approved" && spec(t.spec).strategy === "single");
    const status = !pr ? t.status : done ? "done" : "review";
    if (t.syncNote === note && t.syncedHead === head && t.status === status && t.pr === pr) return false;
    if (link) saveCommits(t.id, link.repository, { base: link.from, tip: link.anchor });
    db.prepare("UPDATE tickets SET status=?, pr=?, syncNote=?, syncedHead=?, finding=CASE WHEN ?='done' THEN NULL ELSE finding END, revision=revision+1 WHERE id=? AND revision=?")
      .run(status, pr, note, head, status, t.id, t.revision);
    if (status === "done") forgetRequest(t.id);
    if (status === "done" && t.status !== "done") forgetHeads(t.spec);
    keepApproval(t);
    return true;
  }
  /** The user moved a To do ticket to Ready. Its text is the same, so an approval of it stays. */
  function markReady(t: Pick<StoredTicket, "id" | "revision">) {
    if (!db.prepare("UPDATE tickets SET status='ready', revision=revision+1 WHERE id=? AND revision=? AND status='todo' RETURNING id").get(t.id, t.revision))
      throw new Error("Ticket changed. Reload before editing.");
    keepApproval(t);
  }
  /** Ting recorded progress on `t`, as it was before. The work is still what the user approved. */
  function keepApproval(t: Pick<StoredTicket, "id" | "revision">) {
    db.prepare("UPDATE ticket_approvals SET revision=revision+1 WHERE ticket=? AND revision=?").run(t.id, t.revision);
  }
  /** The spec's code moved, so what GitHub last said about its commits is out of date. */
  function forgetHeads(spec: number) {
    for (const p of specPulls(list().find(s => s.id === spec)!))
      db.prepare("UPDATE pull_states SET head=NULL WHERE repository=? AND number=?").run(p.repository, p.number);
  }
  /** What each run of these tickets published, oldest first. */
  function commitsOf(tickets: number[]) {
    return z.array(savedCommits).parse(db.prepare(`SELECT ticket, repository, base, tip, earlierMissing FROM ticket_ranges WHERE ticket IN (${tickets.map(() => "?").join(",")}) ORDER BY id`).all(...tickets));
  }
  /** A run that goes on from the ticket's last one is the same piece of work. Any other run may have other tickets' work before it. */
  function saveCommits(ticket: number, repository: string, { base, tip }: Commits) {
    const last = commitsOf([ticket]).at(-1);
    if (last?.repository.toLowerCase() === repository.toLowerCase() && (last.base === base || last.tip === base))
      db.prepare("UPDATE ticket_ranges SET tip=? WHERE id=(SELECT max(id) FROM ticket_ranges WHERE ticket=?)").run(tip, ticket);
    // Only a ticket that was published before has an old run or a PR.
    else db.prepare("INSERT INTO ticket_ranges(ticket,repository,base,tip,earlierMissing) VALUES(?,?,?,?,(SELECT (oldRun IS NOT NULL OR pr IS NOT NULL) AND ? FROM tickets WHERE id=?))")
      .run(ticket, repository, base, tip, last ? 0 : 1, ticket);
  }
  function passed(id: number, repo: string, pr: number, commits: Commits | null = null) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const before = ticket(id);
      if (commits) saveCommits(id, repo, commits);
      const parent = spec(before.spec);
      const result = storedRow.parse(db.prepare("UPDATE tickets SET status=?, syncNote=NULL, syncedHead=NULL, finding=NULL, oldRun=NULL, pr=?, revision=revision+1 WHERE id=? RETURNING *")
        .get(parent.strategy === "stacked" ? "review" : "done", `https://github.com/${repo}/pull/${pr}`, id));
      if (parent.strategy === "stacked") {
        db.prepare("INSERT INTO stack_layers(spec,repository,project,number,branch) VALUES(?,?,?,?,?)")
          .run(parent.id, repo, result.project, pr, `${parent.branch}-t${id}`);
      }
      forget(id);
      forgetRequest(id);
      forgetHeads(before.spec);
      keepApproval(before);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function attach(id: number, thread: string, project: string) {
    return specRow.parse(db.prepare("UPDATE specs SET thread=?,planningProject=? WHERE id=? RETURNING *").get(thread, project, id));
  }
  /** Another thread leads the spec from here on. Everything else about it stays as it is. */
  function handOver(id: number, from: string, to: string, boss: ModelChoice) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!db.prepare("UPDATE specs SET thread=? WHERE id=? AND thread=? RETURNING id").get(to, id, from)) throw new Error(`The thread of S-${id} changed meanwhile.`);
      chooseModels(id, { boss });
      db.prepare("INSERT INTO former_bosses(thread,spec) VALUES(?,?)").run(from, id);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  /** The spec that this thread led before another one took over. */
  function ledBefore(thread: string) {
    const row = z.object({ spec: z.number() }).nullish().parse(db.prepare("SELECT spec FROM former_bosses WHERE thread=?").get(thread));
    return row ? spec(row.spec) : null;
  }
  /** Refuses a thread that led this spec before, or any spec when none is named. */
  function requireNoOtherBoss(thread: string | undefined, id?: number) {
    const led = thread ? ledBefore(thread) : null;
    if (led && (id === undefined || led.id === id)) throw new Error(`Another thread, ${led.thread}, leads S-${led.id} now. This one can't change it any more, so stop here and tell the user.`);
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
    if (!row) {
      requireNoOtherBoss(thread);
      throw new Error("Use this command in a Ting planning thread.");
    }
    return specRow.parse(row);
  }
  /** The PRs that ship a spec, with what GitHub last said about them. */
  function pullsOf(plan: ReturnType<typeof list>[number]) {
    return specPulls(plan).map(p => {
      const row = db.prepare("SELECT state, head, target, checks, followUp, mergedAt, requests FROM pull_states WHERE repository=? AND number=?").get(p.repository, p.number);
      const saved = row == null ? { state: p.state, head: null, target: null, checks: null, followUp: null, mergedAt: null, requests: null } : pullRow.parse(row);
      const known = saved.checks && pullChecks.parse(JSON.parse(saved.checks));
      const did = saved.followUp ? followUp.parse(JSON.parse(saved.followUp)) : noFollowUp;
      const state = p.state === "merged" ? p.state : saved.state;
      const requests = state === "open" && saved.requests ? z.array(changeRequest).parse(JSON.parse(saved.requests)) : [];
      return { ...p, state, head: saved.head, target: saved.target, mergedAt: saved.mergedAt,
        known: known && known.head === saved.head && known.target === saved.target ? known : null,
        followUp: did, requests: requests.filter(r => !did.handledReviews.includes(r.review)) };
    });
  }
  /** The PR that ships a Done ticket's work, while it is not merged. A ticket's own PR may only lead into the spec PR. */
  function unmerged(plan: ReturnType<typeof list>[number], t: StoredTicket) {
    if (t.status !== "done" || !t.pr) return null;
    const pulls = pullsOf(plan);
    const own = pulls.find(p => p.url.toLowerCase() === t.pr!.toLowerCase());
    return (own ? [own] : pulls.filter(p => inRepository(t.pr, p.repository))).find(p => p.state !== "merged")?.url ?? null;
  }
  function savePullState(repository: string, number: number, state: "open" | "merged" | "closed", head: string, target: string, mergedAt: string | null) {
    db.prepare("INSERT INTO pull_states(repository,number,state,head,target,mergedAt) VALUES(?,?,?,?,?,?) ON CONFLICT DO UPDATE SET state=excluded.state, head=excluded.head, target=excluded.target, mergedAt=excluded.mergedAt").run(repository, number, state, head, target, mergedAt);
  }
  function savePullChecks(repository: string, number: number, checks: PullChecks) {
    db.prepare("UPDATE pull_states SET checks=? WHERE repository=? AND number=?").run(JSON.stringify(checks), repository, number);
  }
  /** Every open request, also one the user has dealt with. */
  function requestsOf(repository: string, number: number) {
    const row = z.object({ requests: z.string().nullable() }).nullish().parse(db.prepare("SELECT requests FROM pull_states WHERE repository=? AND number=?").get(repository, number));
    return row?.requests ? z.array(changeRequest).parse(JSON.parse(row.requests)) : [];
  }
  function saveRequests(repository: string, number: number, requests: ChangeRequest[]) {
    db.prepare("UPDATE pull_states SET requests=? WHERE repository=? AND number=?").run(JSON.stringify(requests), repository, number);
  }
  function saveFollowUp({ repository, number }: { repository: string; number: number }, change: Partial<FollowUp>) {
    const { followUp: saved } = z.object({ followUp: z.string().nullable() }).parse(db.prepare("SELECT followUp FROM pull_states WHERE repository=? AND number=?").get(repository, number));
    const current = saved ? followUp.parse(JSON.parse(saved)) : noFollowUp;
    db.prepare("UPDATE pull_states SET followUp=? WHERE repository=? AND number=?").run(JSON.stringify({ ...current, ...change }), repository, number);
  }
  /**
   * Send the last ticket on a PR back to Ready to fix it, and remember that this was the one try. Returns the
   * ticket, or null when none can take it: a ticket with its own PR into the spec's is never reopened, and one
   * with a finding that was closed without a fix has to keep it.
   */
  function startFix(id: number, url: string, notes: string, oldRuns: Map<number, OldRun>) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const plan = list().find(s => s.id === id)!;
      const pull = pullsOf(plan).find(p => p.url === url)!;
      const t = plan.tickets.filter(t => t.status === "done" && t.project && !t.finding && !busy(t) && t.pr?.toLowerCase() === url.toLowerCase()).at(-1);
      const link = { spec: id, project: t?.project ?? "", repository: pull.repository, number: pull.number, branch: pull.known!.branch, base: pull.known!.target, anchor: pull.known!.head };
      const ticket = t && sendBack(plan, t, link, null, oldRuns) ? t.id : null;
      saveFollowUp(pull, { fix: { ticket, notes, asked: t ? askOf(t) : null } });
      db.exec("COMMIT");
      return ticket;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const askOf = (t: StoredTicket) => JSON.stringify([t.title, t.body, t.project]);
  /**
   * The PR is good again, so its next problem gets a try of its own. `ended`: the fix run that ended without a pass, if
   * any. Its ticket was finished before the fix, so it is Done again, unless the user has changed what it asks for.
   * `passed`: what the fix put on the PR when it did pass.
   */
  function endFix(id: number, url: string, ended: string | null, passed: PassedChange | null) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const plan = list().find(s => s.id === id)!;
      const pull = pullsOf(plan).find(p => p.url === url)!;
      const { fix } = pull.followUp;
      const t = plan.tickets.find(t => t.id === fix?.ticket && t.status !== "done" && !requestOf(t.id));
      const over = !t || (!!ended && t.status === "ready" && !busy(t) && askOf(t) === fix!.asked);
      if (t && over) {
        // That run says nothing about the code on the PR.
        db.prepare("UPDATE tickets SET status='done', pr=?, syncNote=NULL, syncedHead=NULL, oldRun=?, revision=revision+1 WHERE id=?").run(url, ended, t.id);
        keepApproval(t);
        const change = changeBefore(t.id);
        if (change?.prHead) noteUnknown(plan, t.id, pull, change, change.prHead);
      } else if (fix?.ticket && passed) noteUnknown(plan, fix.ticket, pull, passed, passed.head);
      if (over) saveFollowUp(pull, { fix: null, told: null });
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  /** Remember with this ticket's change that someone else put code on the PR since `from`. */
  function noteUnknown(plan: ReturnType<typeof list>[number], id: number, pull: { repository: string; head: string | null }, change: PassedChange, from: string) {
    const unknown = pull.head && unknownSince(plan, id, { ...pull, head: pull.head }, from);
    if (unknown) db.prepare("UPDATE tickets SET passedChange=? WHERE id=?").run(JSON.stringify({ ...change, later: [...change.later, unknown] }), id);
  }
  /** The last commit on the PR since `from` that no other ticket put there. Null when there is none. */
  function unknownSince(plan: ReturnType<typeof list>[number], id: number, pull: { repository: string; head: string }, from: string) {
    const others = commitsOf(plan.tickets.map(t => t.id)).filter(c => c.ticket !== id && c.repository.toLowerCase() === pull.repository.toLowerCase());
    let at = pull.head;
    // Each run starts from, or was reconciled with, the head that it then replaces.
    for (let c; at !== from && (c = others.find(c => c.tip === at)); ) at = c.base;
    return at === from ? null : at;
  }
  /** What the PR asked of this ticket, while it is the one that fixes it. */
  function fixNotes(t: StoredTicket) {
    return pullsOf(list().find(s => s.id === t.spec)!).find(p => p.followUp.fix?.ticket === t.id)?.followUp.fix?.notes ?? null;
  }
  function finalReviewOf(id: number): FinalReview | null {
    const row = db.prepare("SELECT review FROM final_reviews WHERE spec=?").get(id);
    return row == null ? null : finalReview.parse(JSON.parse(z.object({ review: z.string() }).parse(row).review));
  }
  function saveFinalReview(id: number, review: FinalReview) {
    db.prepare("INSERT INTO final_reviews(spec,review) VALUES(?,?) ON CONFLICT DO UPDATE SET review=excluded.review").run(id, JSON.stringify(review));
  }
  function saveFinalReviewer(thread: string, spec: number) {
    db.prepare("INSERT INTO final_review_threads(thread,spec) VALUES(?,?) ON CONFLICT DO NOTHING").run(thread, spec);
  }
  /** The spec whose final review this thread did. */
  function reviewedSpec(thread: string) {
    return z.object({ spec: z.number() }).nullish().parse(db.prepare("SELECT spec FROM final_review_threads WHERE thread=?").get(thread))?.spec ?? null;
  }
  /** Findings whose ticket was deleted or marked Done before it solved them. */
  function closedFindings(plan: ReturnType<typeof list>[number]) {
    return [...finalReviewOf(plan.id)?.deleted ?? [], ...plan.tickets.flatMap(t => t.status === "done" && t.finding ? [t.finding] : [])];
  }
  /** The user leaves the closed findings as they are. */
  function acceptFindings(id: number) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const review = finalReviewOf(id)!;
      saveFinalReview(id, { ...review, deleted: [], accepted: [...review.accepted, ...closedFindings(list().find(s => s.id === id)!)] });
      db.prepare("UPDATE tickets SET finding=NULL WHERE spec=? AND status='done'").run(id);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  /** Put a Done ticket back to Ready on the PR it is in. False when its work can't change there anymore. */
  function sendBack(plan: ReturnType<typeof list>[number], t: StoredTicket, pull: SpecPull | undefined, finding: string | null, oldRuns: Map<number, OldRun>) {
    const known = !pull || t.pr!.toLowerCase() === plan.docsPr?.toLowerCase() || plan.pulls.some(p => p.repository === pull.repository && p.number === pull.number);
    // A spec holds one link per repository. If a merged PR has it, this ticket has to keep its own.
    const held = !known && plan.pulls.some(p => p.repository.toLowerCase() === pull.repository.toLowerCase());
    // A ticket with its own PR is never reopened, and nothing can be added to a merged PR.
    if (plan.strategy === "stacked" || !unmerged(plan, t) || held) return false;
    // The spec's PR may be known only from its tickets, and these are about to lose their link.
    if (!known) {
      insertPull(pull);
      plan.pulls.push(pull);
    }
    const old = oldRuns.get(t.id);
    db.prepare("UPDATE tickets SET status='ready', pr=NULL, syncNote=NULL, syncedHead=NULL, finding=?, oldRun=?, passedChange=?, revision=revision+1 WHERE id=?")
      .run(finding, old?.queuedAt ?? "", old?.change ? JSON.stringify({ ...old.change, prHead: pull?.anchor }) : null, t.id);
    keepApproval(t);
    return true;
  }
  /** The passed change that was on the PR when this ticket was last sent back, or that a fix put there before someone else added code. */
  function changeBefore(id: number): PassedChange | null {
    const { passedChange } = z.object({ passedChange: z.string().nullable() }).parse(db.prepare("SELECT passedChange FROM tickets WHERE id=?").get(id));
    return passedChange === null ? null : passedChangeShape.parse(JSON.parse(passedChange));
  }
  /** Why a person sent this ticket back, until it passes again. */
  function requestOf(id: number): TicketRequest | null {
    const row = db.prepare("SELECT request FROM ticket_requests WHERE ticket=?").get(id);
    return row == null ? null : ticketRequest.parse(JSON.parse(z.object({ request: z.string() }).parse(row).request));
  }
  /** How often a person sent this ticket back. Null when Ting did not count from the start. */
  function correctionsOf(id: number) {
    return z.object({ corrections: z.number().nullable() }).parse(db.prepare("SELECT corrections FROM tickets WHERE id=?").get(id)).corrections;
  }
  const forgetRequest = (id: number) => { db.prepare("DELETE FROM ticket_requests WHERE ticket=?").run(id); };
  /** A person sends Done tickets on one open PR back: all of them, or none. `reviews`: the reviews on GitHub this deals with. */
  function requestChanges(link: SpecPull, requests: Map<number, TicketRequest>, reviews: number[], oldRuns: Map<number, OldRun>) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const plan = list().find(s => s.id === link.spec)!;
      const url = `https://github.com/${link.repository}/pull/${link.number}`.toLowerCase();
      const pull = pullsOf(plan).find(p => p.url.toLowerCase() === url)!;
      for (const [id, request] of requests) {
        const t = plan.tickets.find(t => t.id === id);
        if (!t || t.status !== "done" || busy(t) || t.pr?.toLowerCase() !== url || !sendBack(plan, t, { ...link, project: t.project! }, t.finding ?? null, oldRuns))
          throw new Error(`T-${id} can't be sent back anymore. Reload to see why.`);
        db.prepare("INSERT INTO ticket_requests(ticket,request) VALUES(?,?)").run(id, JSON.stringify(request));
        db.prepare("UPDATE tickets SET corrections=corrections+1 WHERE id=?").run(id); // NULL stays unknown
        launched.remove(id); // a restart must not take it for work that was cut off
      }
      // New code gets a new try at the checks. Until then this ticket does what the user asked for.
      saveFollowUp(pull, { handledReviews: [...pull.followUp.handledReviews, ...reviews], ...(requests.has(pull.followUp.fix?.ticket ?? 0) && { fix: null, told: null }) });
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  /**
   * Save a completed final review together with what follows from it. A ticket whose work can still change goes back
   * to Ready. Everything else becomes a new To do ticket. `oldRuns`: when each ticket's last run was queued.
   * Returns the tickets that went back and the new ones.
   */
  function finishFinalReview(id: number, review: FinalReview, { problems, missing, bugs }: FinalFindings, pulls: SpecPull[], oldRuns: Map<number, OldRun>) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const plan = list().find(s => s.id === id)!;
      const back: number[] = [], added: number[] = [];
      const add = (title: string, body: string, project: string | null, finding: string) => {
        const t = saveTicket({ spec: id, title: title.slice(0, 200), body: body.slice(0, 60000), project, status: "todo" });
        db.prepare("UPDATE tickets SET finding=? WHERE id=?").run(finding, t.id);
        added.push(t.id);
      };
      for (const { ticket: n, text } of problems) {
        const t = plan.tickets.find(other => other.id === n)!;
        const pull = pulls.find(p => t.pr?.toLowerCase() === `https://github.com/${p.repository}/pull/${p.number}`.toLowerCase());
        if (sendBack(plan, t, pull, text, oldRuns)) back.push(n);
        else add(`Fix T-${n}: ${t.title}`, `The final review of the spec found a problem in the finished work of T-${n}.\n\n${text}`, t.project, text);
      }
      const projects = new Set(plan.tickets.map(t => t.project));
      for (const { title, body } of missing)
        add(title, body, projects.size === 1 ? [...projects][0]! : null, `${title}\n${body}`);
      // A later review repeats the heading of a problem that is still there. That is the same bug.
      const known = new Set(escapedBugs(id).filter(b => b.source === "final-review").map(b => headingOf(b.proof)));
      for (const bug of bugs) if (!known.has(headingOf(bug.proof))) saveEscapedBug(id, { ...bug, source: "final-review" });
      saveFinalReview(id, review);
      db.exec("COMMIT");
      return { back, added };
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const headingOf = (proof: string) => proof.split("\n")[0]!.trim().toLowerCase();
  function saveEscapedBug(spec: number, { ticket, source, severity, proof }: EscapedBug) {
    db.prepare("INSERT INTO escaped_bugs(spec,ticket,source,severity,proof,createdAt) VALUES(?,?,?,?,?,?)").run(spec, ticket, source, severity, proof, new Date().toISOString());
  }
  function escapedBugs(spec: number): EscapedBug[] {
    return z.array(z.object({ ticket: id.nullable(), source: z.enum(bugSources), severity: z.enum(severities).nullable(), proof: z.string() }))
      .parse(db.prepare("SELECT ticket,source,severity,proof FROM escaped_bugs WHERE spec=? ORDER BY id").all(spec));
  }
  function suggestionOf(spec: number): Suggestion | null {
    const row = db.prepare("SELECT suggestion FROM spec_suggestions WHERE spec=?").get(spec);
    return row == null ? null : suggestion.parse(JSON.parse(z.object({ suggestion: z.string() }).parse(row).suggestion));
  }
  function saveSuggestion(spec: number, value: Suggestion) {
    db.prepare("INSERT INTO spec_suggestions(spec,suggestion) VALUES(?,?) ON CONFLICT DO UPDATE SET suggestion=excluded.suggestion").run(spec, JSON.stringify(value));
  }
  /** The user answers a suggestion, once. Returns what it was. */
  function closeSuggestion(spec: number) {
    const open = suggestionOf(spec);
    if (open?.status !== "open") throw new Error("This suggestion was already answered.");
    saveSuggestion(spec, { status: "closed" });
    return open;
  }
  /** Makes the suggested check a ticket in a spec of its own, which nobody has approved. */
  function acceptSuggestion(from: number) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const { times, what, title, body, project } = closeSuggestion(from);
      const made = saveSpec({ title, body: `Reviews of S-${from} “${spec(from).title}” found the same kind of bug ${times} times. ${what}`, planningProject: project });
      saveTicket({ spec: made.id, title, body, project, status: project ? "ready" : "todo" });
      db.exec("COMMIT");
      return made;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const revisionRow = z.object({ revision: id });
  const approvedSpec = (id: number) => {
    const row = db.prepare("SELECT revision FROM spec_approvals WHERE spec=?").get(id);
    return row == null ? null : revisionRow.parse(row).revision;
  };
  /** The text the user approved, once the spec says something else. Its parts are null when Ting never kept them. */
  function oldText(s: Pick<StoredSpec, "id" | "revision" | "title" | "body">) {
    const row = db.prepare("SELECT title, body FROM spec_approvals WHERE spec=? AND revision<>?").get(s.id, s.revision);
    if (row == null) return null;
    const old = approvedText.parse(row);
    return old.title === s.title && old.body === s.body ? null : old;
  }
  const isApproved = {
    spec: (s: Pick<StoredSpec, "id" | "revision">) => approvedSpec(s.id) === s.revision,
    ticket(t: Pick<StoredTicket, "id" | "revision">) {
      const row = db.prepare("SELECT revision FROM ticket_approvals WHERE ticket=?").get(t.id);
      return row != null && revisionRow.parse(row).revision === t.revision;
    },
  };
  function approve(input: Approval) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const plan = list().find(s => s.id === input.id);
      if (!plan || plan.revision !== input.revision || input.tickets.some(a => !plan.tickets.some(t => t.id === a.id && t.revision === a.revision)))
        throw new Error("The plan changed. Read it again before approving.");
      db.prepare("INSERT INTO spec_approvals(spec,revision,title,body) VALUES(?,?,?,?) ON CONFLICT DO UPDATE SET revision=excluded.revision, title=excluded.title, body=excluded.body")
        .run(plan.id, plan.revision, plan.title, plan.body);
      for (const t of input.tickets)
        db.prepare("INSERT INTO ticket_approvals(ticket,revision) VALUES(?,?) ON CONFLICT DO UPDATE SET revision=excluded.revision").run(t.id, t.revision);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  /** Before every start. Only `approve` can make this pass, and only the Ting page can call that. In a dropped spec nothing starts. */
  function requireApproved(id: number) {
    const t = ticket(id), plan = spec(t.spec);
    requireNotDropped(plan);
    if (!isApproved.spec(plan)) throw new Error(notApproved(`S-${plan.id}`, plan.id));
    if (!isApproved.ticket(t)) throw new Error(notApproved(`T-${id}`, plan.id));
  }
  function saveRun(id: number, run: SavedRun | null) {
    if (run) db.prepare("INSERT INTO spec_runs(spec,run) VALUES(?,?) ON CONFLICT DO UPDATE SET run=excluded.run").run(id, JSON.stringify(run));
    else db.prepare("DELETE FROM spec_runs WHERE spec=?").run(id);
  }
  function savedRuns() {
    const rows = z.array(z.object({ spec: id, run: z.string() })).parse(db.prepare("SELECT spec,run FROM spec_runs").all());
    return new Map(rows.map(row => [row.spec, savedRun.parse(JSON.parse(row.run))]));
  }
  const launched = {
    add(id: number) { db.prepare("INSERT INTO launched_tickets(ticket) VALUES(?) ON CONFLICT DO NOTHING").run(id); },
    remove(id: number) { db.prepare("DELETE FROM launched_tickets WHERE ticket=?").run(id); },
    clear() { db.exec("DELETE FROM launched_tickets"); },
    list: () => z.array(z.object({ ticket: id })).parse(db.prepare("SELECT ticket FROM launched_tickets ORDER BY ticket").all()).map(row => row.ticket),
  };
  function requireNotDropped(s: Pick<StoredSpec, "id" | "droppedAt">) {
    if (s.droppedAt) throw new Error(`S-${s.id} is dropped. Bring it back first.`);
  }
  /** The user won't finish this spec. Its tickets, approval and pull requests are kept. */
  function drop(id: number) {
    if (!db.prepare("UPDATE specs SET droppedAt=? WHERE id=? AND droppedAt IS NULL RETURNING id").get(new Date().toISOString(), id)) throw new Error("This spec is already dropped.");
  }
  /** The user goes on with a spec they had dropped. Its tickets and approval were kept. */
  function bringBack(id: number) {
    if (!db.prepare("UPDATE specs SET droppedAt=NULL WHERE id=? AND droppedAt IS NOT NULL RETURNING id").get(id)) throw new Error("This spec is not dropped.");
  }
  return { suggestionOf, saveSuggestion, closeSuggestion, acceptSuggestion, drop, bringBack, requireNotDropped, saveEscapedBug, escapedBugs, closedFindings, acceptFindings, finalReviewOf, saveFinalReview, saveFinalReviewer, reviewedSpec, finishFinalReview, approve, approvedSpec, oldText, isApproved, requireApproved, saveRun, savedRuns, launched, pullsOf, unmerged, savePullState, savePullChecks, saveFollowUp, requestsOf, saveRequests, requestOf, correctionsOf, requestChanges, changeBefore, startFix, endFix, fixNotes, needsSpecPull, recordSpecPull, syncLayer, sync, codePull, stackPlan, pending, remember, forget, linkPull, runBranch, remove, recordDocs, linkedPlan, list, spec, ticket, createPlan, saveSpec, chooseModels, saveTicket, markReady, prepareRun, prepareTarget, passed, commitsOf, saveCommits, attach, handOver, ledBefore, requireNoOtherBoss, forThread };
}

export function exportPlan(spec: StoredSpec & { tickets: StoredTicket[] }) {
  return [
    `# S-${spec.id} · ${spec.title}`,
    `${spec.tickets.filter(t => t.status === "done").length}/${spec.tickets.length} tickets done`,
    spec.body,
    ...spec.tickets.flatMap(t => [
      `## T-${t.id} · ${t.title}`,
      [t.status, t.project ?? "Unassigned", t.after && `After T-${t.after}`, t.specialists.length && `Specialists ${t.specialists.join(", ")}`, t.effort && `Effort ${t.effort}`, t.pr].filter(Boolean).join(" · "),
      t.body,
    ]),
  ].join("\n\n");
}
