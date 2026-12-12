import { useEffect, useRef, useState } from "react";
import { UrlLink, useRpc } from "@get-bb/plugin-sdk/app";
import type { contract } from "./rpc";
import type { Balance, Credit, WindowName } from "./credits";
import { choices, pressure, reset, type Limits } from "./readings";
import { Meter, Row } from "./Readout";

export type RefreshLimits = () => Promise<boolean | undefined>;
type Reading = Limits["windows"][number] & { action?: WindowName; reset: ReturnType<typeof reset> };
type Props = {
  hostId?: string; open: boolean; provider: string; limits?: Limits; now: number;
  windows: Reading[]; refresh?: RefreshLimits;
};

function expiry(c: Credit) {
  return c.expiresAt === null ? "No expiry" : new Date(c.expiresAt * 1000).toLocaleString("en-GB", {
    day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short",
  });
}

function BalanceRow({ window, balance, preview, choose, busy }: {
  window: Reading; busy: boolean; balance: Balance | null | undefined;
  preview: (text: string) => void; choose: (credit: Credit) => void;
}) {
  const available = balance && window.action ? choices(balance, window.action) : [];
  const first = available[0];
  const shared = first?.scope === "both";
  const count = available.filter(c => c.scope === first?.scope).length;
  const label = count + (shared ? " shared" : "") + (count === 1 ? " reset" : " resets") + (shared ? "" : " left");
  const hint = first ? (first.expiresAt ? "Expires " : "") + expiry(first) : "";
  const time = window.reset;
  return <div className="wp-reset wp-compact">
    <span className="wp-time" tabIndex={0} title={time?.exact}
      onFocus={() => preview(time?.exact ?? "")} onBlur={() => preview("")}
      onMouseEnter={() => preview(time?.exact ?? "")} onMouseLeave={() => preview("")}>
      <svg width="12" height="12" viewBox="0 0 16 16" stroke="currentColor" fill="none" strokeWidth="1.3">
        <circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.5"/>
      </svg>{time?.duration ?? time?.short ?? "—"}
    </span>
    {first ? <>
      <span className="wp-balance" tabIndex={0} aria-label={label + ". " + hint}
        onFocus={() => preview(hint)} onBlur={() => preview("")}
        onMouseEnter={() => preview(hint)} onMouseLeave={() => preview("")}>{label}</span>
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

export function LimitCard({ hostId, open, provider, windows, limits, now, refresh }: Props) {
  const rpc = useRpc<typeof contract>();
  const accountKey = limits?.accountKey;
  const email = limits?.accountEmail;
  const account = hostId && typeof accountKey === "string" && email ? { hostId, accountKey, email } : null;
  const [snapshot, setBalance] = useState<Balance | null>();
  const balance = snapshot?.credits.some(c => c.expiresAt !== null && c.expiresAt * 1000 <= now) ? null : snapshot;
  const [selected, setSelected] = useState<Credit>();
  const [preview, setPreview] = useState("");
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
      setPreview("");
    } else if (refresh && !pending && Date.now() - last.current > 30000) {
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
    const [updated] = await Promise.all([refresh(), load()]);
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
      <p>{!balance ? "Credit details expired. Cancel and refresh before trying again." :
        both ? "One shared reset restores both your 5‑hour session and your weekly limit." :
        `Use ${count === 1 ? "your last" : "one"} ${label} reset. Your other limit stays unchanged.`}</p>
      <Row label="Credit expires" value={expiry(selected)} />
      <footer className="wp-compact">
        <button type="button" autoFocus disabled={pending} onClick={() => setSelected(undefined)}>Cancel</button>
        <button type="button" disabled={pending || !balance} onClick={apply}>{pending ? "Applying…" : both ? "Reset both" : "Reset"}</button>
      </footer>
    </div>;
  }
  const fallback = refresh && (balance === null || (balance && balance.count > balance.credits.length) || !windows.some(w => w.action));
  return <>
    <Row label="Rate limits" value={[provider, limits?.planLabel].filter(Boolean).join(" · ")} />
    {!windows.length && "No limits reported"}
    {windows.map((w, index) => {
      const used = Math.round(w.usedPercent);
      return <div key={index} className="wp-limit" data-pressure={pressure(w.usedPercent)}>
        <Row label={w.action ?? w.label} value={used + "%" + (w.action ? ` used · ${Math.max(0, 100 - used)}% left` : "")} />
        <Meter percent={w.usedPercent} columns={80} />
        {w.action ? <BalanceRow window={w} balance={balance} preview={setPreview} busy={pending || loading}
          choose={credit => { setPreview(""); setSelected(credit); }} /> :
          <div className="wp-muted">{w.reset?.detail ?? "Reset time unavailable"}</div>}
      </div>;
    })}
    {fallback && <div className="wp-compact wp-fallback">
      <span>{balance ? balance.count + " account reset" + (balance.count === 1 ? "" : "s") : "Balance unavailable"}</span>
      <UrlLink href="https://chatgpt.com/codex/settings/usage">Reset options</UrlLink>
    </div>}
    {(limits || refresh) && <footer className="wp-compact wp-check">
      <span role="status">{preview || message || (limits && "Checked " + (age > 0 ? age + "m ago" : "just now"))}</span>
      {refresh && <button type="button" disabled={pending || loading} onClick={update} aria-label="Refresh limits" title="Refresh limits">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M13.5 7A5.6 5.6 0 1 0 12.6 11M13.5 2.8V7H9.4"/>
        </svg>
      </button>}
    </footer>}
  </>;
}
