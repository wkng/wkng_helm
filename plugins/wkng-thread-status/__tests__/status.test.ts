import assert from "node:assert/strict";
import { test } from "node:test";
import { rowLabel } from "../status.ts";
import { mountStyles } from "../styles.ts";

const thread = { indicator: "unread-success", isArchived: false, runtimeStatus: "idle" } as const;

test("show the host's notification, then clear it as soon as the thread is read", () => {
  assert.deepEqual(rowLabel(thread, "labels"), { label: "Done", tone: "done" });
  assert.equal(rowLabel({ ...thread, indicator: "none" }, "labels"), null);
  assert.equal(rowLabel({ ...thread, isArchived: true }, "labels"), null);
  assert.equal(rowLabel({ ...thread, indicator: "draft" }, "labels"), null);
});

test("questions, failures and queued messages are distinct from running work", () => {
  for (const [indicator, label] of [
    ["waiting-for-input", "Needs input"], ["unread-error", "Failed"], ["queued-failed", "Send failed"],
    ["queued-waiting", "Queued"], ["runtime", "Running"], ["background-agent", "Running"],
    ["workflow", "Running"], ["background-command", "Running"],
  ] as const) {
    const active = { ...thread, runtimeStatus: "active", indicator } as const;
    assert.equal(rowLabel(active, "labels")?.label, label);
    assert.equal(rowLabel(active, "compact"), null);
  }
  assert.equal(rowLabel({ ...thread, runtimeStatus: "provisioning", indicator: "runtime" }, "labels")?.label, "Starting");
  assert.equal(rowLabel({ ...thread, runtimeStatus: "stopping", indicator: "runtime" }, "labels")?.label, "Stopping");
});

test("the content script removes only its own stylesheet on unload", () => {
  const sheets = new Set<unknown>();
  const doc = {
    createElement(tag: string) {
      assert.equal(tag, "style");
      return { dataset: {}, remove() { sheets.delete(this); } };
    },
    head: { append(sheet: unknown) { sheets.add(sheet); } },
  } as unknown as Document;
  const first = mountStyles(doc);
  const second = mountStyles(doc);
  first();
  assert.equal(sheets.size, 1);
  second();
  assert.equal(sheets.size, 0);
});
