import { memo, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { UrlLink } from "@get-bb/plugin-sdk/app";
import { compact, dots, pressure, price, reset, resetWindow, shortLabel, type Context, type Limits, type Tokens } from "./readings";
import { getMode, setMode, subscribe, visible, onToggle } from "./visibility";
import { Sources, SnapshotDetails } from "./Sources";
import type { Activity } from "./breakdown";
import { styles } from "./styles";

const Meter = memo(function Meter({ percent, columns, running = false }: {
  percent: number; columns: number; running?: boolean;
}) {
  const count = dots(percent, columns);
  // Fixed positions keep the old and new leads mounted during a fill change.
  return <svg aria-hidden="true" width={columns * 3 + 1} height="11"
    viewBox={`0 0 ${columns * 3 + 1} 11`} className="wp-meter">
    {Array.from({ length: columns * 3 }, (_, i) =>
      <circle key={i} cx={2 + Math.floor(i / 3) * 3} cy={8.5 - i % 3 * 3} r=".85"
        className={i === count - 1 ? running ? "lead pulse" : "lead" : i < count ? "used" : ""} />)}
  </svg>;
});

function Group({ label, children, details, onOpen }: {
  label: string; children: ReactNode; details: ReactNode; onOpen?: () => void;
}) {
  const id = useId();
  const card = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  function close() {
    clearTimeout(timer.current);
    card.current?.hidePopover();
  }
  function show() {
    clearTimeout(timer.current);
    const el = card.current;
    if (!el || !trigger.current) return;
    if (!el.matches(":popover-open")) onOpen?.();
    el.showPopover();
    const box = trigger.current.getBoundingClientRect();
    const x = box.left + (box.width - el.offsetWidth) / 2;
    el.style.left = Math.max(8, Math.min(x, innerWidth - el.offsetWidth - 8)) + "px";
    el.style.bottom = innerHeight - box.top + 6 + "px";
    el.style.maxHeight = Math.min(innerHeight * 0.8, box.top - 14) + "px";
  }
  useEffect(() => {
    window.addEventListener("resize", close);
    return () => {
      clearTimeout(timer.current);
      window.removeEventListener("resize", close);
    };
  }, []);
  return <div className="wp-group" onMouseEnter={show}
    onMouseLeave={() => { timer.current = setTimeout(close, 120); }}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) close(); }}
    onKeyDown={e => { if (e.key === "Escape") { trigger.current?.focus(); close(); } }}>
    <button type="button" ref={trigger} aria-describedby={id} onClick={show} onFocus={show}>
      <span className="wp-label">{label}</span>
      <span className="wp-value">{children}</span>
    </button>
    <div id={id} role="group" aria-label={label + " details"} popover="auto" ref={card} className="wp-card" data-wide={label === "Context" || label === "Usage"}
      onMouseEnter={() => clearTimeout(timer.current)}>{details}</div>
  </div>;
}

function Row({ label, value }: { label: string; value?: string | number }) {
  return <div className="wp-row"><span>{label}</span><span>{value?.toLocaleString() ?? "—"}</span></div>;
}

function CompactAction({ onCompact }: Pick<Props, "onCompact">) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(""), 6000);
    return () => clearTimeout(timer);
  }, [message]);

  async function requestCompact() {
    if (!onCompact || pending) return;
    setPending(true);
    setMessage("");
    try {
      const progress = await onCompact();
      setMessage(progress === "complete" ? "Context compacted" : "Compaction requested");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not compact context");
    } finally {
      setPending(false);
    }
  }

  return <div className="wp-compact">
    <span role="status">{pending ? "Requesting compaction…" : message ||
      (onCompact ? "Summarize earlier messages" : "Available when the thread is idle")}</span>
    <button type="button" aria-disabled={!onCompact || pending} onClick={requestCompact}>Compact</button>
  </div>;
}

type RefreshLimits = () => Promise<boolean | undefined>;

function ResetLink({ label, exact }: { label: string; exact?: string }) {
  return <div className="wp-compact wp-reset">
    <UrlLink href="https://chatgpt.com/codex/settings/usage"
      aria-label={`${label} in Codex usage settings${exact ? ". Renews " + exact : ""}`}>
      {label} <span aria-hidden="true">↗</span>
    </UrlLink>
    {exact && <span aria-hidden="true">{exact}</span>}
  </div>;
}

function RefreshButton({ refresh, checkedAt }: { refresh: RefreshLimits; checkedAt?: number }) {
  const [status, setStatus] = useState<"idle" | "checking" | "failed">("idle");
  useEffect(() => {
    if (checkedAt) setStatus("idle");
  }, [checkedAt]);
  async function check() {
    if (status === "checking") return;
    setStatus("checking");
    const updated = await refresh();
    setStatus(updated === false ? "failed" : "idle");
  }
  return <button type="button" onClick={check} aria-disabled={status === "checking"}>
    <span role="status">{status === "checking" ? "Checking…" : status === "failed" ? "Retry refresh" : "Refresh"}</span>
  </button>;
}

type Props = {
  onRefreshLimits?: RefreshLimits;
  onCompact?: () => Promise<"complete" | "in-progress">;
  threadId: string;
  loadActivity: (signal: AbortSignal) => Promise<Activity>;
  context?: Context | null;
  tokens?: Tokens;
  limits?: Limits;
  providerId: string;
  model?: string;
  running: boolean;
};

