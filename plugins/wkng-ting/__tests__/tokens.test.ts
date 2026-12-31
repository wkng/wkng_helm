import { test } from "node:test";
import assert from "node:assert/strict";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createTokenReader, lowest } from "../tokens.ts";

const later = new Date(Date.now() + 3_600_000).toISOString();
const muchLater = new Date(Date.now() + 90_000_000).toISOString();
const earlier = new Date(Date.now() - 60_000).toISOString();
const window = (usedPercent: number, resetsAt: string | null = later, model: string | null = null) => ({ id: "w", label: "Limit", usedPercent, resetsAt, model });
const claude = (model: string) => ({ providerId: "claude-code", model });
const own = { id: "claude", providerId: "claude-code", scope: { kind: "host", hostId: "host_a" } };

/** `usage`: what bb answers for the account on host_a, or an error to throw. */
function setup(usage: unknown, { resources = [own] as unknown[], brokenSource = false } = {}) {
  const world = { usage, resources };
  const kv = new Map<string, unknown>();
  const bb = {
    log: { warn() {} },
    storage: { kv: { get: async (k: string) => kv.get(k), set: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => void kv.delete(k) } },
    sdk: { providers: { list: async () => [{ id: "claude-code", displayName: "Claude Code" }, { id: "codex", displayName: "Codex" }, { id: "acp-opencode", displayName: "opencode" }] }, plugins: {
      experimental_discoverRpc: async () => [{ pluginId: "usage" }, ...(brokenSource ? [{ pluginId: "broken" }] : [])],
      async callRpc({ pluginId, method, outputSchema }: { pluginId: string; method: string; outputSchema: { parse(v: unknown): unknown } }) {
        if (pluginId === "broken") throw Error("offline");
        if (method.endsWith("listResources")) return outputSchema.parse({ resources: world.resources });
        if (world.usage instanceof Error) throw world.usage;
        return outputSchema.parse({ usage: world.usage });
      },
    } },
  } as unknown as BbPluginApi;
  const reader = () => createTokenReader(bb, { host: async () => "host_a", models: async () => ({ builder: claude("claude-opus-5-6"), reviewer: claude("claude-opus-5-6") }), changed() {} });
  return { kv, world, reader, read: async () => lowest(await reader().read("proj")) };
}
const ok = (...windows: unknown[]) => ({ status: "ok", windows });

test("the window with the least left counts, with its reset time", async () => {
  assert.deepEqual(await setup(ok(window(38), window(81, muchLater))).read(), { left: 19, resetsAt: muchLater });
  assert.deepEqual(await setup(ok(window(80.4))).read(), { left: 19, resetsAt: later });
  assert.deepEqual(await setup(ok(window(130))).read(), { left: 0, resetsAt: later });
});

test("a limit on another model, or one that has been reset, does not count", async () => {
  assert.equal((await setup(ok(window(10), window(95, later, "fable"))).read())?.left, 90);
  assert.equal((await setup(ok(window(10), window(95, later, "opus"))).read())?.left, 5);
  assert.equal(await setup(ok(window(95, earlier))).read(), null);
});

test("unknown usage is null and never 0%", async () => {
  for (const usage of [ok(), { status: "unauthenticated" }, { status: "expired" }, { status: "not_installed" }, { status: "error" }, Error("offline")])
    assert.equal(await setup(usage).read(), null);
  const usage = ok(window(95));
  assert.equal(await setup(usage, { resources: [] }).read(), null);
  assert.equal(await setup(usage, { resources: [{ ...own, scope: { kind: "host", hostId: "host_b" } }] }).read(), null);
  assert.equal(await setup(usage, { resources: [{ ...own, providerId: "codex" }] }).read(), null);
  assert.equal(await setup(usage, { resources: [own, { ...own, id: "pool", scope: { kind: "shared" } }] }).read(), null);
});

test("another source that does not answer changes nothing", async () => {
  assert.equal((await setup(ok(window(40)), { brokenSource: true }).read())?.left, 60);
});

test("a failed read keeps a low reading until its reset, also after a restart", async () => {
  const f = setup(ok(window(90)));
  await f.read();
  f.world.usage = Error("offline");
  assert.deepEqual(await f.read(), { left: 10, resetsAt: later });
  f.world.usage = ok(window(5));
  assert.equal((await f.read())?.left, 95);
  f.world.usage = Error("offline");
  assert.equal(await f.read(), null);
});

test("the limits of the models a spec chose count for it, and not those of the settings", async () => {
  const f = setup(ok(window(10), window(95, later, "opus"), window(60, later, "haiku")));
  const reader = f.reader(), haiku = { builder: claude("claude-haiku-5-5"), reviewer: claude("claude-haiku-5-5") };
  assert.equal(lowest(await reader.read("proj", haiku))?.left, 40);
  assert.equal(lowest(reader.known("proj"))?.left, 5);
  assert.equal(lowest(reader.known("proj", { builder: haiku.builder }))?.left, 5);
});

test("a low reading that an older version kept still counts", async () => {
  const f = setup(Error("offline"));
  f.kv.set("low-tokens:host_a", { left: 3, resetsAt: later });
  assert.deepEqual(await f.read(), { left: 3, resetsAt: later });
});

test("what is kept can't stop an older version after a rollback, and a good reading clears what that version kept", async () => {
  const f = setup(ok(window(97)));
  f.kv.set("low-tokens:host_a", { left: 3, resetsAt: later });
  await f.read();
  assert.equal(f.kv.get("low-tokens:host_a"), undefined);
  f.world.usage = Error("offline");
  assert.equal((await f.read())?.left, 3);
});

test("each provider that does the work is read by itself, and one that bb knows nothing about is unknown and holds nothing back", async () => {
  const f = setup(ok(window(60)), { resources: [own, { ...own, id: "codex", providerId: "codex" }] });
  const reader = f.reader(), codex = { providerId: "codex", model: "gpt" }, opencode = { providerId: "acp-opencode", model: "big" };
  assert.deepEqual(await reader.read("proj", { builder: codex }), [{ provider: "Codex", left: 40, resetsAt: later }, { provider: "Claude Code", left: 40, resetsAt: later }]);
  assert.deepEqual(await reader.read("proj", { builder: opencode, reviewer: opencode }), [{ provider: "opencode", left: null, resetsAt: null }]);
  assert.equal(lowest(reader.known("proj", { builder: opencode, reviewer: opencode })), null);
  assert.equal(lowest(reader.known("proj", { builder: opencode, reviewer: codex }))?.left, 40);
});
