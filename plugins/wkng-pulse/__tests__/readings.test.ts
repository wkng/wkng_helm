import test from "node:test";
import assert from "node:assert/strict";
import {
  budget, compact, contextReading, contextSources, dots, pollReading, pressure, price, providerDetails,
  reset, resetDeadline, resetWindow, shortLabel, usageReading, watchReading, highest, contextDots, contextParts, type Snapshot,
} from "../readings.ts";

test("providers use BB's directory and only native Codex can use saved resets", () => {
  const agent = (displayName: string, usage = true) => ({ displayName, maintenance: { usage } });
  assert.deepEqual(providerDetails("codex", agent("Codex")), { id: "codex", name: "OpenAI", usage: true, resets: true });
  assert.deepEqual(providerDetails("claude-code", agent("Claude Code")), { id: "claude-code", name: "Anthropic", usage: true, resets: false });
  for (const name of ["Gemini CLI", "Cursor", "GitHub Copilot", "Antigravity", "Grok Build", "Codex"]) {
    assert.deepEqual(providerDetails("acp-custom", agent(name)), { id: "acp-custom", name, usage: true, resets: false });
  }
  assert.equal(providerDetails("acp-opencode", agent("opencode")).name, "OpenCode");
  assert.equal(providerDetails("pi", agent("Pi", false)).usage, false);
  assert.equal(providerDetails("codex", agent("Codex", false)).resets, false);
  assert.equal(providerDetails("new-provider").name, "new-provider");
  assert.equal(providerDetails("new-provider").usage, true);
});

test("provider limits keep custom windows and distinguish sign-in, expiry and failed refreshes", () => {
  const windows = [{ label: "Monthly", resetsAt: null, usedPercent: 0 }];
  const result = usageReading({ status: "ok", accountEmail: null, planLabel: "Go", windows }, false);
  assert.deepEqual(typeof result === "object" && result.windows, windows);
  assert.match(String(usageReading({ status: "unauthenticated" }, false)), /Sign in/);
  assert.match(String(usageReading({ status: "expired" }, true)), /Sign in again/);
  assert.match(String(usageReading({ status: "not_installed" }, false)), /installed/);
  assert.equal(usageReading(undefined, true), undefined);
  assert.equal(usageReading({ status: "error", message: "private details", accountEmail: null, planLabel: null }, true), undefined);
});

test("spending windows display USD cents without substituting a zero for missing data", () => {
  assert.equal(budget({ usedUsdCents: 0, limitUsdCents: 2500 }), "$0.00 of $25.00");
  assert.equal(budget({ usedUsdCents: 1234, limitUsdCents: 9999 }), "$12.34 of $99.99");
  assert.equal(budget(undefined), undefined);
  assert.equal(shortLabel("Monthly"), "1mo");
  assert.equal(shortLabel("Daily limit"), "1d");
  assert.equal(shortLabel("Gemini Pro"), "Gemini Pro");
  assert.equal(shortLabel("Pro models: Session", "acp-antigravity", "five-hour"), "5h");
  assert.equal(shortLabel("Pro models: Weekly", "acp-antigravity", "weekly"), "7d");
});

test("streaming gaps preserve the matrix, but compaction and clearing still update it", () => {
  const reading = { usedTokens: 52655, modelContextWindow: 258400, estimated: false };
  const compacted = { ...reading, usedTokens: 10000 };
  assert.equal(contextReading(undefined, null, true), undefined);
  assert.equal(contextReading(reading, null, true), reading);
  assert.equal(contextReading(reading, compacted, true), compacted);
  assert.equal(contextReading(reading, null, false), undefined);
});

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

test("a failed background poll keeps the context meter until the next successful read", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = Object.assign(new EventTarget(), { hidden: false });
  const values: (number | null | undefined)[] = [];
  let attempts = 0;
  const poll = pollReading(page, 4000, async () => {
    if (++attempts === 2) throw new Error("offline");
    return attempts === 3 ? null : 36000;
  }, value => values.push(value));
  try {
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(4000);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(values, [36000]);
    t.mock.timers.tick(4000);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(values, [36000, null]);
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
  assert.match(before(14 * 86400).label, /^Use this reset by 26 Dec, 05:48 .+/);
  assert.match(resetDeadline(end, (end - 60) * 1000, 2).label, /^Use 1 of 2 by 26 Dec, 05:48 .+/);
  assert.match(before(365 * 86400).label, /26 Dec 2026/);
  assert.match(before(60).date!, /26 Dec 2026 at 05:48 .+/);
  assert.equal(before(0).label, "This reset is no longer available");
  assert.equal(resetDeadline(null, 0).label, "No deadline for this reset");
});

const settle = () => new Promise(resolve => setImmediate(resolve));

