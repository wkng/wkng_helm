import { providerTokens, tokens } from "./tokens.ts";
import { executionSchema, skillName, specialistConfig } from "./execution-skills.ts";
// RPC contract between the Ting page (app.tsx) and the server. The app imports only its type.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { approvedText, specPull, deletion, linkedPlanShape, specInput, ticketInput as sharedTicketInput, storedSpec, storedTicket } from "./backlog.ts";
import { draft, grillSkill, grillingEntry } from "./drafts.ts";
import { z } from "zod";
import { searchHit, specDetail, specSummary, ticketDetail } from "./board.ts";
import { evidenceMode, evidenceView, specEvidence } from "./evidence-model.ts";
import { ticketCode } from "./code.ts";
import { ghAccount } from "./gh-accounts.ts";
import { modelChoice } from "./model-choice.ts";
import { lookLine, runRecordShape } from "./run-record.ts";
import { fileChange } from "./file-change.ts";
import { columns, marks, specStates } from "./states.ts";

const relativeDir = z
  .string()
  .regex(/^[\w.-]+(\/[\w.-]+)*$/, "A folder inside the project, like .scratch")
  .refine((d) => !d.split("/").some((s) => s === "." || s === ".."), "Stay inside the project");

const github = {
  repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/, "Use owner/name"),
  githubUser: z.string().regex(/^[\w-]+$/, "A gh account name"),
};

/** A git branch name: no `..`, no leading `-` or `/`. */
const branchName = z
  .string()
  .regex(/^[\w][\w./-]{0,199}$/, "A branch name, like main")
  .refine((b) => !b.includes("..") && !b.endsWith("/") && !b.endsWith(".lock"), "A branch name, like main");

/**
 * `spec`: each ticket of a spec is pushed to one branch, `ting/spec-<spec>`, and adds to that branch's PR;
 * a spec's tickets run one at a time. `ticket`: each ticket opens its own PR.
 */
const pullRequestMode = z.enum(["ticket", "spec"]);

/**
 * Where one bb project keeps its specs and tickets. A local tracker's GitHub repo shows code, runs tickets,
 * and is where its tickets are read and runs build: on `baseBranch`, or the repo's default branch when that is null.
 */
export const trackerConfig = z.discriminatedUnion("kind", [
  z.object({ skills: executionSchema.partial().optional(), specialists: specialistConfig.optional(), evidence: evidenceMode.optional(), kind: z.literal("ting"), code: z.object({ ...github, baseBranch: branchName.nullable() }).nullable(), pullRequests: z.literal("spec") }).strict(),
  // `nightly`: the 02:00 run takes this project's eligible afk issues.
  z.object({ skills: executionSchema.partial().optional(), specialists: specialistConfig.optional(), evidence: evidenceMode.optional(), kind: z.literal("github"), ...github, nightly: z.boolean().default(false), pullRequests: pullRequestMode.default("ticket") }).strict(),
  z.object({ skills: executionSchema.partial().optional(), specialists: specialistConfig.optional(), evidence: evidenceMode.optional(), kind: z.literal("local"), directory: relativeDir, code: z.object({ ...github, baseBranch: branchName.nullable().default(null) }).strict().nullable(), pullRequests: pullRequestMode.optional().transform(() => "spec" as const) }).strict(),
]);
export type TrackerConfig = z.infer<typeof trackerConfig>;

const projectId = z.string().regex(/^proj_[a-z0-9]{1,40}$/);
const itemId = z.string().regex(/^[\w.-]{1,100}$/);

export const trackersTag = "trackers";
export const ghAccountsTag = "gh-accounts";
export const boardTag = (input: { project: string }) => [`board:${input.project}`];

const ticketInput = z.object({ project: projectId, spec: itemId, ticket: itemId }).strict();
export const viewedTag = (input: { project: string; spec: string; ticket: string }) => `viewed:${input.project}:${input.spec}:${input.ticket}`;

