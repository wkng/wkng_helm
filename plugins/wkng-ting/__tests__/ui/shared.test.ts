import { SPEC_PR_OPEN } from "../../backlog.ts";
import { statusText } from "../../ui/status.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { specDetail, ticketDetail, isDone } from "../../board.ts";
import { homeProject, projectPlans, searchBacklog, searchPlans, sharedPath, specView, summary, ticketView, type Plan } from "../../ui/shared.ts";

const projects = [{ id: "proj_a", name: "One" }, { id: "proj_b", name: "Two" }];
const first = { id: 8, revision: 1, title: "Build API", body: "", status: "ready" as const, after: null,
  project: "proj_a", spec: 7, specialists: [], effort: null, pr: null, repository: null, unmerged: null, tokens: null, running: false, approved: true, result: null, run: null };
const second = { ...first, id: 9, title: "Ship UI", project: "proj_b", after: 8 };
const plan: Plan = { strategy: "single", docsCommit: null, docsPr: null, boss: null, builder: null, reviewer: null, id: 7, branch: "test", title: "Release", body: "", thread: null, planningProject: null, revision: 1, tickets: [first, second], state: { state: "Ready to run", line: "" }, pullRequests: [] };
const merged = { state: "Merged" as const, line: "Merged" };

test("original spec and ticket views preserve cross-project links and readiness", () => {
  const view = specDetail.parse(specView(plan, projects));
  assert.deepEqual(view.tickets.map(t => t.status), ["ready", "waiting"]);
  assert.equal(summary(plan, projects).ready, 1);
  assert.equal(ticketDetail.parse(ticketView(plan, second, projects)).blockedBy[0].id, "T-8");
  assert.equal(ticketView(plan, first, projects).blocking[0].id, "T-9");
  const done = { ...first, status: "done" as const };
  assert.equal(summary({ ...plan, tickets: [done, second] }, projects).ready, 1);
  assert.ok(isDone(summary({ ...plan, tickets: [done], state: merged }, projects)));
  assert.ok(!isDone(summary({ ...plan, tickets: [done] }, projects)), "a spec with an open pull request stays among the active ones");
  assert.ok(!isDone(summary({ ...plan, tickets: [] }, projects)));
  assert.ok(isDone(summary({ ...plan, state: { state: "Dropped", line: "Dropped" } }, projects)), "a dropped spec leaves the active ones");
});

test("shared search opens tickets in the current board even for a different target", () => {
  for (const q of ["T-9", "ship ui", "9"]) {
    const [hit] = searchPlans([plan], q);
    assert.equal(sharedPath("proj_a", hit.spec?.id, hit.id), "proj_a/~backlog/7/T-9");
  }
  assert.equal(searchPlans([plan], "S-7")[0].kind, "spec");
  assert.deepEqual(searchPlans([plan], "s-7/T-9").map(hit => hit.id), ["T-9"]);
  assert.deepEqual(searchPlans([plan], "S-8/T-9"), []);
});

test("unassigned and missing targets cannot launch, runs and PRs use the original groups", () => {
  assert.equal(ticketView(plan, first, []).status, "todo");
  assert.equal(ticketView(plan, { ...first, project: null }, projects).status, "todo");
  assert.equal(ticketView(plan, { ...first, running: true }, projects).status, "running");
  assert.equal(ticketView(plan, { ...first, result: "check failed" }, projects).status, "failed");
  const t = ticketView(plan, { ...first, status: "review", pr: "https://github.com/a/b/pull/42" }, projects);
  assert.equal(t.pr?.number, 42);
  assert.equal(t.status, "review");
});

test("switching projects scopes shared lists and search while preserving cross-project tickets", () => {
  const local = { ...plan, planningProject: "proj_a", tickets: [first] };
  const draft = { ...plan, id: 8, planningProject: "proj_b", tickets: [] };
  const cross = { ...plan, id: 9, planningProject: "proj_a", tickets: [second] };
  const plans = [local, draft, cross];
  for (const project of ["proj_a", "proj_b", "proj_a"]) {
    const visible = projectPlans(plans, project, false);
    assert.deepEqual(visible.map(p => p.id), project === "proj_a" ? [7, 9] : [8, 9]);
    assert.equal(searchPlans(visible, "T-8").length, project === "proj_a" ? 1 : 0);
    assert.deepEqual(projectPlans(plans, project, true), plans);
  }
});

test("an open ticket PR holds the next stacked ticket, but the spec PR itself does not", () => {
  const reviewed = { ...first, status: "review" as const, pr: "https://github.com/o/r/pull/1" };
  const local = { ...second, project: first.project };
  const view = { ...plan, tickets: [reviewed, local] };
  assert.equal(specView(view, projects).tickets[1].status, "waiting");
  assert.equal(specView({ ...view, strategy: "stacked" }, projects).tickets[1].status, "waiting");
  const independent = { ...local, after: null };
  assert.deepEqual(specView({ ...view, strategy: "stacked", tickets: [reviewed, independent] }, projects).tickets[1].waitsOn, ["T-" + reviewed.id]);
  const specPr = { ...reviewed, status: "done" as const, syncNote: SPEC_PR_OPEN };
  assert.equal(specView({ ...view, strategy: "stacked", tickets: [specPr, local] }, projects).tickets[1].status, "ready");
  assert.equal(specView({ ...view, strategy: "stacked", tickets: [reviewed, second] }, projects).tickets[1].status, "waiting");
});