test("a watched reading only reads on changes, at most once per gap", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000000 });
  const page = Object.assign(new EventTarget(), { hidden: false });
  let changed = () => {};
  let watching = true;
  let reads = 0;
  const values: number[] = [];
  const stop = watchReading(page, callback => {
    changed = callback;
    return () => { watching = false; };
  }, 4000, async () => ++reads, value => values.push(value));
  await settle();
  t.mock.timers.tick(600000);
  await settle();
  assert.deepEqual(values, [1], "an idle thread is not read again");

  changed();
  t.mock.timers.tick(0);
  await settle();
  assert.equal(reads, 2, "a change after a quiet period is read at once");
  for (let i = 0; i < 5; i++) changed();
  t.mock.timers.tick(3999);
  await settle();
  assert.equal(reads, 2);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(reads, 3, "a burst is read once");
  stop();
  assert.equal(watching, false);
  changed();
  t.mock.timers.tick(60000);
  assert.equal(reads, 3);
});

test("a change during a read is not lost, and a hidden page waits until it is shown", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000000 });
  const page = Object.assign(new EventTarget(), { hidden: false });
  let changed = () => {};
  const pending: ((n: number) => void)[] = [];
  const values: number[] = [];
  const stop = watchReading(page, callback => { changed = callback; return () => {}; }, 4000,
    () => new Promise<number>(resolve => pending.push(resolve)), value => values.push(value));
  changed();
  pending[0](1);
  await settle();
  t.mock.timers.tick(4000);
  assert.equal(pending.length, 2);
  page.hidden = true;
  page.dispatchEvent(new Event("visibilitychange"));
  pending[1](2);
  changed();
  t.mock.timers.tick(60000);
  await settle();
  assert.equal(pending.length, 2);
  page.hidden = false;
  page.dispatchEvent(new Event("visibilitychange"));
  pending[2](3);
  await settle();
  assert.deepEqual(values, [1, 3]);
  stop();
});

test("a failing watched reading keeps its value, retries twice, then waits for a change", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000000 });
  const page = Object.assign(new EventTarget(), { hidden: false });
  let changed = () => {};
  let reads = 0;
  const values: number[] = [];
  const stop = watchReading(page, callback => { changed = callback; return () => {}; }, 4000, async () => {
    if (++reads < 4) throw new Error("offline");
    return reads;
  }, value => values.push(value));
  for (let i = 0; i < 6; i++) {
    await settle();
    t.mock.timers.tick(60000);
  }
  assert.equal(reads, 3);
  assert.deepEqual(values, []);
  changed();
  t.mock.timers.tick(0);
  await settle();
  assert.deepEqual(values, [4]);
  stop();
});

test("the bar follows its fullest reading", () => {
  const context = { usedTokens: 50, modelContextWindow: 100, estimated: false };
  assert.equal(highest(undefined, "Sign in"), 0);
  assert.equal(highest(context, undefined), 50);
  const usage = usageReading({ status: "ok", accountEmail: null, planLabel: null, windows: [{ label: "Weekly", resetsAt: null, usedPercent: 80 }] }, false);
  assert.equal(highest(context, usage), 80);
});

const part = (kind: Snapshot["categories"][number]["kind"], label: string, tokens: number) => ({ id: label, label, kind, tokens, entries: [] });

test("context left excludes the auto-compact reserve and follows usage between snapshots", () => {
  const snapshot: Snapshot = { usedTokens: 60000, capturedAt: "2026-12-27T00:00:00Z", estimated: true, categories: [
    part("used", "System prompt", 4000), part("used", "Skills", 6000), part("used", "Messages", 50000),
    part("deferred", "MCP tools (deferred)", 9000), part("reserved", "Autocompact buffer", 33000), part("free", "Free space", 107000),
  ] };
  const context = { usedTokens: 80000, modelContextWindow: 200000, estimated: false, snapshot };
  assert.deepEqual(contextParts(context), {
    split: true, setup: 10000, messages: 70000, reserved: 33000, free: 87000, compacts: true, estimated: true,
  });
  const full = contextParts({ ...context, usedTokens: 190000 });
  assert.equal(full.free, 0);
  assert.equal(full.reserved, 10000);
});

test("without a breakdown, context stays one part", () => {
  const parts = contextParts({ usedTokens: 50000, modelContextWindow: 200000, estimated: false });
  assert.deepEqual(parts, { split: false, setup: 0, messages: 50000, reserved: 0, free: 150000, compacts: false, estimated: false });
  assert.deepEqual(contextDots(parts, 200000, 27), { filled: 20, setup: 0, reserved: 0 });
});

test("small parts keep a dot, and parts never exceed the meter", () => {
  const parts = (setup: number, messages: number, reserved: number) => ({
    split: true, setup, messages, reserved, free: Math.max(0, 1000000 - setup - messages - reserved), compacts: true, estimated: false,
  });
  assert.deepEqual(contextDots(parts(1000, 0, 1000), 1000000, 27), { filled: 1, setup: 1, reserved: 1 });
  assert.deepEqual(contextDots(parts(24000, 976000, 0), 1000000, 27), { filled: 81, setup: 2, reserved: 0 });
  const tight = contextDots(parts(24000, 966000, 10000), 1000000, 27);
  assert.ok(tight.filled + tight.reserved <= 81);
});
