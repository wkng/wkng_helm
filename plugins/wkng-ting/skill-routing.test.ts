import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { backlogService } from "./backlog-service.ts";
import { implementerPrompt, reviewerPrompt, fixPrompt } from "./prompts.ts";

function fixture() {
  const db = new DatabaseSync(":memory:");
  const sent: string[] = [];
  let status = "idle";
  const bb = {
    storage: { database: () => db, migrate: (_: unknown, sql: string[]) => sql.forEach(s => db.exec(s)) },
    rpc: { experimental_invalidate() {} },
    sdk: {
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
    isBusy: () => false, requireTracker: unexpected, readRecord: unexpected, enqueue: unexpected, stopJob: unexpected,
  });
  return { ...shared, sent, busy: () => { status = "active"; } };
}

test("shared planning buttons invoke one skill in the linked idle thread and respect current SQLite state", async () => {
  const { handlers, linkedPlan, sent, busy } = fixture();
  const spec = await handlers.saveSpec({ title: "Work", body: "Scope" });
  const threadId = await handlers.planSpec({ id: spec.id, project: "proj_a" });
  const input = { id: spec.id, revision: spec.revision, threadId, step: "to-spec" as const };
  assert.equal(linkedPlan("thr_other"), null);
  await assert.rejects(handlers.planStep({ ...input, threadId: "thr_other" }), /changed/);
  const first = handlers.planStep(input);
  await assert.rejects(handlers.planStep(input), /Already sending/);
  await first;
  assert.match(sent[0], /^\/mattpocock-skills:to-spec .*S-1.*save-plan/);
  const saved = await handlers.saveSpec({ ...spec, body: "Approved" });
  await assert.rejects(handlers.planStep(input), /changed/);
  const next = { ...input, revision: saved.revision, step: "to-tickets" as const };
  await handlers.planStep(next);
  assert.match(sent[1], /^\/mattpocock-skills:to-tickets .*S-1.*approval.*add-ticket/);
  const ticket = await handlers.saveTicket({ spec: spec.id, project: null, status: "todo", title: "One", body: "" });
  await assert.rejects(handlers.planStep(next), /changed/);
  assert.equal(linkedPlan(threadId)?.total, 1);
  await handlers.saveTicket({ ...ticket, status: "done" });
  assert.equal(linkedPlan(threadId)?.completed, 1);
  busy();
  await assert.rejects(handlers.planStep(next), /Wait/);
  assert.equal(sent.length, 2);
});

test("implementation and fixes invoke TDD and leave review to Matt's dedicated reviewer", () => {
  const ticket = { kind: "ting" as const, spec: "S-7", ticket: "T-9", title: "Export", text: "Ticket text", specText: "Parent scope" };
  const impl = implementerPrompt(ticket);
  assert.match(impl, /^\/mattpocock-skills:tdd /);
  assert.match(impl, /Parent scope/);
  assert.doesNotMatch(impl, /:implement|:code-review/);
  assert.match(fixPrompt("missing check"), /^\/mattpocock-skills:tdd /);
  const review = reviewerPrompt(ticket, "branch", "abc123", 1, 2);
  assert.match(review, /^\/mattpocock-skills:code-review .*abc123/);
  assert.match(review, /Ticket text/);
  assert.match(review, /VERDICT: PASS\nVERDICT: FAIL$/);
});
