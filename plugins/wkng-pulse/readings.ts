import type { PluginBrowserBbSdk } from "@get-bb/plugin-sdk/app";
import type { Balance, WindowName } from "./credits.ts";

export type Snapshot = {
  usedTokens: number;
  capturedAt: string;
  estimated: boolean;
  categories: {
    id: string;
    label: string;
    kind: "used" | "free" | "deferred" | "reserved";
    tokens: number;
    entries: { id: string; label: string; tokens: number }[];
  }[];
};

export type Context = {
  snapshot?: Snapshot;
  usedTokens: number;
  modelContextWindow: number;
  estimated: boolean;
  cost?: { amount: number; currency: string };
};
// A streaming reply can temporarily have no context reading. An idle
// refresh is authoritative, including after clearing the thread.
export function contextReading(previous: Context | undefined, next: Context | null, running: boolean) {
  return next ?? (running ? previous : undefined);
}

export type Tokens = {
  totalTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
};
type Usage = Awaited<ReturnType<PluginBrowserBbSdk["system"]["usageLimits"]>>[string];
export type Limits = Extract<Usage, { status: "ok" }> & { checkedAt: number };

export function providerDetails(id: string, info?: { displayName: string; maintenance: { usage: boolean } }) {
  const label = info?.displayName.trim() || id;
  const name = id === "codex" ? "OpenAI" : id === "claude-code" ? "Anthropic" :
    label === "opencode" ? "OpenCode" : label;
  // Keep the thread-scoped lookup working while the provider directory loads.
  const usage = info?.maintenance.usage ?? true;
  return { id, name, usage, resets: usage && id === "codex" };
}
export type Provider = ReturnType<typeof providerDetails>;

export function usageReading(usage: Usage | undefined, force: boolean): Limits | string | undefined {
  switch (usage?.status) {
    case "ok": return { ...usage, checkedAt: Date.now() };
    case "unauthenticated": return "Sign in to see limits";
    case "expired": return "Sign in again to see limits";
    case "not_installed": return "Provider is not installed on this machine";
    // A failed manual refresh keeps the last successful reading.
    case "error": return force ? undefined : "Could not load limits";
    default: return force ? undefined : "No limits reported";
  }
}

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
export function budget(cost: Limits["windows"][number]["cost"]) {
  if (cost) return usd.format(cost.usedUsdCents / 100) + " of " + usd.format(cost.limitUsdCents / 100);
}

export function pressure(percent: number) {
  return percent >= 90 ? "danger" : percent >= 70 ? "warning" : "normal";
}

export function dots(percent: number, columns: number) {
  return Math.min(columns * 3, Math.max(percent > 0 ? 1 : 0, Math.round(percent * columns * 3 / 100)));
}

// Split the window with the latest snapshot. Its setup and reserve barely change
// between snapshots, so messages take whatever else is used now.
export function contextParts({ usedTokens: used, modelContextWindow: size, estimated, snapshot }: Context) {
  const categories = snapshot?.categories ?? [];
  const sum = (list: Snapshot["categories"]) => list.reduce((total, c) => total + c.tokens, 0);
  const isMessages = (c: Snapshot["categories"][number]) => /^messages$/i.test(c.label);
  const reserves = categories.filter(c => c.kind === "reserved");
  const reserved = Math.min(sum(reserves), Math.max(0, size - used));
  const split = categories.some(isMessages);
  const setup = split ? Math.min(used, sum(categories.filter(c => c.kind === "used" && !isMessages(c)))) : 0;
  return {
    split, setup, messages: used - setup, reserved,
    free: Math.max(0, size - used - reserved),
    compacts: reserves.some(c => /compact/i.test(c.label)),
    estimated: estimated || (reserved > 0 && !!snapshot?.estimated),
  };
}

// Keep every part visible, however small, and never draw past the meter.
export function contextDots(parts: ReturnType<typeof contextParts>, size: number, columns: number) {
  const all = columns * 3;
  const count = (n: number) => Math.round(n * all / size);
  const filled = dots(100 * (parts.setup + parts.messages) / size, columns);
  const setup = parts.setup > 0 ? Math.min(filled, Math.max(1, count(parts.setup))) : 0;
  const reserved = parts.reserved > 0 ? Math.min(all - filled, Math.max(1, count(parts.reserved))) : 0;
  return { filled, setup, reserved };
}

