import test from "node:test";
import assert from "node:assert/strict";
import { compact, dots, pressure, price, reset, shortLabel } from "./readings.ts";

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
  assert.equal(reset(null, 0), undefined);
  assert.equal(reset("invalid", 0), undefined);
});

test("known session labels and explicit durations are abbreviated", () => {
  assert.equal(shortLabel("Current session", "codex"), "5h");
  assert.deepEqual(["5-hour window", "Weekly limit", "Current session", "7 days"].map(label => shortLabel(label)),
    ["5h", "7d", "Current session", "7d"]);
});
