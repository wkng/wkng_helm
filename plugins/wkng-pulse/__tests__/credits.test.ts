import test from "node:test";
import assert from "node:assert/strict";
import { choices } from "../readings.ts";
import { check, confirm } from "../codex.ts";
import { balance, redeem } from "../credits.ts";

const account = { accountKey: "openai:chatgpt:abc", email: "example@test.invalid" };
const full = { id: "c1", title: "Full reset (Weekly + 5 hr)", resetType: "codexRateLimits", status: "available", expiresAt: 2100000000 };
const snapshot = (credits = [full], availableCount = credits.length) => ({
  accountId: "abc", rateLimitResetCredits: { availableCount, credits },
});
const login = { account: { type: "chatgpt", email: account.email } };

test("one full credit is identified as shared in both rows", () => {
  const b = balance(account, login, snapshot())!;
  for (const window of ["Session", "Weekly"] as const) {
    const row = choices(b, window);
    assert.equal(row.length, 1);
    assert.equal(row[0].scope, "both");
  }
  assert.equal(b.count, 1);
});

test("separately labeled credits stay in their own rows and are used before a full reset", () => {
  const session = { ...full, id: "c2", title: "5-hour reset" };
  const weekly = { ...full, id: "c3", title: "Weekly reset" };
  const b = balance(account, login, snapshot([full, weekly, session]))!;
  assert.deepEqual(choices(b, "Session").map(c => c.id), ["c2", "c1"]);
  assert.deepEqual(choices(b, "Weekly").map(c => c.id), ["c3", "c1"]);
});

test("missing balances, partial detail, unknown scopes and zero remain distinct", () => {
  assert.equal(balance(account, login, { accountId:"abc" }), null);
  assert.equal(balance(account, login, snapshot([]))?.count, 0);
  const b = balance(account, login, snapshot([{ ...full, title:"Bonus" }], 3))!;
  assert.equal(b.count, 3);
  assert.deepEqual(choices(b,"Weekly"), []);
  assert.equal(balance(account, login, snapshot([full], 2))?.count, 2);
});

test("redemption refuses changed accounts, missing credits, expiry and changed coverage", async () => {
  const credit = balance(account, login, snapshot())!.credits[0];
  const changed = [
    { ...snapshot(), accountId:"different" }, snapshot([]),
    snapshot([{ ...full, id:"other" }]), snapshot([{...full, title:"Weekly reset"}]),
    snapshot([{ ...full, status:"redeemed" }]), snapshot([{ ...full, expiresAt:1 }]),
  ];
  for (const payload of changed) {
    assert.equal(await redeem(balance(account, login, payload), credit, async () => assert.fail()), "changed");
  }
  assert.equal(balance(account, {account:{type:"chatgpt",email:"other"}}, snapshot()), null);
});

test("reads never consume credits and a confirmation submits the exact ID and attempt once", async () => {
  const calls: string[] = [];
  const attempt = "de4601f4-f978-4ed1-819a-bc950e551082";
  const request = async (method: string, params: object) => {
    calls.push(method);
    if (method === "account/read") return login;
    if (method === "account/rateLimits/read") return snapshot();
    assert.equal(method, "account/rateLimitResetCredit/consume");
    assert.deepEqual(params, { creditId: full.id, idempotencyKey: attempt });
    return { outcome: "reset" };
  };
  const b = await check(request, account);
  assert.deepEqual(calls, ["account/read","account/rateLimits/read"]);
  assert.equal(await confirm(request, { ...account, selected: b!.credits[0], attempt }), "reset");
  assert.deepEqual(calls.slice(2), ["account/read","account/rateLimits/read","account/rateLimitResetCredit/consume"]);
});

test("failed, unavailable and expired credits never turn into a reset", async () => {
  for (const result of ["nothingToReset", "noCredit", "alreadyRedeemed"]) {
    const b = balance(account, login, snapshot())!;
    assert.equal(await redeem(b, b.credits[0], async () => ({ outcome: result })), result);
  }
  const expired = { ...full, expiresAt: 1 };
  const b = balance(account, login, snapshot([expired]))!;
  assert.equal(await redeem(b, { id: full.id, scope: "both", expiresAt: 1 }, async () => assert.fail()), "changed");
  const ready = balance(account, login, snapshot())!;
  await assert.rejects(redeem(ready, ready.credits[0], async () => ({ outcome: "unexpected" })));
});

test("two shared resets show the earliest use-by date first in either window", () => {
  const earlier = { ...full, id: "earlier", expiresAt: full.expiresAt - 86400 };
  const b = balance(account, login, snapshot([full, earlier]))!;
  assert.equal(b.count, 2);
  for (const window of ["Session", "Weekly"] as const) {
    assert.deepEqual(choices(b, window).map(c => c.id), ["earlier", full.id]);
  }
});
