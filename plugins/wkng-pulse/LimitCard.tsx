import { useEffect, useRef, useState } from "react";
import { UrlLink, useRpc } from "@get-bb/plugin-sdk/app";
import type { contract } from "./rpc";
import type { Balance, Credit, WindowName } from "./credits";
import { budget, choices, dots, pressure, reset, resetDeadline, type Limits, type Provider } from "./readings";
import { Meter, Row } from "./Readout";

export type RefreshLimits = () => Promise<boolean | undefined>;
type Reading = Limits["windows"][number] & { action?: WindowName; reset: ReturnType<typeof reset> };
type Props = {
  hostId?: string; open: boolean; provider: Provider; limits?: Limits; notice?: string; now: number;
  windows: Reading[]; refresh?: RefreshLimits;
};

function resetInfo(window: Reading, balance: Balance | null | undefined, now: number) {
  const available = balance && window.action ? choices(balance, window.action) : [];
  const first = available[0];
  const shared = first?.scope === "both";
  const count = available.filter(c => c.scope === first?.scope).length;
  const label = count + (shared ? " shared" : "") + (count === 1 ? " reset" : " resets") + (shared ? "" : " left");
  const { action, reset } = window;
  const renewal = reset?.duration ? `Next ${action?.toLowerCase()} reset in ${reset.duration}` :
    reset ? "Awaiting reset update" : "Reset time unavailable";
  const deadline = first && resetDeadline(first.expiresAt, now, count).label;
  return { first, shared, label, renewal, deadline };
}

type Preview = { index: number; kind: "time" | "balance" };

function BalanceRow({ window, index, info, balance, hover, focus, choose, busy }: {
  window: Reading; index: number; info: ReturnType<typeof resetInfo>; busy: boolean; balance: Balance | null | undefined;
  hover: (item: Preview | null) => void; focus: (item: Preview | null) => void;
  choose: (credit: Credit) => void;
}) {
  const { first, shared, label } = info;
  const time = window.reset;
  function show(kind: Preview["kind"]) {
    const item = { index, kind };
    return {
      tabIndex: 0,
      onFocus: () => focus(item), onBlur: () => focus(null),
      onMouseEnter: () => hover(item), onMouseLeave: () => hover(null),
    };
  }
  return <div className="wp-reset wp-compact">
    <span className="wp-time" {...show("time")}>
      <svg width="12" height="12" viewBox="0 0 16 16" stroke="currentColor" fill="none" strokeWidth="1.3">
        <circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.5"/>
      </svg>{time?.duration ?? time?.short ?? "—"}
    </span>
    {first ? <>
      <span className="wp-balance" {...show("balance")}>{label}</span>
      <button type="button" disabled={busy} onClick={() => choose(first)}
        aria-label={shared ? window.action + " · Review shared reset for both limits" : "Reset " + window.action}>Reset</button>
    </> : balance === undefined ? "Checking…" : balance?.count === 0 ? "No resets left" :
      balance && balance.credits.length === balance.count ? "No eligible reset" : null}
  </div>;
}

const messages = {
  reset: "Reset applied", changed: "Credits changed. Check again.",
  alreadyRedeemed: "Already redeemed", noCredit: "No reset available", nothingToReset: "Nothing to reset",
};

