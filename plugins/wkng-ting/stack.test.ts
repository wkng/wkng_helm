import { test } from "node:test";
import assert from "node:assert/strict";
import { ticketStack } from "./stack.ts";
import { createGitHub } from "./github.ts";

const layers = [{ number: 10, branch: "docs", anchor: "a" }, { number: 11, branch: "first" }];
const branch = "ting/spec-abc-t3";
const plan = { layers, branch, trunk: "main", saved: null };
const signal = new AbortController().signal;
const pulls = createGitHub("team/web", "token", signal);
const publication = { base: "first", parentTip: "b", tip: "c", body: "Reviewed" };
const pull = (ref: string, sha: string, base: string) => ({
  head: { ref, sha, repo: { full_name: "team/web" } }, state: "open", base: { ref: base }, merged: false,
});

test("first ticket creates a draft on the trunk without requesting a one-PR stack", async t => {
  const stack = ticketStack({ ...plan, layers: [] }, "team/web", "token", () => assert.fail());
  const title = "Create";
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/git/ref/heads/" + branch)) return Response.json({ object: { sha: "c" } });
    if (url.includes("/pulls?")) return Response.json([]);
    assert.ok(url.endsWith("/pulls"));
    assert.deepEqual(JSON.parse(String(init.body)), { base: "main", head: branch, draft: true, title, body: "Reviewed" });
    return Response.json({ number: 10 });
  });
  assert.equal(await stack.publish(pulls, title, { ...publication, base: "main", parentTip: null }, signal), 10);
});

test("append only the new PR to an existing stack, tolerate a lost response and reject another top", async t => {
  const stack = ticketStack(plan, "team/web", "token", () => assert.fail());
  const order = [10, 11];
  let writes = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/pulls/10")) return Response.json(pull("docs", "a", "main"));
    if (url.endsWith("/pulls/11")) return Response.json(pull("first", "b", "docs"));
    if (url.endsWith("/compare/a...b")) return Response.json({ status: "ahead" });
    if (url.endsWith("/git/ref/heads/" + branch)) return Response.json({ object: { sha: "c" } });
    if (url.includes("/pulls?")) return Response.json([{ ...pull(branch, "c", "first"), number: 12 }]);
    if (url.endsWith("/stacks?pull_request=11")) return Response.json([{ number: 7, open: true, base: { ref: "main" },
      pull_requests: order.map(number => ({ number, state: "open" })) }]);
    assert.ok(url.endsWith("/stacks/7/add"));
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(String(init.body)), { pull_requests: [12] });
    writes++;
    return Response.json({});
  });
  assert.equal((await stack.parent(signal)).anchor, "a");
  assert.equal(await stack.publish(pulls, "Next", publication, signal), 12);
  order.push(12);
  assert.equal(await stack.publish(pulls, "Next", publication, signal), 12);
  order[2] = 15;
  await assert.rejects(stack.publish(pulls, "Next", publication, signal), /Another PR/);
  assert.equal(writes, 1);
});

test("follow retargeting after a merged prefix, fail closed for drift and start again after a full merge", async t => {
  const stack = ticketStack(plan, "team/web", "token", () => assert.fail());
  const docs = { ...pull("docs", "a", "main"), state: "closed", merged: true };
  const top = pull("first", "b", "main");
  t.mock.method(globalThis, "fetch", async (url: string) => Response.json(url.endsWith("/10") ? docs : top));
  assert.deepEqual(await stack.parent(signal), { base: "first", parentTip: "b", numbers: [11], anchor: undefined });
  top.head.sha = "new";
  await assert.rejects(stack.verify(publication, signal), /moved/);
  top.state = "closed";
  await assert.rejects(stack.parent(signal), /closed/);
  top.merged = true;
  assert.equal((await stack.parent(signal)).base, "main");
});

test("a ticket PR merged into the open spec PR leaves the spec PR as the parent", async t => {
  const stack = ticketStack(plan, "team/web", "token", () => assert.fail());
  const spec = pull("docs", "squashed", "main");
  const ticket = { ...pull("first", "b", "docs"), state: "closed", merged: true };
  t.mock.method(globalThis, "fetch", async (url: string) => Response.json(url.endsWith("/10") ? spec : ticket));
  assert.deepEqual(await stack.parent(signal), { base: "docs", parentTip: "squashed", numbers: [10], anchor: "a" });
  ticket.base.ref = "elsewhere";
  await assert.rejects(stack.parent(signal), /closed or changed/);
  ticket.base.ref = "docs";
  ticket.merged = false;
  await assert.rejects(stack.parent(signal), /closed or changed/);
});

test("a push after approval stops extending the stack even before the next refresh", async t => {
  const stack = ticketStack({ ...plan, layers: [{ number: 10, branch: "docs", approvedHead: "a" }] }, "team/web", "token", () => assert.fail());
  t.mock.method(globalThis, "fetch", async () => Response.json(pull("docs", "new", "main")));
  await assert.rejects(stack.parent(signal), /changed since approval/);
});