export function compact(n: number) {
  if (n < 1000) return String(n);
  return n < 999950 ? (n / 1000).toFixed(1) + "k" : (n / 1e6).toFixed(1) + "M";
}

export function price(cost?: Context["cost"]) {
  if (!cost) return undefined;
  try {
    return cost.amount.toLocaleString("en-US", { style: "currency", currency: cost.currency });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error; // not a currency code that the browser knows
    return cost.amount + " " + cost.currency;
  }
}

const resetDay = new Intl.DateTimeFormat("en-GB", {
  weekday: "short", day: "numeric", month: "short", year: "numeric",
});
const resetTime = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit", minute: "2-digit", timeZoneName: "short",
});

const creditDay = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });

// A saved reset's use-by date is independent of the automatic window renewal.
export function resetDeadline(expiresAt: number | null, now: number, count = 1) {
  if (expiresAt === null) return { label: "No deadline for this reset" };
  const time = expiresAt * 1000;
  if (time <= now) return { label: "This reset is no longer available" };
  const clock = resetTime.format(time);
  const year = new Date(time).getFullYear();
  const day = creditDay.format(time) + (year === new Date(now).getFullYear() ? "" : " " + year);
  const which = count > 1 ? `1 of ${count}` : "this reset";
  return { label: `Use ${which} by ${day}, ${clock}`, date: resetDay.format(time) + " at " + clock };
}