test("parallel spec rows show publication phases without unlocking dependent work", () => {
  for (const [result, label] of [["publishing-wait", "waiting to publish"], ["reconciling", "reconciling"], ["pushing", "publishing"]]) {
    const tickets = [{ ...first, running: true, result }, second, { ...first, id: 10 }];
    const view = specDetail.parse(specView({ ...plan, tickets }, projects));
    assert.deepEqual(view.tickets.map(statusText), [label, "waits on T-8", "ready"]);
  }
});

test("review findings count as needing attention without a failure or another implementation", () => {
  const tickets = [{ ...first, result: "Changes requested" }];
  const spec = { ...plan, tickets };
  const counts = summary(spec, projects);
  assert.deepEqual([counts.needsYou, counts.failed, counts.ready], [1, 0, 0]);
  assert.equal(statusText(specView(spec, projects).tickets[0]), "Changes requested");
});

test("a spec that waits for a merge needs you although no ticket does", () => {
  const spec = { ...plan, state: { state: "Needs you" as const, line: "Merge PR #1 to continue" } };
  assert.equal(summary(spec, projects).needsYou, 1);
});

test("synced status replaces previous findings without prematurely releasing the next ticket", () => {
  const t = { ...first, status: "review" as const, syncNote: "In review", pr: "https://github.com/o/r/pull/104" };
  const view = specView({ ...plan, strategy: "stacked", tickets: [t, { ...second, project: t.project }] }, projects);
  assert.deepEqual(view.tickets.map(statusText), ["In review", "waits on T-8"]);
  assert.equal(statusText(specView({ ...plan, tickets: [{ ...first, result: "Awaiting re-review" }] }, projects).tickets[0]), "Awaiting re-review");
});

test("a Done ticket names the PR that has to merge, and still releases the next ticket", () => {
  const t = { ...first, status: "done" as const, syncNote: "Approved", syncedHead: "a".repeat(40), pr: "https://github.com/o/r/pull/53" };
  const view = specView({ ...plan, tickets: [t, { ...second, project: t.project }] }, projects);
  assert.deepEqual(view.tickets.map(statusText), ["Approved · waiting for PR #53 to merge", "ready"]);
  assert.equal(statusText(specView({ ...plan, tickets: [{ ...t, syncNote: null }] }, projects).tickets[0]), "Approved · waiting for PR #53 to merge");
  const elsewhere = { ...plan, tickets: [{ ...t, unmerged: t.pr }, second] };
  assert.deepEqual(specView(elsewhere, projects).tickets.map(statusText), ["Approved · waiting for PR #53 to merge", "waits on T-8"]);
  assert.equal(ticketView(elsewhere, second, projects).blockedBy[0].state, "open");
});

const shipped = { ...first, id: 31, title: "Archive finished specs", project: "proj_a", body: "Keep the threads", status: "done" as const,
  pr: "https://github.com/o/r/pull/55", syncNote: "Merged" };
const backlog: Plan[] = [
  { ...plan, id: 12, title: "Thread badges", tickets: [shipped], state: { state: "Merged", line: "Merged", at: "2026-12-12T09:00:00Z" },
    pullRequests: [{ url: "https://github.com/O/r/pull/55", mergedAt: "2026-12-11T09:00:00Z" }] },
  { ...plan, id: 13, title: "Calendar sync", body: "Copies threads to a calendar", tickets: [{ ...first, id: 131, title: "Read 31 days" }], state: { state: "Dropped", line: "Dropped" } },
  { ...plan, id: 31, title: "Nightly run", tickets: [] },
];
const found = (query: string) => {
  const { specs, tickets } = searchBacklog(backlog, query);
  return { specs: specs.map(s => s.id), tickets: tickets.map(t => t.ticket.id) };
};

test("search finds a merged ticket by its number, and says when it was merged", () => {
  for (const q of ["T-31", "t-31", " T-31 "]) {
    const { specs, tickets } = searchBacklog(backlog, q);
    assert.deepEqual(specs, []);
    assert.deepEqual(tickets.map(t => [t.plan.id, t.ticket.id, t.merged]), [[12, 31, { at: "2026-12-11T09:00:00Z" }]]);
  }
  assert.deepEqual(found(" s-12/T-31 "), { specs: [], tickets: [31] });
  assert.deepEqual(found("S-13/T-31"), { specs: [], tickets: [] }, "the ticket is in another spec");
  for (const q of ["31", "#31"]) assert.deepEqual(found(q), { specs: [31], tickets: q === "31" ? [31, 131] : [31] }, "the exact number comes first");
  assert.equal(searchBacklog(backlog, "read").tickets[0]!.merged, null);
  const unknown = [{ ...backlog[0]!, pullRequests: [], state: merged }];
  assert.deepEqual(searchBacklog(unknown, "T-31").tickets[0]!.merged, { at: undefined }, "merged, on a day Ting does not know");
});

test("search finds specs and tickets by name or text, also merged and dropped ones, with names first", () => {
  assert.deepEqual(found("S-13"), { specs: [13], tickets: [] });
  assert.deepEqual(found("finished ARCHIVE"), { specs: [], tickets: [31] });
  assert.deepEqual(found("thread"), { specs: [12, 13], tickets: [31] });
  assert.deepEqual(found("calendar"), { specs: [13], tickets: [] });
  assert.deepEqual(found("  "), { specs: [], tickets: [] });
});

test("a spec opens in its own project, or in one that still exists", () => {
  assert.equal(homeProject({ ...plan, planningProject: "proj_b" }, projects), "proj_b");
  assert.equal(homeProject(plan, projects), "proj_a");
  assert.equal(homeProject({ ...plan, planningProject: "proj_gone", tickets: [second] }, projects), "proj_b");
  assert.equal(homeProject({ ...plan, tickets: [] }, projects), null);
});
