import { createBacklog, migrations } from "../backlog.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { invokeSkill } from "../execution-skills.ts";
import { backlogService, reportStatus } from "../backlog-service.ts";
import { implementerPrompt, reviewerPrompt, fixPrompt, reconcilePrompt, commitNudgePrompt } from "../prompts.ts";

type Approved = Awaited<ReturnType<Parameters<typeof backlogService>[1]["specialists"]>>;

function fixture(approved: Approved = { mode: "suggest", skills: [] }) {
  const db = new DatabaseSync(":memory:");
  const sent: string[] = [];
  const pushes: { title: string; body: string; threadId: string }[] = [];
  let status = "idle";
  const bb = {
    storage: { database: () => db, migrate: (_: unknown, sql: string[]) => sql.forEach(s => db.exec(s)) },
    rpc: { experimental_invalidate() {} }, http: { route() {} },
    log: { warn() {} },
    sdk: {
      plugins: { callRpc: async (o: { input: typeof pushes[number] }) => { pushes.push(o.input); return { ok: true, channels: ["mobile"] }; } },
      projects: { get: async () => ({ sources: [{ isDefault: true, hostId: "host" }] }) },
      threads: {
        spawn: async () => ({ id: "thr_a" }),
        get: async () => ({ status, providerId: "claude-code" }),
        send: async (o: {threadId: string; input: {text: string}[]}) => {
          assert.equal(o.threadId, "thr_a");
          sent.push(o.input[0].text);
        },
      },
    },
  };
  const unexpected = async (): Promise<never> => { throw new Error("Planning must not touch workers or code trackers"); };
  const shared = backlogService(bb as unknown as BbPluginApi, {
    specialists: async () => approved, planningCommands: async () => [], workerSkills: async () => ({ skill: "implement", specialists: [], interfaceSkill: "better-interface" }), modelSettings: async () => ({ builder: { providerId: "claude-code", model: "model", reasoningLevel: "medium" }, reviewer: { providerId: "claude-code", model: "model", reasoningLevel: "high" } }), evidence: { unpublished: unexpected, inspect: unexpected, publish: unexpected, setAutoPublish: unexpected }, fetchBase: async () => "", finalReviewer: { fetch: async () => { throw Error("unused"); }, untouched: async () => true },
    logs: { claude: "/nowhere", codex: "/nowhere" }, tokens: { known: () => [], read: async () => [] }, capacity: () => true, stopManaged: unexpected, isBusy: () => false, inLine: () => false, async startWaiting() {}, requireTracker: unexpected, readRecord: async () => null, enqueue: unexpected, stopJob: unexpected,
  });
  return { ...shared, sent, pushes, busy: () => { status = "active"; } };
}

test("shared planning buttons invoke one skill in the linked idle thread and respect current SQLite state", async () => {
  const { handlers, linkedPlan, sent, busy, newIdea, commands } = fixture();
  const { threadId } = await newIdea("proj_a", "Work on this long idea", "grill-with-docs");
  const [spec] = await handlers.backlog();
  const ctx = { threadId, projectId: "proj_a" };
  const args = { positionals: {}, passthrough: [], help: "" };
  assert.equal(linkedPlan(threadId)?.next, "to-spec");
  const input = { id: spec.id, revision: spec.revision, threadId, step: "to-spec" as const };
  assert.equal(linkedPlan("thr_other"), null);
  await assert.rejects(handlers.planStep({ ...input, threadId: "thr_other" }), /changed/);
  await assert.rejects(handlers.planStep({ ...input, step: "to-tickets" }), /changed/);
  const first = handlers.planStep(input);
  await assert.rejects(handlers.planStep(input), /Already sending/);
  await first;
  assert.match(sent[0], /^\/mattpocock-skills:to-spec .*S-1.*save-plan --revision .*--title/);
  const edited = await handlers.saveSpec({ ...spec, title: "Human edit" });
  assert.equal(linkedPlan(threadId)?.next, "to-spec");
  const publish = (revision: number) => commands["save-plan"].run({ ...args, options: { revision, title: "Work", body: "Approved" } }, ctx);
  await assert.rejects(async () => publish(spec.revision), /Spec changed/);
  assert.equal((await handlers.backlog())[0].title, "Human edit");
  await publish(edited.revision);
  await commands["save-plan"].run({ ...args, options: { revision: edited.revision + 1, body: "Revised" } }, ctx);
  const [saved] = await handlers.backlog();
  assert.equal(saved.title, "Work");
  assert.equal(saved.body, "Revised");
  assert.equal(linkedPlan(threadId)?.next, "to-tickets");
  await assert.rejects(handlers.planStep({ ...input, revision: saved.revision }), /changed/);
  await assert.rejects(handlers.planStep(input), /changed/);
  const next = { ...input, revision: saved.revision, step: "to-tickets" as const };
  await handlers.planStep(next);
  assert.match(sent[1], /^\/mattpocock-skills:to-tickets .*S-1.*approval.*add-ticket/);
  await commands["add-ticket"].run({ ...args, options: { title: "One", body: "" } }, ctx);
  const [ticket] = (await handlers.backlog())[0].tickets;
  assert.equal(ticket.project, "proj_a");
  assert.equal(ticket.status, "todo");
  assert.equal(linkedPlan(threadId)?.next, null);
  await assert.rejects(handlers.planStep(next), /changed/);
  assert.equal(linkedPlan(threadId)?.total, 1);
  const moved = await handlers.saveTicket({ ...ticket, project: "proj_b", status: "done" });
  assert.equal(moved.project, "proj_b");
  assert.equal(linkedPlan(threadId)?.completed, 1);
  busy();
  await assert.rejects(handlers.planStep(next), /Wait/);
  assert.equal(sent.length, 2);
});