export function reset(iso: string | null, now: number) {
  if (!iso) return;
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return;
  if (time <= now) return { short: "due", detail: "Awaiting reset update" };
  const minutes = Math.ceil((time - now) / 60000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const short = days ? days + "d" : hours + "h" + String(minutes % 60).padStart(2, "0");
  const clock = new Date(time).toLocaleTimeString("en-GB", {
    weekday: new Date(time).toDateString() === new Date(now).toDateString() ? undefined : "short",
    hour: "2-digit", minute: "2-digit",
  });
  const duration = days ? short + " " + hours % 24 + "h" : short;
  const exact = resetDay.format(time) + "\n" + resetTime.format(time);
  return { short, duration: days ? duration : hours ? hours + "h " + minutes % 60 + "m" : minutes + "m", detail: "Resets " + clock + " · in " + duration, exact };
}

export function resetWindow(label: string, kind?: unknown): WindowName | undefined {
  // Older BB versions only supply a label.
  switch (kind ?? shortLabel(label, "codex")) {
    case "five-hour": case "5h": return "Session";
    case "weekly": case "7d": return "Weekly";
  }
}

export function shortLabel(label: string, providerId?: string, kind?: unknown) {
  // Model-prefixed windows can share the same truncated name in the strip.
  if (label.includes(": ")) {
    if (kind === "five-hour") return "5h";
    if (kind === "weekly") return "7d";
  }
  // Match BB's provider usage display for these two session quotas.
  if (/^current session$/i.test(label) && (providerId === "codex" || providerId === "claude-code")) return "5h";
  if (/^five-hour limit$/i.test(label)) return "5h";
  if (/^weekly( limit)?$/i.test(label)) return "7d";
  if (/^daily( limit)?$/i.test(label)) return "1d";
  if (/^monthly( limit)?$/i.test(label)) return "1mo";
  return label.replace(/^(\d+)[ -]?(hours?|hrs?|days?)( window| limit)?$/i,
    (_, n, unit) => n + unit[0].toLowerCase());
}

// Use the snapshot denominator even if the live window has since changed.
export function contextSources(snapshot: Snapshot) {
  return ["Skills", "MCP"].map(label => {
    const pattern = label === "Skills" ? /\bskills?\b/i : /\bmcp\b/i;
    const categories = snapshot.categories.filter(c => pattern.test(c.label));
    const used = categories.filter(c => c.kind === "used");
    const tokens = used.reduce((sum, c) => sum + c.tokens, 0);
    const percent = snapshot.usedTokens > 0 ? tokens * 100 / snapshot.usedTokens : null;
    return {
      label,
      categories: used,
      deferred: categories.some(c => c.kind === "deferred"),
      tokens: used.length ? tokens : null,
      percent: used.length ? percent : null,
    };
  });
}

// A hidden page needs no timers. Each visible period has its own signal so a
// late response cannot overwrite a newer reading after switching back.
export function pollReading<T>(
  page: EventTarget & { readonly hidden: boolean },
  delay: number,
  read: (signal: AbortSignal, force: boolean) => Promise<T>,
  update: (value: T | undefined) => void,
) {
  let controller: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout>;
  async function refresh(signal: AbortSignal, force = false) {
    let next: T;
    try {
      next = await read(signal, force);
    } catch (error) {
      // A transport failure says nothing about whether the reading still exists.
      if (!signal.aborted) console.warn("A reading failed. The last one stays.", error);
      return false;
    } finally {
      if (!signal.aborted) timer = setTimeout(() => refresh(signal), delay);
    }
    if (signal.aborted) return;
    if (!force || next !== undefined) update(next);
    return next !== undefined;
  }
  function cancel() {
    controller?.abort();
    clearTimeout(timer);
  }
  async function start(force: boolean) {
    cancel();
    if (page.hidden) return;
    controller = new AbortController();
    return refresh(controller.signal, force);
  }
  const sync = () => void start(false);
  page.addEventListener("visibilitychange", sync);
  sync();
  return {
    refresh: () => start(true),
    stop() {
      page.removeEventListener("visibilitychange", sync);
      cancel();
    },
  };
}

// Read once, then again only when `watch` reports a change, at most once per gap.
// Hiding the page cancels the read, and showing it reads again.
export function watchReading<T>(
  page: EventTarget & { readonly hidden: boolean },
  watch: (changed: () => void) => () => void,
  gap: number,
  read: (signal: AbortSignal) => Promise<T>,
  update: (value: T) => void,
) {
  let controller: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let reading = false;
  let stale = false;
  let failures = 0;
  let last = 0;
  function schedule(delay: number) {
    clearTimeout(timer);
    const { signal } = controller!;
    timer = setTimeout(() => void run(signal), delay);
  }
  const next = () => schedule(Math.max(0, last + gap - Date.now()));
  async function run(signal: AbortSignal) {
    reading = true;
    stale = false;
    last = Date.now();
    try {
      const value = await read(signal);
      if (signal.aborted) return;
      failures = 0;
      update(value);
    } catch (error) {
      if (signal.aborted) return;
      console.warn("A reading failed. The last one stays.", error);
      failures++;
    }
    reading = false;
    if (stale) next();
    // Keep the last value. After three failures, wait for a change or a reconnect.
    else if (failures > 0 && failures < 3) schedule(60000);
  }
  function stop() {
    controller?.abort();
    controller = undefined;
    clearTimeout(timer);
  }
  function sync() {
    stop();
    if (page.hidden) return;
    failures = 0;
    controller = new AbortController();
    void run(controller.signal);
  }
  const unwatch = watch(() => {
    if (!controller) return;
    failures = 0;
    if (reading) stale = true;
    else next();
  });
  page.addEventListener("visibilitychange", sync);
  sync();
  return () => {
    page.removeEventListener("visibilitychange", sync);
    unwatch();
    stop();
  };
}

export function contextPercent(context: Context | null | undefined) {
  return context && context.modelContextWindow > 0 ? 100 * context.usedTokens / context.modelContextWindow : null;
}

// The fullest reading colors the bar and opens it in Auto.
export function highest(context: Context | undefined, usage: Limits | string | undefined) {
  const windows = typeof usage === "object" ? usage.windows : [];
  return Math.max(contextPercent(context) ?? 0, ...windows.map(w => w.usedPercent));
}

export function choices(b: Balance, window: WindowName) {
  return b.credits.filter(c => c.scope === window || c.scope === "both").sort((a, b) =>
    Number(a.scope === "both") - Number(b.scope === "both") ||
    (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity));
}
