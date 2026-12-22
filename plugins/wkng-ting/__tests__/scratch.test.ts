import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createBacklog, migrations } from "../backlog.ts";
import { importScratch } from "../scratch.ts";

function fixture() {
  const db = new DatabaseSync(":memory:");
  for (const sql of migrations) db.exec(sql);
  const store = createBacklog(db);
  const files = {
    "billing/spec.md": "# Billing\nShared plan",
    "billing/issues/01-build.md": "# 01: Build\nStatus: ready-for-agent\nBlocked by: 02\nDetails",
    "billing/issues/02-api.md": "# API\nStatus: resolved",
  };
  return { db, store, files };
}

test("preview is read-only, import remaps forward dependencies and a rerun preserves edits", () => {
  const { db, store, files } = fixture();
  const preview = importScratch(db, "proj_a", files);
  assert.deepEqual(store.list(), []);
  assert.match(preview.summary, /Billing/);
  importScratch(db, "proj_a", files, preview.digest);
  const [spec] = store.list();
  assert.equal(spec.title, "Billing");
  const [first, second] = spec.tickets;
  assert.equal(first.project, "proj_a");
  assert.equal(first.status, "ready");
  assert.equal(first.after, second.id);
  assert.equal(second.status, "done");
  assert.match(first.body, /Details/);
  store.saveTicket({ ...first, title: "Edited" });
  importScratch(db, "proj_a", files, preview.digest);
  assert.equal(store.list().length, 1);
  assert.equal(store.ticket(first.id).title, "Edited");
});

test("stale previews and broken dependency graphs leave no partial imports", () => {
  const { db, store, files } = fixture();
  const { digest } = importScratch(db, "proj_a", files);
  assert.throws(() => importScratch(db, "proj_b", files, digest), /Preview changed/);
  const cyclic = { ...files, "x/issues/01-a.md": "Blocked by: 02", "x/issues/02-b.md": "Blocked by: 01" };
  assert.throws(() => importScratch(db, "proj_a", cyclic, digest), /Preview changed/);
  assert.throws(() => importScratch(db, "proj_a", cyclic, importScratch(db, "proj_a", cyclic).digest), /cycle/);
  assert.deepEqual(store.list(), []);
});

test("mapped labels and unsupported blockers preserve the original text for manual triage", () => {
  const { db, store, files } = fixture();
  const input = { ...files, "billing/issues/03-more.md": "Status: next\nBlocked by: 01, 02", "billing/issues/04-last.md": "Status: next" };
  const labels = "| `ready-for-agent` | `next` |";
  const preview = importScratch(db, "proj_a", input, undefined, labels);
  assert.match(preview.summary, /review blockers/);
  importScratch(db, "proj_a", input, preview.digest, labels);
  const tickets = store.list()[0].tickets;
  assert.equal(tickets[2].body, input["billing/issues/03-more.md"]);
  assert.equal(tickets[2].status, "todo");
  assert.equal(tickets[3].status, "ready");
});

test("one planning thread creates at most one plan", () => {
  const { store } = fixture();
  const input = { title: "Work", body: "Scope" };
  const spec = store.createPlan("thread", input);
  assert.equal(store.forThread("thread").id, spec.id);
  assert.throws(() => store.createPlan("thread", input), /already/);
  assert.equal(store.list().length, 1);
});

test("discover hidden plans directly in the default checkout and report skipped files", async () => {
  const { scratchSource } = await import("../scratch-source.ts");
  const { files } = fixture();
  const directories: Record<string, string[]> = {
    "/repo/.scratch": ["billing"],
    "/repo/.scratch/billing": ["spec.md", "issues", "notes.md"],
    "/repo/.scratch/billing/issues": ["01-build.md", "02-api.md"],
  };
  const sdk = {
    projects: { get: async () => ({ sources: [{ isDefault: true, hostId: "local", path: "/repo" }] }) },
    hosts: {
      pathsExist: async () => ({ existence: { "/repo/.scratch": true } }),
      directory: async ({ path }: { path: string }) => ({
        entries: directories[path].map(name => ({ name, kind: name.endsWith(".md") ? "file" : "directory" })),
      }),
    },
    files: { read: async ({ path }: { path: string }) => ({
      contentEncoding: "utf8",
      content: path === "/repo/docs/agents/triage-labels.md" ? "labels" : files[path.slice("/repo/.scratch/".length) as keyof typeof files],
    }) },
  };
  const result = await scratchSource({ sdk } as unknown as Parameters<typeof scratchSource>[0], "proj_a");
  assert.deepEqual(result, { files, skipped: ["billing/notes.md"], labels: "labels" });
});

test("deleting an imported spec releases its import record without reusing IDs", () => {
  const { db, store, files } = fixture();
  const load = () => importScratch(db, "proj_a", files, importScratch(db, "proj_a", files).digest);
  load();
  const [spec] = store.list();
  store.remove({ kind: "spec", ...spec });
  assert.equal(store.list().length, 0);
  load();
  const [next] = store.list();
  assert.ok(next.id > spec.id);
  assert.ok(next.tickets[0].id > spec.tickets[1].id);
  assert.equal(next.tickets[0].after, next.tickets[1].id);
});