export const draftTag = (input: { threadId: string }) => [`draft:${input.threadId}`];
export const draftsTag = (input: { project: string }) => [`drafts:${input.project}`];
export const runsTag = (input: { project: string }) => [`runs:${input.project}`];
export const slotsTag = "slots";
export const modelSettingsTag = "model-settings";
export const evidenceTag = "evidence";

/**
 * A ticket's run; `interrupted` when it never finished because the plugin reloaded. A GitHub run has
 * `spec: null` and `ticket` the issue number; a markdown run has both the spec slug and `NN`.
 */
export const runView = runRecordShape.extend({ interrupted: z.boolean() });
const fileStat = z.object({ path: z.string(), additions: z.number(), deletions: z.number() });

/** `locked`: why the switch cannot be changed now. */
const skillSwitch = z.object({ on: z.boolean(), locked: z.string().nullable() });
const skillRow = z.object({ name: z.string(), description: z.string().nullable(), missing: z.boolean(), note: z.string().nullable(), implement: skillSwitch, review: skillSwitch });
export type SkillRow = z.infer<typeof skillRow>;

/** How many tickets of a spec run at once at most. */
export const MAX_PARALLEL = 3;

const changesOfTicket = z.discriminatedUnion("kind", [
  /** Being built: bb's Git plugin compares the worktree with `base`. */
  z.object({ kind: z.literal("worktree"), environmentId: z.string(), base: z.string() }),
  z.object({ kind: z.literal("commits"), files: z.array(fileChange), look: z.array(lookLine) }),
  /** Published, but its own part can't be told from the rest of the pull request. */
  z.object({ kind: z.literal("unsaved"), reason: z.string() }),
  z.object({ kind: z.literal("none") }),
]);
export type ChangesOfTicket = z.infer<typeof changesOfTicket>;
/** One group per ticket, in the order they were published. `ticket: null` holds what no ticket made. */
const changesOfSpec = z.object({ groups: z.array(z.object({ ticket: z.number().nullable(), repository: z.string(), files: z.array(fileChange), look: z.array(lookLine) })) });
export type ChangesOfSpec = z.infer<typeof changesOfSpec>;

/** `ticket`: null for a final reviewer. `review`: this thread's review is on the ticket's review page. */
const workerRow = z.object({ spec: z.number(), ticket: z.number().nullable(), line: z.string(), review: z.boolean() });
export type WorkerRow = z.infer<typeof workerRow>;

/** `refused`: the ticket stays where it is. `thread`: where the user answers what it waits for. `seen`: the `standing` that the reason is about. The other two are for the user to go on with. */
const moved = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("moved") }),
  z.object({ kind: z.literal("refused"), reason: z.string(), thread: z.string().nullable(), seen: z.string() }),
  z.object({ kind: z.literal("fewTokens") }),
  z.object({ kind: z.literal("requestChanges") }),
]);
export type Moved = z.infer<typeof moved>;