test("implementation and fixes invoke tdd and leave review to Matt's dedicated reviewer", () => {
  const ticket = { kind: "ting" as const, spec: "S-7", ticket: "T-9", title: "Export", text: "Ticket text", specText: "Parent scope" };
  const impl = implementerPrompt(ticket);
  assert.match(impl, /^\/mattpocock-skills:tdd <ting>/);
  assert.match(impl, /Parent scope/);
  assert.doesNotMatch(impl, /:implement|:code-review/);
  assert.match(fixPrompt("missing check"), /^\/mattpocock-skills:tdd <ting>/);
  // Nobody answers during a run, and tdd asks where to test.
  for (const prompt of [impl, fixPrompt("missing check")]) assert.match(prompt, /agree with the user where to test, do not ask/);
  const review = reviewerPrompt(ticket, "branch", "abc123", 1, 2);
  assert.doesNotMatch(impl + review, /coding-standards/);
  assert.match(implementerPrompt(ticket, undefined, undefined, undefined, undefined, "coding-standards"), /Load the `coding-standards` skill/);
  assert.match(reviewerPrompt(ticket, "branch", "abc123", 1, 2, undefined, undefined, { standardsSkill: "coding-standards" }), /Standards reviewer to load the `coding-standards` skill/);
  assert.match(review, /^\/mattpocock-skills:code-review <ting>.*abc123/s);
  assert.match(review, /Ticket text/);
  assert.match(review, /VERDICT: PASS\nVERDICT: FAIL\nVERDICT: FAIL EARLY\nVERDICT: DECIDE\nVERDICT: INTERRUPTED\s*<\/ting>/);
});

test("all worker prompts avoid sourcing temporary test setup and repeated approval requests", () => {
  const ticket = { kind: "ting" as const, spec: "S-7", ticket: "T-9", title: "Export", text: "Test", specText: "Scope" };
  for (const prompt of [implementerPrompt(ticket), reviewerPrompt(ticket, "branch", "abc123", 1, 2),
    fixPrompt("missing check"), reconcilePrompt("a".repeat(40)), commitNudgePrompt()]) {
    assert.match(prompt, /Never run generated shell scripts/);
    assert.match(prompt, /rg -n/);
    assert.match(prompt, /Run checks directly/);
    assert.match(prompt, /Never source temporary shell scripts/);
    assert.match(prompt, /non-secret local test settings only/);
    assert.match(prompt, /do not repeat the blocked command or bypass Safety Net/);
  }
});

test("authored specs proceed to tickets and keep their planning project", async () => {
  const { commands, handlers, linkedPlan } = fixture();
  const spec = await handlers.saveSpec({ title: "Manual", body: "Approved" });
  const threadId = await handlers.planSpec({ id: spec.id, project: "proj_a" });
  assert.equal(linkedPlan(threadId)?.next, "to-tickets");
  assert.equal((await handlers.backlog())[0].planningProject, "proj_a");
  const args = { positionals: {}, passthrough: [], help: "", options: { title: "CLI", body: "Scope" } };
  const ctx = { threadId: "thr_b", projectId: "proj_b" };
  await commands["create-plan"].run(args, ctx);
  assert.equal(linkedPlan(ctx.threadId)?.next, "to-tickets");
  await commands["add-ticket"].run(args, ctx);
  assert.equal((await handlers.backlog())[0].tickets[0].project, "proj_b");
});

