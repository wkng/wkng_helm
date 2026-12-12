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
export type Tokens = {
  totalTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
};
export type Limits = {
  accountKey?: unknown;
  accountEmail?: string | null;
  planLabel: string | null;
  windows: { kind?: unknown; label: string; resetsAt: string | null; usedPercent: number }[];
  checkedAt: number;
};

export function pressure(percent: number) {
  return percent >= 90 ? "danger" : percent >= 70 ? "warning" : "normal";
}

export function dots(percent: number, columns: number) {
  return Math.min(columns * 3, Math.max(percent > 0 ? 1 : 0, Math.round(percent * columns * 3 / 100)));
}

export function compact(n: number) {
  if (n < 1000) return String(n);
  return n < 999950 ? (n / 1000).toFixed(1) + "k" : (n / 1e6).toFixed(1) + "M";
}

export function price(cost?: Context["cost"]) {
  if (!cost) return undefined;
  try {
    return cost.amount.toLocaleString("en-US", { style: "currency", currency: cost.currency });
  } catch {
    return cost.amount + " " + cost.currency;
  }
}

const resetDay = new Intl.DateTimeFormat("en-GB", {
  weekday: "short", day: "numeric", month: "short", year: "numeric",
});
const resetTime = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit", minute: "2-digit", timeZoneName: "short",
});

// Codex reports credit expiry in seconds, separately from usage-window renewals.
export function resetDeadline(expiresAt: number | null, now: number) {
  if (expiresAt === null) return { label: "This reset doesn’t expire" };
  const time = expiresAt * 1000;
  const minutes = (time - now) / 60000;
  const date = resetDay.format(time) + " at " + resetTime.format(time);
  if (minutes <= 0) return { label: "This reset has expired", date };
  if (minutes < 1) return { label: "This reset expires in under a minute", date };
  const [unit, size] = minutes >= 1440 ? ["day", 1440] : minutes >= 60 ? ["hour", 60] : ["minute", 1];
  const count = Math.round(minutes / size);
  const approx = minutes === count * size ? "" : "about ";
  return { label: `This reset expires in ${approx}${count} ${unit}${count === 1 ? "" : "s"}`, date };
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

export function shortLabel(label: string, providerId?: string) {
  // Match BB's provider usage display for these two session quotas.
  if (/^current session$/i.test(label) && (providerId === "codex" || providerId === "claude-code")) return "5h";
  if (/^five-hour limit$/i.test(label)) return "5h";
  if (/^weekly( limit)?$/i.test(label)) return "7d";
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
    const next = await read(signal, force).catch(() => undefined);
    if (signal.aborted) return;
    if (!force || next !== undefined) update(next);
    timer = setTimeout(() => refresh(signal), delay);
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

export function choices(b: Balance, window: WindowName) {
  return b.credits.filter(c => c.scope === window || c.scope === "both").sort((a, b) =>
    Number(a.scope === "both") - Number(b.scope === "both") ||
    (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity));
}
