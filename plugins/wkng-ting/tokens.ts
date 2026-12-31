// How much of the token limit is left for the account that does the work, from bb's provider-usage.v1 contract.
import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { PROVIDER } from "./skill-thread.ts";

/** `left`: whole percent, rounded down, of the usage window with the least left. `resetsAt`: when that window resets, if known. */
export const tokens = z.object({ left: z.number(), resetsAt: z.string().nullable() });
export type Tokens = z.infer<typeof tokens>;

/** With less than this left, no new ticket starts. */
const ENOUGH = 20;
export const isLow = (t: Tokens | null) => !!t && t.left < ENOUGH;

/** "21:00", or "6 Jan at 17:00" when that is more than a day away. `on` fits after a verb: "at 21:00", "on 6 Jan at 17:00". */
export function resetTime(resetsAt: string, now: Date) {
  const date = new Date(Math.round(Date.parse(resetsAt) / 60_000) * 60_000);
  const clock = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (date.getTime() - now.getTime() < 86_400_000) return { time: clock, on: `at ${clock}` };
  const time = `${date.getDate()} ${date.toLocaleDateString("en-GB", { month: "short" })} at ${clock}`;
  return { time, on: `on ${time}` };
}

const LIST = "provider-usage.v1.listResources";
const GET = "provider-usage.v1.getResource";
const resources = z.object({ resources: z.array(z.object({
  id: z.string(), providerId: z.string(),
  scope: z.discriminatedUnion("kind", [z.object({ kind: z.literal("shared") }), z.object({ kind: z.literal("host"), hostId: z.string() })]),
})) });
const measurement = z.object({ usage: z.discriminatedUnion("status", [
  z.object({ status: z.literal("ok"), windows: z.array(z.object({ usedPercent: z.number(), resetsAt: z.string().nullable(), model: z.string().nullable() })) }),
  z.object({ status: z.enum(["not_installed", "unauthenticated", "expired", "error"]) }),
]) });

/** One usage window. `model`: null when it counts for every model. */
const limit = tokens.extend({ model: z.string().nullable() });
type Limit = z.infer<typeof limit>;
/** What is kept while a limit is low. Before specs chose their models that was only the lowest one. */
const kept = z.union([z.array(limit), tokens.transform((t): Limit[] => [{ ...t, model: null }])]);

/** Null when no window says anything about these models now. A window that has been reset since it was measured says nothing. */
function leastLeft(limits: Limit[] | null, models: string[], now: number): Tokens | null {
  const windows = (limits ?? [])
    .filter(w => w.model === null || models.some(m => m.toLowerCase().includes(w.model!.toLowerCase())))
    .filter(w => w.resetsAt === null || Date.parse(w.resetsAt) > now)
    .map(({ left, resetsAt }) => ({ left, resetsAt }));
  return windows.length ? windows.reduce((a, b) => b.left < a.left ? b : a) : null;
}

/** The model of each role. */
type Models = { builder: string; reviewer: string };
/** `chosen`: the models that do the work instead of those in the settings. A limit on another model does not count. */
export type TokenReader = {
  /** The last known answer, at once. An old one is read again in the background. */
  known(project: string, chosen?: Partial<Models>): Tokens | null;
  read(project: string, chosen?: Partial<Models>): Promise<Tokens | null>;
};

const FRESH_MS = 60_000;

export function createTokenReader(bb: BbPluginApi, ops: {
  /** The machine that builds this project's tickets. */
  host(project: string): Promise<string>;
  /** The models in the settings. */
  models(): Promise<Models>;
  changed(): void;
}): TokenReader {
  const last = new Map<string, { limits: Limit[] | null; models: Models; at: number }>();
  const reading = new Map<string, Promise<void>>();

  async function measure(host: string): Promise<Limit[] | null> {
    const signal = AbortSignal.timeout(20_000);
    const { plugins } = bb.sdk;
    const sources = await plugins.experimental_discoverRpc({ method: LIST, signal });
    const lists = await Promise.allSettled(sources.map(async ({ pluginId }) => {
      const list = await plugins.callRpc({ pluginId, method: LIST, input: {}, outputSchema: resources, signal });
      return list.resources.map(r => ({ ...r, pluginId }));
    }));
    const found = lists.flatMap(l => l.status === "fulfilled" ? l.value : []).filter(r => r.providerId === PROVIDER);
    // shortcut: a pool of accounts counts as unknown, since the contract does not say which one gets the work; read the pool's own status if one is used.
    if (found.some(r => r.scope.kind === "shared")) return null;
    const own = found.find(r => r.scope.kind === "host" && r.scope.hostId === host);
    if (!own) {
      if (lists.some(l => l.status === "rejected")) throw Error("a source did not answer");
      return null;
    }
    const { usage } = await plugins.callRpc({ pluginId: own.pluginId, method: GET, input: { resourceId: own.id, refresh: false }, outputSchema: measurement, signal });
    if (usage.status === "error") throw Error("the provider reported an error");
    return usage.status === "ok" ? usage.windows.map(w => ({ left: Math.max(0, Math.floor(100 - w.usedPercent)), resetsAt: w.resetsAt, model: w.model })) : null;
  }

  /** A failed read does not end a wait: what was used up stays used up until the reset, also after a restart. */
  async function measureOrKeep(host: string) {
    // The older key holds a single limit, and an older version that finds a list there can't start anything.
    const key = `low-limits:${host}`, oldKey = `low-tokens:${host}`;
    try {
      const now = await measure(host);
      await bb.storage.kv.delete(oldKey);
      const low = now?.filter(l => l.resetsAt && isLow(l));
      if (low?.length) await bb.storage.kv.set(key, low);
      else await bb.storage.kv.delete(key);
      return now;
    } catch (error) {
      bb.log.warn(`Tokens left could not be read: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
      return kept.nullish().parse(await bb.storage.kv.get<unknown>(key) ?? await bb.storage.kv.get<unknown>(oldKey)) ?? null;
    }
  }

  function answer(project: string, chosen: Partial<Models> = {}) {
    const seen = last.get(project);
    return seen ? leastLeft(seen.limits, [chosen.builder ?? seen.models.builder, chosen.reviewer ?? seen.models.reviewer], Date.now()) : null;
  }

  function refresh(project: string) {
    const running = reading.get(project);
    if (running) return running;
    const task = ops.host(project).then(measureOrKeep, () => null).then(async limits => {
      const models = await ops.models();
      const before = last.get(project)?.limits ?? null;
      last.set(project, { limits, models, at: Date.now() });
      if (JSON.stringify(limits) !== JSON.stringify(before)) ops.changed();
    }).finally(() => reading.delete(project));
    reading.set(project, task);
    return task;
  }

  return {
    async read(project, chosen) {
      await refresh(project);
      return answer(project, chosen);
    },
    known(project, chosen) {
      const seen = last.get(project);
      if (!seen || Date.now() - seen.at > FRESH_MS) void refresh(project).catch(error => bb.log.warn(`Tokens left could not be read: ${error}`));
      return answer(project, chosen);
    },
  };
}