test("migration distinguishes legacy ideas from saved specs without changing their text", () => {
  const db = new DatabaseSync(":memory:");
  for (const sql of migrations.slice(0, 4)) db.exec(sql);
  db.exec("INSERT INTO specs(title,body,thread,revision) VALUES ('Idea','Idea text','a',1),('Done','Done text','b',2)");
  for (const sql of migrations.slice(4)) db.exec(sql);
  const store = createBacklog(db);
  assert.equal(store.linkedPlan("a")?.next, "to-spec");
  assert.equal(store.linkedPlan("b")?.next, "to-tickets");
  assert.equal(store.forThread("a").body, "Idea text");
});

test("the skill chooses readiness, a project override only affects future tickets, and nothing auto-starts", async () => {
  const { commands, handlers, sent } = fixture();
  const ctx = { threadId: "thr_a", projectId: "proj_a" };
  const args = { positionals: {}, passthrough: [], help: "", options: { title: "Work", body: "Scope" } };
  await commands["create-plan"].run(args, ctx);
  const add = (status: "ready" | "todo", after?: number) =>
    commands["add-ticket"].run({ ...args, options: { ...args.options, status, after } }, ctx);
  await add("ready");
  const [plan] = await handlers.backlog();
  await handlers.saveSpec({ ...plan, planningProject: "proj_b" });
  await add("todo");
  await add("ready", 1);
  const [updated] = await handlers.backlog();
  assert.deepEqual(updated.tickets.map(t => [t.project, t.status, t.after]), [
    ["proj_a", "ready", null], ["proj_b", "todo", null], ["proj_b", "ready", 1],
  ]);
  await assert.rejects(handlers.runTicket({ id: 3, revision: 1 }), /S-1 is not approved/);
  assert.deepEqual(sent, []);
});

test("any thread can suggest a To do ticket, but not on a spec that is still being planned", async () => {
  const { commands, handlers, linkedPlan, sent } = fixture();
  const args = { positionals: {}, passthrough: [], help: "" };
  const owner = { threadId: "thr_a", projectId: "proj_a" };
  const other = { threadId: "thr_b", projectId: "proj_b" };
  await commands["create-plan"].run({ ...args, options: { title: "Plan", body: "Scope" } }, owner);
  const suggest = async (spec: number) =>
    commands["suggest-ticket"].run({ ...args, options: { spec, title: "Found bug", body: "Details" } }, other);
  await assert.rejects(suggest(1), /still being planned/);
  assert.equal(linkedPlan("thr_a")?.next, "to-tickets");
  await commands["add-ticket"].run({ ...args, options: { title: "First", body: "", status: "ready" } }, owner);
  assert.match(JSON.stringify(await suggest(1)), /S-1\/T-2 as To do/);
  const [plan] = await handlers.backlog();
  assert.deepEqual(plan.tickets.map(t => [t.title, t.project, t.status]), [
    ["First", "proj_a", "ready"], ["Found bug", "proj_a", "todo"],
  ]);
  await assert.rejects(suggest(99));
  assert.equal(linkedPlan("thr_b"), null);
  assert.deepEqual(sent, []);
});

test("linked triage respects ticket ownership, revision, project choices and completed work", async () => {
  const { commands, handlers } = fixture();
  const ctx = { threadId: "thr_a", projectId: "proj_a" };
  const args = { positionals: {}, passthrough: [], help: "" };
  await commands["create-plan"].run({ ...args, options: { title: "Work", body: "Scope" } }, ctx);
  const fields = { title: "Old", body: "", status: "todo" as const, project: null };
  const old = await handlers.saveTicket({ ...fields, spec: 1 });
  const triage = async (ticket: number, revision: number, assign = true) => commands["triage-ticket"].run({
    ...args, options: { ticket, revision, status: "ready", "assign-default": assign },
  }, ctx);
  await assert.rejects(triage(old.id, 1, false), /Assign/);
  await triage(old.id, 1);
  await assert.rejects(triage(old.id, 1), /Ticket changed/);
  const [ticket] = (await handlers.backlog())[0].tickets;
  assert.equal(ticket.project, "proj_a");
  assert.equal(ticket.status, "ready");
  const changed = await handlers.saveTicket({ ...ticket, project: "proj_b" });
  await triage(changed.id, changed.revision);
  const [kept] = (await handlers.backlog())[0].tickets;
  assert.equal(kept.project, "proj_b");
  const done = await handlers.saveTicket({ ...kept, status: "done" });
  await assert.rejects(triage(done.id, done.revision), /this spec/);
  const other = await handlers.saveSpec({ title: "Other", body: "" });
  const foreign = await handlers.saveTicket({ ...fields, spec: other.id });
  await assert.rejects(triage(foreign.id, 1), /this spec/);
});

