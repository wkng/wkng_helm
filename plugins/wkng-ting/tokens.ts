// How much of the token limit is left for the account that does the work, from bb's provider-usage.v1 contract.
import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { ModelChoice, Role } from "./model-choice.ts";
import { PROVIDER } from "./skill-thread.ts";

/** `left`: whole percent, rounded down, of the usage window with the least left. `resetsAt`: when that window resets, if known. */
export const tokens = z.object({ left: z.number(), resetsAt: z.string().nullable() });
export type Tokens = z.infer<typeof tokens>;

/** What is left at one provider. `left`: null when bb does not know, which never holds work back. */
export const providerTokens = z.object({ provider: z.string(), left: z.number().nullable(), resetsAt: z.string().nullable() });
export type ProviderTokens = z.infer<typeof providerTokens>;
/** The provider with the least left. Null when nothing is known about any of them. */
export function lowest(all: ProviderTokens[]): Tokens | null {
  const known = all.flatMap(({ left, resetsAt }) => left === null ? [] : [{ left, resetsAt }]);
  return known.length ? known.reduce((a, b) => b.left < a.left ? b : a) : null;
}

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

/** What each role works with. */
type Models = Record<Role, Pick<ModelChoice, "providerId" | "model">>;
/** `chosen`: what does the work instead of the models in the settings. A limit on another model does not count. */
export type TokenReader = {
  /** The last known answer for each provider, at once. An old one is read again in the background, and one that was never read is left out. */
  known(project: string, chosen?: Partial<Models>): ProviderTokens[];
  read(project: string, chosen?: Partial<Models>): Promise<ProviderTokens[]>;
};

const FRESH_MS = 60_000;

export function createTokenReader(bb: BbPluginApi, ops: {
  /** The machine that builds this project's tickets. */
  host(project: string): Promise<string>;
  /** What the settings say. */
  models(): Promise<Models>;
  changed(): void;
}): TokenReader {
  /** By project and provider. */
  const last = new Map<string, { name: string; limits: Limit[] | null; at: number }>();
  const reading = new Map<string, Promise<void>>();
  let settings: Models | null = null;
  const keyOf = (project: string, provider: string) => `${project} ${provider}`;

  async function measure(host: string, provider: string): Promise<Limit[] | null> {
    const signal = AbortSignal.timeout(20_000);
    const { plugins } = bb.sdk;
    const sources = await plugins.experimental_discoverRpc({ method: LIST, signal });
    const lists = await Promise.allSettled(sources.map(async ({ pluginId }) => {
      const list = await plugins.callRpc({ pluginId, method: LIST, input: {}, outputSchema: resources, signal });
      return list.resources.map(r => ({ ...r, pluginId }));
    }));
    const found = lists.flatMap(l => l.status === "fulfilled" ? l.value : []).filter(r => r.providerId === provider);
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
  async function measureOrKeep(host: string, provider: string) {
    // Older versions only know Claude Code. Their key holds a single limit, and one that finds a list there can't start anything.
    const own = provider === PROVIDER;
    const key = own ? `low-limits:${host}` : `low-limits:${host}:${provider}`, oldKey = `low-tokens:${host}`;
    try {
      const now = await measure(host, provider);
      if (own) await bb.storage.kv.delete(oldKey);
      const low = now?.filter(l => l.resetsAt && isLow(l));
      if (low?.length) await bb.storage.kv.set(key, low);
      else await bb.storage.kv.delete(key);
      return now;
    } catch (error) {
      bb.log.warn(`Tokens left could not be read: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
      return kept.nullish().parse(await bb.storage.kv.get<unknown>(key) ?? (own ? await bb.storage.kv.get<unknown>(oldKey) : null)) ?? null;
    }
  }

  /** What the page calls it. */
  const nameOf = (host: string, provider: string) => bb.sdk.providers.list({ hostId: host, signal: AbortSignal.timeout(20_000) })
    .then(all => all.find(p => p.id === provider)?.displayName ?? provider, () => provider);

  /** The models that do the work, by provider. */
  function byProvider(chosen: Partial<Models>, fallback: Models) {
    const models = new Map<string, string[]>();
    for (const role of ["builder", "reviewer"] as const) {
      const { providerId, model } = chosen[role] ?? fallback[role];
      models.set(providerId, [...models.get(providerId) ?? [], model]);
    }
    return [...models];
  }
  const answer = (project: string, workers: [string, string[]][]) => workers.flatMap(([provider, models]) => {
    const seen = last.get(keyOf(project, provider));
    if (!seen) return [];
    const least = leastLeft(seen.limits, models, Date.now());
    return [{ provider: seen.name, left: least?.left ?? null, resetsAt: least?.resetsAt ?? null }];
  });

  function refresh(project: string, provider: string) {
    const key = keyOf(project, provider);
    const running = reading.get(key);
    if (running) return running;
    const task = (async () => {
      const host = await ops.host(project).catch(() => null);
      const [limits, name] = host === null ? [null, provider] : await Promise.all([measureOrKeep(host, provider), nameOf(host, provider)]);
      const before = last.get(key);
      last.set(key, { limits, name, at: Date.now() });
      if (!before || JSON.stringify([limits, name]) !== JSON.stringify([before.limits, before.name])) ops.changed();
    })().finally(() => reading.delete(key));
    reading.set(key, task);
    return task;
  }

  async function read(project: string, chosen: Partial<Models> = {}) {
    settings = await ops.models();
    const workers = byProvider(chosen, settings);
    await Promise.all(workers.map(([provider]) => refresh(project, provider)));
    return answer(project, workers);
  }

  return {
    read,
    known(project, chosen = {}) {
      const workers = settings && byProvider(chosen, settings);
      const old = !workers || workers.some(([provider]) => Date.now() - (last.get(keyOf(project, provider))?.at ?? 0) > FRESH_MS);
      if (old) void read(project, chosen).catch(error => bb.log.warn(`Tokens left could not be read: ${error}`));
      return workers ? answer(project, workers) : [];
    },
  };
}