export const rpcContract = defineRpcContract({
  /** The gh accounts logged in on this Mac; the active one is what gh and git over HTTPS use. */
  backlog: {
    input: z.null(),
    output: z.array(storedSpec.extend({ /** The user approved this exact text. */ approved: z.boolean(), /** The text the user approved, once the spec says something else. */ oldText: approvedText.nullable(), manager: z.object({ paused: z.boolean(), halted: z.enum(["user", "blocked"]).nullable(), haltedAt: z.string().nullable(), limit: z.number(), message: z.string(), anyway: z.boolean(), remaining: z.number(), /** The tickets it has yet to start. */ queue: z.array(z.number()) }).nullable(), pulls: z.array(specPull),
      state: z.object({ state: z.enum(specStates), line: z.string(), at: z.string().optional() }),
      /** What the final review asked for was closed without a fix, so the user has to accept that. */
      reviewTurnedDown: z.boolean(),
      /** The PRs that ship the spec. `pulls` holds only the ones linked to it. */
      pullRequests: z.array(z.object({ url: z.string(), repository: z.string(), number: z.number(), state: z.enum(["open", "merged", "closed"]), mergedAt: z.string().nullable(),
        checks: z.enum(["passing", "failing", "pending", "unknown", "unreadable"]), failing: z.array(z.string()), total: z.number().nullable(), conflict: z.boolean().nullable(), fixTicket: z.number().nullable(), changesRequested: z.boolean(), /** Which comments came with requested changes, also from people who can't hold up the spec. Agents read this too, so what they say is not here. */ comments: z.array(z.string()) })),
      /** The PR a person has to do something about, while the spec needs them for that. */
      pullForUser: z.string().nullable(),
      /** The ticket that the spec's line names, while the spec needs the user for it. */
      ticketForUser: z.number().nullable(),
      /** `report`: the last one, while something it found is not solved. */
      finalReview: z.object({ passed: z.boolean(), startedAt: z.string().nullable(), report: z.string().nullable() }).nullable(),
      /** The tickets of a spec that is ready to merge whose evidence nobody has published. */
      unpublishedEvidence: z.array(z.number()),
      /** A check that would catch a kind of bug that reviews of this merged spec found more than once. Null once the user has answered. */
      suggestion: z.object({ times: z.number(), what: z.string() }).nullable(),
      tickets: z.array(storedTicket.extend({ approved: z.boolean(), running: z.boolean(), result: z.string().nullable(), repository: z.string().nullable(), unmerged: z.string().nullable(), /** What is left at the provider that has the least for it. Null while Ting does not know. */ tokens: tokens.nullable(), /** The same for each provider that would work on it. Empty until Ting has asked. */ tokensLeft: z.array(providerTokens), /** It waits in line, and too few tokens are left to start it. */ heldByTokens: z.boolean(),
        /** Who asked for changes in it after it was Done, until it passes again. */ sentBackBy: z.enum(["user", "github"]).nullable(),
        run: runRecordShape.pick({ phase: true, outcome: true }).extend({ rounds: z.number(), since: z.string().nullable(), /** The builder. */ thread: z.string().nullable(), bugs: z.number().nullable(), /** The builder's thread can take a new review. */ reviewable: z.boolean() }).nullable(),
        state: z.object({ column: z.enum(columns), line: z.string().nullable(), waitsFor: z.number().nullable(), mark: z.enum(marks).nullable(), since: z.string().optional() }) })) })),
    tags: () => ["backlog"],
  },
  manageSpec: { input: z.object({
    id: z.number().int().positive(), revision: z.number().int().positive(),
    /** `continue`: go on although few tokens are left. */ action: z.enum(["next", "start", "continue", "pause", "stop"]), limit: z.number().int().min(1).max(MAX_PARALLEL),
    tickets: z.array(z.object({ id: z.number().int().positive(), revision: z.number().int().positive() })),
  }), output: z.null() },
  /** Stop a spec's work for good, or until it is brought back. `dropSpec` is for markdown specs. */
  dropBacklogSpec: { input: z.object({ id: z.number().int().positive() }).strict(), output: z.null() },
  /** Go on with a spec that was dropped. */
  bringBack: { input: z.object({ id: z.number().int().positive() }).strict(), output: z.null() },
  /** Make the suggested check a ticket in a new spec. Returns that spec. */
  acceptSuggestion: { input: z.object({ id: z.number().int().positive() }).strict(), output: z.number() },
  declineSuggestion: { input: z.object({ id: z.number().int().positive() }).strict(), output: z.null() },
  linkSpecPr: { input: z.object({ id: z.number().int().positive(), revision: z.number().int().positive(),
    project: projectId, url: z.string().max(512) }).strict(), output: specPull },
  deleteBacklogItem: { input: deletion, output: z.null() },
  /** What a role without a choice of its own works with now, and the machine that builds the project's tickets. */
  modelSettings: {
    input: z.object({ project: projectId.nullable() }).strict(),
    output: z.object({ builder: modelChoice, reviewer: modelChoice, hostId: z.string().nullable(), /** The project's checkout, if bb has worked in it. */ environmentId: z.string().nullable(),
      providers: z.array(z.object({ id: z.string(), name: z.string(), needsFullAccess: z.boolean() })) }),
    tags: () => [modelSettingsTag],
  },
  /** What a spec's thread works with now. `choice` is null while bb does not know its model yet. */
  boss: {
    input: z.object({ thread: z.string().min(1).max(100) }).strict(),
    output: z.object({ providerId: z.string(), choice: modelChoice.nullable() }),
    tags: ({ thread }) => draftTag({ threadId: thread }),
  },
  saveSpec: { input: specInput, output: storedSpec },
  saveTicket: { input: sharedTicketInput, output: storedTicket },
  planSpec: { input: z.object({ id: z.number().int().positive(), project: projectId, skill: grillSkill.optional() }), output: z.string() },
  evidence: { input: ticketInput, output: evidenceView, tags: k => ["evidence:" + k.project, trackersTag, ...boardTag(k)] },
  captureEvidence: { input: ticketInput, output: z.null() },
  /** Publishing is not here, so no agent can ask for it: the user's click does it (`publish-evidence` in backlog-service.ts), or Ting itself where the user turned that on (`publishIfPrivate` in evidence.ts). */
  specEvidence: { input: z.object({ id: z.number().int().positive() }).strict(), output: specEvidence, tags: () => [evidenceTag, trackersTag, "backlog"] },
  syncTicket: { input: z.object({ id: z.number().int().positive() }), output: z.string() },
  runTicket: { input: z.object({ id: z.number().int().positive(), revision: z.number().int().positive() }), output: z.null() },
  /** The same, once the user has said yes to starting it with few tokens left. */
  runTicketAnyway: { input: z.object({ id: z.number().int().positive(), revision: z.number().int().positive() }), output: z.null() },
  reReview: { input: ticketInput, output: z.null() },
  /** Move a ticket to another column. `from`: where the user saw it. Whether that is allowed is decided here, for dragging and for buttons. */
  moveTicket: { input: z.object({ id: z.number().int().positive(), revision: z.number().int().positive(), from: z.enum(columns), to: z.enum(columns) }), output: moved },
  stopTicket: { input: z.object({ id: z.number().int().positive() }), output: z.null() },
  githubAccounts: {
    input: z.null(),
    output: z.array(ghAccount),
    tags: () => [ghAccountsTag],
  },
  /** Make a logged-in gh account the active one, for the whole Mac. */
  switchGithubAccount: {
    input: z.object({ login: github.githubUser }).strict(),
    output: z.null(),
  },
  projects: {
    input: z.null(),
    output: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        tracker: trackerConfig.nullable(),
        /** The repository where the user lets Ting publish evidence without asking. Set by `auto-publish-evidence` in backlog-service.ts. */
        autoPublishes: z.string().nullable(),
      }),
    ),
    tags: () => [trackersTag],
  },
  /** Only the setup form needs to inspect the checkout and active gh account. */
  suggestTracker: {
    input: z.object({ project: projectId }).strict(),
    output: z.object({
      repository: z.string(),
      githubUser: z.string(),
    }),
    tags: () => [ghAccountsTag],
  },
  skillCatalog: {
    input: z.object({ project: projectId }).strict(),
    output: z.object({ defaults: executionSchema, skills: z.array(z.object({
      name: z.string(), description: z.string().nullable(), providers: z.array(z.string()),
    })) }),
  },
  /** The skills workers can use in a project, and the ones it chose, with what each is used for. */
  skills: {
    input: z.object({ project: projectId }).strict(),
    output: z.object({ skills: z.array(skillRow), /** The skill that adds other skills is installed. */ canAdd: z.boolean() }),
    tags: () => [trackersTag],
  },
  chooseSkill: {
    input: z.object({ project: projectId, name: skillName, stage: z.enum(["implement", "review"]), on: z.boolean() }).strict(),
    output: z.null(),
  },
  /** What using this project's skills in all projects would change. */
  skillsForAll: {
    input: z.object({ project: projectId }).strict(),
    output: z.object({
      digest: z.string(),
      /** `own`: what the project chose itself. `leftOut`: what it cannot use. */
      projects: z.array(z.object({ id: z.string(), name: z.string(), own: z.array(z.string()), leftOut: z.array(z.string()) })),
      notSetUp: z.array(z.string()), unread: z.array(z.string()),
    }),
    tags: () => [trackersTag],
  },
  useSkillsInAll: { input: z.object({ project: projectId, digest: z.string() }).strict(), output: z.null() },
  setTracker: {
    input: z.object({ project: projectId, tracker: trackerConfig }).strict(),
    output: z.null(),
  },
  specs: {
    input: z.object({ project: projectId }).strict(),
    output: z.object({ kind: z.enum(["github", "local"]), source: z.string(), specs: z.array(specSummary) }),
    tags: boardTag,
  },
  /** Specs and tickets across the project by title or number, from the tracker itself. */
  search: {
    input: z.object({ project: projectId, query: z.string().trim().min(1).max(200) }).strict(),
    output: z.array(searchHit),
    tags: boardTag,
  },
  spec: {
    input: z.object({ project: projectId, spec: itemId }).strict(),
    output: specDetail,
    tags: boardTag,
  },
  ticket: {
    input: ticketInput,
    output: ticketDetail,
    tags: boardTag,
  },
  code: {
    input: ticketInput,
    output: ticketCode,
    tags: boardTag,
  },
  /** What one of Ting's own tickets changed. */
  ticketChanges: {
    input: z.object({ ticket: z.number().int().positive(), ignoreWhitespace: z.boolean() }).strict(),
    output: changesOfTicket,
    tags: () => ["backlog"],
  },
  /** What all tickets of a spec changed together. */
  specChanges: {
    input: z.object({ spec: z.number().int().positive(), ignoreWhitespace: z.boolean() }).strict(),
    output: changesOfSpec,
    tags: () => ["backlog"],
  },
  /**
   * Path → the blob the user marked Viewed. Its own query, so a mark doesn't re-read the diff.
   * Ting's own specs keep one list per spec, under ticket "code" and with paths like `T-4/src/a.ts`.
   */
  viewed: {
    input: ticketInput,
    output: z.record(z.string(), z.string()),
    tags: (input) => [viewedTag(input)],
  },
  /** Every run Ting has recorded for the project's tickets. */
  runs: {
    input: z.object({ project: projectId }).strict(),
    output: z.array(runView),
    tags: runsTag,
  },
  /** Ting's run slots, across every project: how many runs hold one now, of at most `max`. */
  slots: {
    input: z.null(),
    output: z.object({ used: z.number(), max: z.number() }),
    tags: () => [slotsTag],
  },
  /** One ticket's run, with what its implementer is doing now while it works. */
  run: {
    input: ticketInput,
    output: z.object({
      record: runView.nullable(),
      /** While the implementer works: the files it has touched so far. What it's doing is on `record.latest`. */
      live: z.object({ files: z.array(fileStat) }).nullable(),
      implementerReasoning: z.string(),
      reviewerReasoning: z.string(),
    }),
    tags: runsTag,
  },
  /** Queue ready tickets for Ting; it runs at most 3 at once. A markdown tracker needs its `code` repository. */
  implement: {
    input: z.object({ project: projectId, spec: itemId, tickets: z.array(itemId).min(1).max(50) }).strict(),
    output: z.object({ queued: z.number() }),
  },
  /** Run a failed ticket again with the human's notes; on GitHub, clears needs-human. */
  retry: {
    input: ticketInput.extend({ notes: z.string().max(4000) }).strict(),
    output: z.null(),
  },
  /** Mark a failed markdown ticket's run resolved, for work that landed some other way; the ticket then reads done. */
  markResolved: {
    input: ticketInput,
    output: z.null(),
  },
  /** Stop a ticket's run, or take it off the queue. */
  stopRun: {
    input: ticketInput,
    output: z.null(),
  },
  /** Mark files Viewed (or not) at the version the Code tab showed. */
  markViewed: {
    input: ticketInput.extend({
      files: z.array(z.object({ path: z.string().min(1).max(1100), blob: z.string().regex(/^[0-9a-f]{40}$/) })).min(1).max(300),
      viewed: z.boolean(),
    }),
    output: z.null(),
  },
  stopSpec: {
    input: z.object({ threadId: z.string().min(1).max(100) }).strict(),
    output: z.null(),
  },
  dropSpec: {
    input: z.object({ threadId: z.string().min(1).max(100) }).strict(),
    output: z.null(),
  },
  retryPlan: {
    input: z.object({ threadId: z.string().min(1).max(100) }).strict(),
    output: z.null(),
  },
  /** Start a Claude Code thread that grills a new idea; the thread header then walks it to a spec and tickets. */
  newIdea: {
    input: z.object({ project: projectId, idea: z.string().trim().min(1).max(4000), shared: z.boolean().optional(), stacked: z.boolean().optional(), skill: grillSkill }).strict(),
    output: z.object({ threadId: z.string() }),
  },
  /** The grilling behind a spec made from New idea: its thread's questions and answers; null for any other spec. */
  grillingLog: {
    input: z.object({ project: projectId, spec: itemId }).strict(),
    output: z.object({ threadId: z.string(), idea: z.string(), createdAt: z.string(), entries: z.array(grillingEntry) }).nullable(),
    tags: draftsTag,
  },
  /** Markdown planning uses the spec thread. GitHub issues use a new skill thread. */
  grillAgain: {
    input: z.object({ project: projectId, spec: itemId, skill: grillSkill.optional() }).strict(),
    output: z.object({ threadId: z.string() }),
  },
  grillTicket: {
    input: ticketInput.extend({ skill: grillSkill.optional() }),
    output: z.object({ threadId: z.string() }),
  },
  triageTicket: {
    input: ticketInput,
    output: z.object({ threadId: z.string() }),
  },
  splitTicket: {
    input: ticketInput,
    output: z.object({ threadId: z.string() }),
  },
  /** What the row at the top of a thread shows: the idea it is grilling, the spec it plans or what it built or reviewed. Null for any other thread. */
  draft: {
    input: z.object({ threadId: z.string().min(1).max(100) }).strict(),
    output: z.union([draft, z.object({ shared: linkedPlanShape.extend({ idle: z.boolean() }) }), z.object({ worker: workerRow })]).nullable(),
    // Most threads have nothing to do with Ting, and they must not ask again each time a ticket changes.
    tags: (input, row) => [...draftTag(input), ...(row && ("shared" in row || "worker" in row) ? ["backlog"] : [])],
  },
  /** Managed markdown specs and unfinished GitHub ideas, newest first. */
  drafts: {
    input: z.object({ project: projectId }).strict(),
    output: z.array(draft),
    tags: draftsTag,
  },
  /** Send the draft's next step (/to-spec, then /to-tickets) to its thread. */
  planStep: {
    input: z.object({ threadId: z.string().min(1).max(100), id: z.number().int().positive(),
      revision: z.number().int().positive(), step: z.enum(["to-spec", "to-tickets"]) }).strict(),
    output: z.null(),
  },
  advanceDraft: {
    input: z.object({ threadId: z.string().min(1).max(100) }).strict(),
    output: z.null(),
  },
});