test("deleting a shared spec clears its linked header without calls to GitHub or workers", async () => {
  const { handlers, newIdea, linkedPlan, sent } = fixture();
  const { threadId } = await newIdea("proj_a", "Example", "grill-me");
  const [spec] = await handlers.backlog();
  const ticket = await handlers.saveTicket({ spec: spec.id, title: "Task", status: "todo", project: null, body: "" });
  await handlers.deleteBacklogItem({ kind: "ticket", ...ticket });
  assert.equal(linkedPlan(threadId)?.total, 0);
  await handlers.deleteBacklogItem({ kind: "spec", ...spec });
  assert.equal(linkedPlan(threadId), null);
  assert.deepEqual(sent, []);
  assert.deepEqual(await handlers.backlog(), []);
});

test("New idea remembers stacked PRs for this plan only", async () => {
  const { handlers, newIdea } = fixture();
  await newIdea("proj_a", "Export", "grill-with-docs", true);
  assert.equal((await handlers.backlog())[0].strategy, "stacked");
  assert.equal((await handlers.saveSpec({ title: "Other", body: "" })).strategy, "single");
});

test("spec reports show queue and worker outcomes over stale ready status", () => {
  const t = { id: 1, spec: 1, revision: 1, title: "Test", body: "", status: "ready" as const, after: null, project: "proj_a", specialists: [], effort: null, pr: null };
  assert.equal(reportStatus(t, true, { phase: "queued", outcome: null }), "Queued");
  assert.equal(reportStatus(t, true, { phase: "reviewing", outcome: null }), "Running");
  assert.equal(reportStatus(t, false, { phase: "done", outcome: { kind: "changes", updated: false } }), "Changes requested");
  assert.equal(reportStatus(t, false, { phase: "done", outcome: { kind: "changes", updated: false, reason: "Too big." } }), "Changes requested. Too big.");
  assert.equal(reportStatus(t, false, { phase: "done", outcome: { kind: "fail", reason: "failure" } }), "Failed");
  assert.equal(reportStatus(t, false, { phase: "done", outcome: { kind: "stopped" } }), "Stopped");
});

test("the wrapper accepts only a skill name, keeps Ting instructions separate and preserves context", () => {
  assert.match(invokeSkill("/team:build", "Workflow", "Ticket"), /^\/team:build <ting>\n[^\n]+\n\nWorkflow\n<\/ting>\n\nTicket$/);
  for (const invalid of ["", "/a b", "a\n/b", "one;two", "<ting>", "//bad"]) assert.throws(() => invokeSkill(invalid, "rules"));
});

const approved = (mode: "manual" | "suggest" | "automatic") => ({ mode, skills: [
  { name: "polish", stage: "implement" as const, description: "Motion and states" },
  { name: "audit", stage: "review" as const, description: "Accessibility" },
] });

test("planning threads see approved specialists and can only assign those", async () => {
  const { commands, handlers } = fixture(approved("suggest"));
  const ctx = { threadId: "thr_a", projectId: "proj_a" };
  const args = { positionals: {}, passthrough: [], help: "" };
  await commands["create-plan"].run({ ...args, options: { title: "Work", body: "Scope" } }, ctx);
  const add = async (specialists?: string) => commands["add-ticket"].run({ ...args,
    options: { title: "Form", body: "", status: "ready", specialists } }, ctx);
  await add();
  await add("polish, audit");
  await assert.rejects(add("unknown"), /not an approved specialist/);
  await assert.rejects(add("polish,polish"), /once/);
  const tickets = async () => (await handlers.backlog())[0].tickets;
  assert.deepEqual((await tickets()).map(t => t.specialists), [[], ["polish", "audit"]]);
  const triage = async (revision: number, specialists?: string) => commands["triage-ticket"].run({ ...args,
    options: { ticket: 2, revision, status: "ready", specialists } }, ctx);
  await triage(1);
  assert.deepEqual((await tickets())[1].specialists, ["polish", "audit"]);
  await triage(2, "none");
  assert.deepEqual((await tickets())[1].specialists, []);
  const shown = JSON.parse(String((await commands["show-plan"].run({ ...args, options: {} }, ctx)).stdout));
  assert.deepEqual(shown.specialists.proj_a.approved, approved("suggest").skills);
  assert.match(shown.specialists.proj_a.guidance, /user approved/);
  const [spec] = await handlers.backlog();
  await handlers.saveTicket({ spec: spec.id, title: "API", body: "", project: "proj_api", status: "todo", after: null });
  const both = JSON.parse(String((await commands["show-plan"].run({ ...args, options: {} }, ctx)).stdout));
  assert.deepEqual(Object.keys(both.specialists), ["proj_a", "proj_api"]);
});