export function LimitCard({ hostId, open, provider, windows, limits, notice, now, refresh }: Props) {
  const rpc = useRpc<typeof contract>();
  const accountKey = limits?.accountKey;
  const email = limits?.accountEmail;
  const account = provider.resets && hostId && typeof accountKey === "string" && email ? { hostId, accountKey, email } : null;
  const [snapshot, setBalance] = useState<Balance | null>();
  const balance = snapshot?.credits.some(c => c.expiresAt !== null && c.expiresAt * 1000 <= now) ? null : snapshot;
  const [selected, setSelected] = useState<Credit>();
  const [hovered, setHovered] = useState<Preview | null>(null);
  const [focused, setFocused] = useState<Preview | null>(null);
  function clearPreview() {
    setHovered(null);
    setFocused(null);
  }
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const last = useRef(0);
  const [loading, setLoading] = useState(false);
  const age = Math.floor((now - (limits?.checkedAt ?? now)) / 60000);

  async function load() {
    if (!account) return setBalance(null);
    if (loading) return;
    setLoading(true);
    const result = await rpc.call("credits", account).catch(() => null);
    last.current = result ? Date.now() : 0;
    setBalance(result);
    setLoading(false);
  }
  useEffect(() => {
    if (!open) {
      setSelected(undefined);
      clearPreview();
    } else if (provider.resets && !pending && Date.now() - last.current > 30000) {
      setMessage("");
      void load();
    }
  }, [open]);
  useEffect(() => {
    setMessage(previous => previous === "Refresh failed" ? "" : previous);
  }, [limits?.checkedAt]);

  async function update() {
    if (pending || loading || !refresh) return;
    setPending(true);
    setMessage("");
    const [updated] = await Promise.all([refresh(), provider.resets && load()]);
    if (updated === false) setMessage("Refresh failed");
    setPending(false);
  }

  async function apply() {
    if (!selected || !account || pending || !balance || !refresh) return;
    setPending(true);
    last.current = 0;
    try {
      const result = await rpc.call("useCredit", { ...account, selected });
      setMessage(messages[result]);
    } catch {
      setMessage("Reset unconfirmed. Check usage.");
    }
    setSelected(undefined);
    setBalance(undefined);
    await Promise.all([refresh(), load()]);
    setPending(false);
  }

  if (selected && account) {
    const both = selected.scope === "both";
    const count = balance?.credits.filter(c => c.scope === selected.scope).length;
    const label = both ? "both limits" : selected.scope === "Session" ? "session" : "weekly limit";
    return <div className="wp-confirm" role="group" aria-label="Confirm reset">
      <div><strong>Reset {label}?</strong><div>{account.email}</div></div>
      <p>{!balance ? "This reset is no longer available. Cancel and refresh to check your balance." :
        both ? "One shared reset restores both your 5‑hour session and your weekly limit." :
        `Use ${count === 1 ? "your last" : "one"} ${label} reset. Your other limit stays unchanged.`}</p>
      <Row label="Use by" value={resetDeadline(selected.expiresAt, now).date ?? "No deadline"} />
      <footer className="wp-compact">
        <button type="button" autoFocus disabled={pending} onClick={() => setSelected(undefined)}>Cancel</button>
        <button type="button" disabled={pending || !balance} onClick={apply}>{pending ? "Applying…" : both ? "Reset both" : "Reset"}</button>
      </footer>
    </div>;
  }
  const rows = windows.map(w => w.action ? resetInfo(w, balance, now) : null);
  const target = hovered ?? focused;
  const preview = target && rows[target.index] && (target.kind === "time" || rows[target.index]?.first) ? target : null;
  const fallback = provider.resets && (balance === null || (balance && balance.count > balance.credits.length) || !windows.some(w => w.action));
  return <>
    <Row label="Rate limits" value={[provider.name, limits?.planLabel].filter(Boolean).join(" · ")} />
    {!windows.length && (notice ?? (provider.usage ? "No limits reported" : "This provider doesn’t report limits to BB"))}
    {windows.map((w, index) => {
      const used = Math.round(w.usedPercent);
      const info = rows[index];
      return <div key={index} className="wp-limit" data-pressure={pressure(w.usedPercent)}>
        <Row label={w.action ?? w.label} value={used + "%" + (w.action ? ` used · ${Math.max(0, 100 - used)}% left` : "")} />
        <Meter filled={dots(w.usedPercent, 80)} columns={80} />
        {w.cost ? <Row label="Spend" value={budget(w.cost)} /> : null}
        {info ? <BalanceRow window={w} index={index} info={info} balance={balance} hover={setHovered} focus={setFocused} busy={pending || loading}
          choose={credit => { clearPreview(); setSelected(credit); }} /> :
          <div className="wp-muted">{w.reset?.detail ?? "Reset time unavailable"}</div>}
      </div>;
    })}
    {fallback ? <div className="wp-compact wp-fallback">
      <span>{balance ? balance.count + " account reset" + (balance.count === 1 ? "" : "s") : "Balance unavailable"}</span>
      <UrlLink href="https://chatgpt.com/codex/settings/usage">Reset options</UrlLink>
    </div> : null}
    {(limits || refresh) ? <footer className="wp-compact wp-check" data-resets={provider.resets}>
      <span role="status" className="wp-preview">
        <span aria-hidden={!!preview}>{message || (limits && "Checked " + (age > 0 ? age + "m ago" : "just now"))}</span>
        {rows.map((row, i) => row && <span key={i} aria-hidden={preview?.index !== i}>
          <strong>{row.renewal}</strong>
          <span className="wp-preview">
            <span aria-hidden={preview?.kind === "balance"}>{windows[i].reset?.exact}</span>
            <span aria-hidden={preview?.kind !== "balance"}>{row.deadline}</span>
          </span>
        </span>)}
      </span>
      {refresh ? <button type="button" disabled={pending || loading} data-busy={pending || loading} onClick={update} aria-label="Refresh limits" title="Refresh limits">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M13.5 7A5.6 5.6 0 1 0 12.6 11M13.5 2.8V7H9.4"/>
        </svg>
      </button> : null}
    </footer> : null}
  </>;
}