export function Strip({ threadId, onCompact, onRefreshLimits, loadActivity, context, tokens, limits, providerId, model, running }: Props) {
  const provider = providerId === "codex" ? "OpenAI" : providerId === "claude-code" ? "Anthropic" : providerId;
  const [activity, setActivity] = useState<Activity | "error">();
  const request = useRef<AbortController | null>(null);
  const lastRead = useRef(0);
  useEffect(() => () => request.current?.abort(), []);
  function refreshActivity() {
    if (request.current || Date.now() - lastRead.current < 10000) return;
    const controller = new AbortController();
    request.current = controller;
    loadActivity(controller.signal).then(result => {
      if (!controller.signal.aborted) {
        setActivity(result);
        lastRead.current = Date.now();
      }
    }).catch(() => {
      if (!controller.signal.aborted) setActivity("error");
    }).finally(() => { request.current = null; });
  }
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);
  const percent = context && context.modelContextWindow > 0
    ? 100 * context.usedTokens / context.modelContextWindow : null;
  const windows = (limits?.windows ?? []).map(w => ({
    ...w, reset: reset(w.resetsAt, now), action: onRefreshLimits && resetWindow(w.label, w.kind),
  }));
  const worst = Math.max(percent ?? 0, ...windows.map(w => w.usedPercent));
  const age = Math.floor((now - (limits?.checkedAt ?? now)) / 60000);
  const cost = price(context?.cost);
  const mode = useSyncExternalStore(subscribe, getMode);
  const pinned = visible(mode, running, worst);
  const [preview, setPreview] = useState(false);
  const expanded = pinned || preview;
  function toggle() {
    setPreview(false);
    setMode(pinned ? "hidden" : "always");
  }
  useEffect(() => onToggle(threadId, toggle), [threadId, pinned]);
  const action = pinned ? "Hide Pulse" : "Pin Pulse";
  return <div className="wkng-pulse" data-expanded={expanded}
    onPointerEnter={e => { if (!pinned && e.pointerType === "mouse") setPreview(true); }}
    onPointerLeave={() => setPreview(false)}>
    <style>{styles}</style>
    <span className="wp-edge" data-pressure={pressure(worst)} />
    <button className="wp-toggle" type="button" onClick={toggle} aria-label={action}
      aria-expanded={expanded} title={action + (mode === "auto" ? " · Auto" : "")}>
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d={pinned ? "M2 4l4 4 4-4" : "M2 8l4-4 4 4"} stroke="currentColor"
          strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
    <div className="wp-strip" inert={!expanded}>
      <Group label="Context" details={<>
        <strong>Context window{context?.estimated && " · estimated"}</strong>
        <Row label="Used" value={context?.usedTokens} />
        <Row label="Capacity" value={context?.modelContextWindow} />
        {context && <Row label="Remaining" value={Math.max(0, context.modelContextWindow - context.usedTokens)} />}
        <CompactAction onCompact={onCompact} />
        <SnapshotDetails snapshot={context?.snapshot} />
      </>}>
        {context && percent !== null ? <span className="wp-reading" data-pressure={pressure(percent)}>
          <Meter percent={percent} columns={27} running={running} />
          <span className="wp-count">{context.estimated && "~"}{compact(context.usedTokens)} / {compact(context.modelContextWindow)}</span>
          {Math.round(percent)}%
        </span> : "—"}
      </Group>
      <Group label="Usage" onOpen={refreshActivity} details={<>
        <strong>Thread usage</strong>
        <Row label="Total tokens" value={tokens?.totalTokens} />
        <Row label="Input" value={tokens?.inputTokens} />
        <Row label="Cached input" value={tokens?.cachedInputTokens} />
        <Row label="Output" value={tokens?.outputTokens} />
        <Row label="Reasoning" value={tokens?.reasoningOutputTokens} />
        {cost && <Row label="Reported cost" value={cost} />}
        <Sources activity={activity} />
      </>}>
        {tokens ? compact(tokens.totalTokens) : "—"}<span className="wp-unit"> tokens</span>
        {cost && <strong className="wp-cost">{cost}</strong>}
      </Group>
      <Group label="Limits" details={<>
        <Row label="Rate limits" value={[provider, limits?.planLabel].filter(Boolean).join(" · ")} />
        {!windows.length && "No limits reported"}
        {windows.map((w, index) => <div key={index} className="wp-limit" data-pressure={pressure(w.usedPercent)}>
          <Row label={w.label} value={Math.round(w.usedPercent) + "%" +
            (w.action ? ` used · ${Math.max(0, 100 - Math.round(w.usedPercent))}% left` : "")} />
          <Meter percent={w.usedPercent} columns={80} />
          <div className="wp-muted">{w.reset?.detail ?? "Reset time unavailable"}</div>
          {w.action && <ResetLink label={w.action + " resets"} exact={w.reset?.exact} />}
        </div>)}
        {onRefreshLimits && !windows.some(w => w.action) && <ResetLink label="Reset options" />}
        {(limits || onRefreshLimits) && <footer className="wp-compact">
          {limits && <span>Checked {age > 0 ? age + "m ago" : "just now"}</span>}
          {onRefreshLimits && <RefreshButton refresh={onRefreshLimits} checkedAt={limits?.checkedAt} />}
        </footer>}
      </>}>
        {!windows.length && "—"}
        {windows.slice(0, 2).map((w, i) => <span className="wp-reading" key={i} data-pressure={pressure(w.usedPercent)}>
          <span className="wp-window">{shortLabel(w.label, providerId)}</span>
          <Meter percent={w.usedPercent} columns={13} />
          {Math.round(w.usedPercent)}%
          <span className="wp-muted">{w.reset?.short}</span>
        </span>)}
      </Group>
      <Group label="Provider" details={<>
        <Row label="Provider" value={provider} />
        <Row label="Model" value={model} />
        <Row label="Plan" value={limits?.planLabel ?? undefined} />
      </>}><strong>{provider}</strong></Group>
    </div>
  </div>;
}