test("planning threads see the effort setting and can give a ticket its own, also where specialists are assigned by hand", async () => {
  const { commands, handlers } = fixture(approved("manual"));
  const ctx = { threadId: "thr_a", projectId: "proj_a" };
  const args = { positionals: {}, passthrough: [], help: "" };
  await commands["create-plan"].run({ ...args, options: { title: "Work", body: "Scope" } }, ctx);
  const add = async (effort?: string) => commands["add-ticket"].run({ ...args, options: { title: "Form", body: "", status: "ready", effort } }, ctx);
  await add();
  await add("max");
  await assert.rejects(add("huge"), /^Error: Unknown effort\. Choose low, medium, high, xhigh or max\.$/);
  const show = async () => JSON.parse(String((await commands["show-plan"].run({ ...args, options: {} }, ctx)).stdout));
  const shown = await show();
  assert.deepEqual(shown.tickets.map((t: { effort: string | null }) => t.effort), [null, "max"]);
  assert.equal(shown.effort.setting, "medium");
  assert.deepEqual(shown.effort.allowed, ["low", "medium", "high", "xhigh", "max"]);

  const triage = async (revision: number, effort?: string) => commands["triage-ticket"].run({ ...args,
    options: { ticket: 2, revision, status: "ready", effort } }, ctx);
  const saved = async () => (await handlers.backlog())[0].tickets[1].effort;
  await triage(1);
  assert.equal(await saved(), "max");
  await assert.rejects(triage(2, "huge"), /low, medium, high, xhigh or max/);
  await triage(2, "low");
  assert.equal(await saved(), "low");
  await triage(3, "none");
  assert.equal(await saved(), null);
});

test("manual projects keep agents from assigning specialists", async () => {
  const { commands } = fixture(approved("manual"));
  const ctx = { threadId: "thr_a", projectId: "proj_a" };
  const args = { positionals: {}, passthrough: [], help: "" };
  await commands["create-plan"].run({ ...args, options: { title: "Work", body: "Scope" } }, ctx);
  await assert.rejects(async () => commands["add-ticket"].run({ ...args,
    options: { title: "Form", body: "", specialists: "polish" } }, ctx), /by hand/);
});

test("a ticket can name the interface check in a project without approved specialists, and planners are told when", async () => {
  const check = "interfaces:better-interface";
  const ctx = { threadId: "thr_a", projectId: "proj_a" };
  const args = { positionals: {}, passthrough: [], help: "" };
  const plan = async (project?: Approved) => {
    const { commands, handlers } = fixture(project);
    await commands["create-plan"].run({ ...args, options: { title: "Work", body: "Scope" } }, ctx);
    const shown = JSON.parse(String((await commands["show-plan"].run({ ...args, options: {} }, ctx)).stdout));
    const add = async () => {
      await commands["add-ticket"].run({ ...args, options: { title: "Form", body: "", specialists: check } }, ctx);
      return (await handlers.backlog())[0].tickets[0].specialists;
    };
    return { add, guidance: shown.specialists?.proj_a.guidance as string | undefined };
  };

  for (const project of [undefined, approved("suggest"), approved("automatic")]) {
    const { add, guidance } = await plan(project);
    assert.ok(guidance?.includes(check));
    assert.deepEqual(await add(), [check]);
  }
  const off = await plan({ mode: "suggest", skills: [], interfaceCheck: "off" });
  assert.equal(off.guidance, undefined);
  assert.deepEqual(await off.add(), [check]); // the run skips it

  const manual = await plan({ mode: "manual", skills: [] });
  assert.match(manual.guidance ?? "", /Do not choose any/);
  await assert.rejects(manual.add(), /by hand/);
});
