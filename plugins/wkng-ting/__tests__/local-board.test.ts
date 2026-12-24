import assert from "node:assert/strict";
import { test } from "node:test";
import { createLocalBoard, localStatus, parseDoc, parseTriageLabels, type ProjectFiles } from "../local-board.ts";

test("parseDoc reads title, Status and Blocked by, ignoring prose in parentheses", () => {
  const doc = parseDoc("# 03: Ship it\n\nStatus: ready-for-agent\n\n**Blocked by:** 01, 02 (the API from 04)\n\nBody");
  assert.equal(doc.title, "Ship it");
  assert.equal(doc.status, "ready-for-agent");
  assert.deepEqual(doc.blockedBy, [1, 2]);
  assert.deepEqual(parseDoc("# T\n\nBlocked by: None (can start immediately)").blockedBy, []);
  assert.equal(parseDoc("no heading").status, null);
});

test("parseTriageLabels maps our label to the canonical role", () => {
  const map = parseTriageLabels("| `ready-for-agent` | `afk-ok` | Fully specified |\n| `wontfix` | `wontfix` | no |");
  assert.equal(map.get("afk-ok"), "ready-for-agent");
  assert.equal(map.get("wontfix"), "wontfix");
});

test("localStatus: resolved and wontfix close, triage roles need you, open blockers mean waiting", () => {
  assert.equal(localStatus("resolved", 2), "done");
  assert.equal(localStatus("wontfix", 0), "closed");
  assert.equal(localStatus("needs-info", 1), "triage");
  assert.equal(localStatus("ready-for-agent", 1), "waiting");
  assert.equal(localStatus("ready-for-agent", 0), "ready");
  assert.equal(localStatus("ready-for-human", 0), "human");
  assert.equal(localStatus("something-else", 0), "triage");
  assert.equal(localStatus(null, 0), "triage");
});

function fakeFiles(files: Record<string, string>): ProjectFiles {
  return {
    async list(dir) {
      return Object.keys(files)
        .filter((p) => p.startsWith(`${dir}/`))
        .map((p) => p.slice(dir.length + 1));
    },
    async read(path) {
      return files[path] ?? null;
    },
    locate(path) {
      return { commit: "tip", url: `/repo/${path}` };
    },
  };
}

const project = {
  "docs/agents/triage-labels.md": "| `ready-for-agent` | `go` | |",
  ".scratch/feat/spec.md": "# Feature\n\nStatus: go\n\nWhy.",
  ".scratch/feat/issues/01-first.md": "# 01: First\n\nStatus: resolved\n\nBlocked by: None",
  ".scratch/feat/issues/02-second.md": "# 02: Second\n\nStatus: go\n\n**Blocked by:** 01",
  ".scratch/feat/issues/03-third.md": "# 03: Third\n\nStatus: go\n\n**Blocked by:** 02, 09",
  ".scratch/feat/notes.md": "not a ticket",
  ".scratch/done/issues/01-only.md": "# 01: Only\n\nStatus: resolved",
};

test("local board lists specs with counts; a spec whose tickets are all resolved is done", async () => {
  const specs = await createLocalBoard(fakeFiles(project), ".scratch").listSpecs();
  assert.deepEqual(
    specs.map((s) => [s.id, s.title, s.state, s.completed, s.total]),
    [
      ["feat", "Feature", "open", 1, 3],
      ["done", "done", "closed", 1, 1],
    ],
  );
});

test("local board: a resolved blocker frees a ticket, an open or missing one holds it", async () => {
  const board = createLocalBoard(fakeFiles(project), ".scratch");
  const spec = await board.getSpec("feat");
  assert.deepEqual(
    spec.tickets.map((t) => [t.id, t.status, t.blockedBy]),
    [
      ["01", "done", 0],
      ["02", "ready", 0],
      ["03", "waiting", 2],
    ],
  );
  const third = await board.getTicket("feat", "03");
  assert.deepEqual(
    third.blockedBy.map((r) => [r.id, r.state]),
    [
      ["02", "open"],
      ["09", "open"],
    ],
  );
  const second = await board.getTicket("feat", "02");
  assert.deepEqual(second.blocking.map((r) => r.id), ["03"]);
  assert.deepEqual(second.history, [], "markdown files have no timeline");
  assert.deepEqual(second.location, {
    kind: "local",
    path: ".scratch/feat/issues/02-second.md",
    file: { commit: "tip", url: "/repo/.scratch/feat/issues/02-second.md" },
  });
});

test("local board refuses specs and tickets that are not in the listing", async () => {
  const board = createLocalBoard(fakeFiles(project), ".scratch");
  await assert.rejects(board.getSpec(".."), /no spec/);
  await assert.rejects(board.getTicket("feat", "07"), /no ticket/);
});

test("local board search finds specs and tickets by title or number, each ticket naming its spec", async () => {
  const board = createLocalBoard(fakeFiles(project), ".scratch");
  assert.deepEqual(await board.search("second"), [
    { kind: "ticket", id: "02", label: "02", title: "Second", spec: { id: "feat", title: "Feature" } },
  ]);
  assert.deepEqual(
    (await board.search("1")).map((h) => [h.kind, h.id, h.spec?.id]),
    [
      ["ticket", "01", "feat"],
      ["ticket", "01", "done"],
    ],
  );
  assert.deepEqual(await board.search("feature"), [{ kind: "spec", id: "feat", label: ".scratch/feat", title: "Feature", spec: null }]);
});

test("spec and ticket RPC results omit absent thread IDs and preserve linked IDs", async () => {
  for (const id of [undefined, "thr_plan"]) {
    const board = createLocalBoard(fakeFiles(project), ".scratch", id);
    for (const detail of [await board.getSpec("feat"), await board.getTicket("feat", "02")]) {
      assert.equal(detail.specThreadId, id);
      assert.deepEqual(detail, JSON.parse(JSON.stringify(detail)));
    }
  }
});
