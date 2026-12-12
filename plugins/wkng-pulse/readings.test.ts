import test from "node:test";
import assert from "node:assert/strict";
import { pollReading, contextSources, type Snapshot, compact, dots, pressure, price, reset, resetDeadline, resetWindow, shortLabel } from "./readings.ts";

test("the lead dot advances through three rows and stays inside the meter", () => {
  assert.deepEqual([0, 0.1, 6, 8, 100, 110].map(n => dots(n, 27)), [0, 1, 5, 6, 81, 81]);
  assert.equal(dots(2, 13), 1);
  assert.equal(dots(50, 80), 120);
});

test("warning and danger start at the actual thresholds", () => {
  assert.deepEqual([69.9, 70, 89.9, 90].map(pressure), ["normal", "warning", "warning", "danger"]);
});

test("unknown cost differs from zero and currency comes from the provider", () => {
  assert.equal(price(), undefined);
  assert.equal(price({ amount: 0, currency: "USD" }), "$0.00");
  assert.equal(price({ amount: 0.06, currency: "EUR" }), "€0.06");
  assert.deepEqual([999, 28000, 475000, 1250000].map(compact), ["999", "28.0k", "475.0k", "1.3M"]);
});

test("countdowns show reset precision without inventing a new window", () => {
  const after = (minutes: number) => reset(new Date(minutes * 60000).toISOString(), 0);
  assert.equal(after(48)?.short, "0h48");
  assert.equal(after(192)?.short, "3h12");
  assert.equal(after(98 * 60)?.short, "4d");
  assert.match(after(98 * 60)!.detail, /in 4d 2h$/);
  assert.equal(after(-1)?.short, "due");
  assert.equal(after(-1)?.exact, undefined);
  assert.equal(reset(null, 0), undefined);
  assert.equal(reset("invalid", 0), undefined);
});

test("each reset preview uses its own local date, time and time zone", () => {
  for (const day of [12, 17]) {
    const time = new Date(2026, 11, day, 14, 35);
    const exact = reset(time.toISOString(), 0)?.exact;
    assert.match(exact!, new RegExp(day + " Dec 2026\n14:35 .+"));
  }
});

test("session and weekly reset controls follow provider windows, independent of order", () => {
  assert.equal(resetWindow("Quota", "weekly"), "Weekly");
  assert.equal(resetWindow("Quota", "five-hour"), "Session");
  assert.equal(resetWindow("Current session"), "Session");
  assert.equal(resetWindow("Weekly limit"), "Weekly");
  assert.equal(resetWindow("Code review"), undefined);
  assert.equal(resetWindow("Weekly limit", "model"), undefined);
});

test("known session labels and explicit durations are abbreviated", () => {
  assert.equal(shortLabel("Current session", "codex"), "5h");
  assert.deepEqual(["5-hour window", "Weekly limit", "Current session", "7 days"].map(label => shortLabel(label)),
    ["5h", "7d", "Current session", "7d"]);
});

function category(label: string, tokens: number, kind: "used" | "deferred" = "used") {
  return { id: label, label, tokens, kind, entries: [] };
}

const sample: Snapshot = {
  usedTokens: 10000, estimated: true, capturedAt: "2026-12-11T00:00:00Z",
  categories: [category("Skills", 600), category("MCP tools (deferred)", 945, "deferred")],
};

test("shares use snapshot consumption and keep deferred definitions separate", () => {
  const [skills, mcp] = contextSources(sample);
  assert.equal(skills.tokens, 600);
  assert.equal(skills.percent, 6);
  assert.equal(mcp.deferred, true);
  assert.equal(mcp.tokens, null);
  assert.equal(mcp.percent, null);
});

test("MCP totals combine loaded categories without adding deferred tools", () => {
  const [, mcp] = contextSources({ ...sample, categories: [
    ...sample.categories, category("MCP tools", 500), category("MCP resources", 250),
  ] });
  assert.equal(mcp.tokens, 750);
  assert.equal(mcp.percent, 7.5);
});

test("distinguish absent data from reported zero and avoid undefined shares", () => {
  const [skills, mcp] = contextSources({ ...sample, usedTokens: 0, categories: [category("MCP", 0)] });
  assert.equal(skills.tokens, null);
  assert.equal(mcp.tokens, 0);
  assert.equal(mcp.percent, null);
});

test("background tabs cancel polling and resume immediately without showing stale results", async () => {
  const page = Object.assign(new EventTarget(), { hidden: true });
  const pending: Array<{ signal: AbortSignal; resolve: (n: number) => void }> = [];
  const values: (number | undefined)[] = [];
  const { stop } = pollReading(page, 60000,
    (signal) => new Promise<number>(resolve => pending.push({ signal, resolve })),
    value => values.push(value));
  function hide(hidden: boolean) {
    page.hidden = hidden;
    page.dispatchEvent(new Event("visibilitychange"));
  }
  assert.equal(pending.length, 0);
  hide(false);
  hide(true);
  assert.ok(pending[0].signal.aborted);
  hide(false);
  pending[1].resolve(2);
  pending[0].resolve(1);
  await new Promise(resolve => setImmediate(resolve));
  stop();
  hide(false);
  assert.equal(pending.length, 2);
  assert.deepEqual(values, [2]);
});

test("manual refresh supersedes a pending read and only forces one request", async () => {
  const page = Object.assign(new EventTarget(), { hidden: false });
  const forced: boolean[] = [];
  const values: (number | undefined)[] = [];
  const poll = pollReading(page, 60000, async (_signal, force) => {
    forced.push(force);
    return forced.length;
  }, value => values.push(value));
  try {
    assert.equal(await poll.refresh(), true);
    assert.deepEqual(values, [2]);
    page.dispatchEvent(new Event("visibilitychange"));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(forced, [false, true, false]);
  } finally {
    poll.stop();
  }
});

test("a failed manual refresh keeps the last reading and allows a retry", async () => {
  const page = Object.assign(new EventTarget(), { hidden: false });
  const values: (number | undefined)[] = [];
  let attempts = 0;
  const poll = pollReading(page, 60000, async () => {
    if (++attempts === 2) throw new Error("offline");
    return attempts;
  }, value => values.push(value));
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(await poll.refresh(), false);
    assert.deepEqual(values, [1]);
    assert.equal(await poll.refresh(), true);
    assert.deepEqual(values, [1, 3]);
  } finally {
    poll.stop();
  }
});

test("reset deadlines distinguish using a saved reset from renewing a usage window", () => {
  const end = new Date(2026, 11, 26, 5, 48).getTime() / 1000;
  const before = (seconds: number) => resetDeadline(end, (end - seconds) * 1000);
  assert.equal(before(14 * 86400 - 7 * 3600).label, "This reset expires in about 14 days");
  assert.match(before(60).date!, /26 Dec 2026 at 05:48 .+/);
  assert.equal(before(3600).label, "This reset expires in 1 hour");
  assert.equal(before(60).label, "This reset expires in 1 minute");
  assert.equal(before(10).label, "This reset expires in under a minute");
  assert.equal(before(0).label, "This reset has expired");
  assert.equal(resetDeadline(null, 0).label, "This reset doesn’t expire");
});
