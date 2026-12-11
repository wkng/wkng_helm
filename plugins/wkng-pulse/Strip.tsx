import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { compact, dots, pressure, price, reset, shortLabel, type Context, type Limits, type Tokens } from "./readings";
import { getMode, setMode, subscribe, visible, onToggle } from "./visibility";
import { styles } from "./styles";

function Meter({ percent, columns, running = false }: {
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
}

function Group({ label, children, details }: { label: string; children: ReactNode; details: ReactNode }) {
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
    el.showPopover();
    const box = trigger.current.getBoundingClientRect();
    const x = box.left + (box.width - el.offsetWidth) / 2;
    el.style.left = Math.max(8, Math.min(x, innerWidth - el.offsetWidth - 8)) + "px";
    el.style.top = Math.max(8, box.top - el.offsetHeight - 8) + "px";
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
    onKeyDown={e => { if (e.key === "Escape") close(); }}>
    <button type="button" ref={trigger} aria-describedby={id} onClick={show} onFocus={show} onBlur={close}>
      <span className="wp-label">{label}</span>
      <span className="wp-value">{children}</span>
    </button>
    <div id={id} role="tooltip" popover="auto" ref={card} className="wp-card"
      onMouseEnter={() => clearTimeout(timer.current)}>{details}</div>
  </div>;
}

function Row({ label, value }: { label: string; value?: string | number }) {
  return <div className="wp-row"><span>{label}</span><span>{value?.toLocaleString() ?? "—"}</span></div>;
}

type Props = {
  threadId: string;
  context?: Context | null;
  tokens?: Tokens;
  limits?: Limits;
  providerId: string;
  model?: string;
  running: boolean;
};

export function Strip({ threadId, context, tokens, limits, providerId, model, running }: Props) {
  const provider = providerId === "codex" ? "OpenAI" : providerId === "claude-code" ? "Anthropic" : providerId;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);
  const percent = context && context.modelContextWindow > 0
    ? 100 * context.usedTokens / context.modelContextWindow : null;
  const windows = (limits?.windows ?? []).map(w => ({ ...w, reset: reset(w.resetsAt, now) }));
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
      </>}>
        {context && percent !== null ? <span className="wp-reading" data-pressure={pressure(percent)}>
          <Meter percent={percent} columns={27} running={running} />
          <span className="wp-count">{context.estimated && "~"}{compact(context.usedTokens)} / {compact(context.modelContextWindow)}</span>
          {Math.round(percent)}%
        </span> : "—"}
      </Group>
      <Group label="Usage" details={<>
        <strong>Thread usage</strong>
        <Row label="Total tokens" value={tokens?.totalTokens} />
        <Row label="Input" value={tokens?.inputTokens} />
        <Row label="Cached input" value={tokens?.cachedInputTokens} />
        <Row label="Output" value={tokens?.outputTokens} />
        <Row label="Reasoning" value={tokens?.reasoningOutputTokens} />
        {cost && <Row label="Reported cost" value={cost} />}
      </>}>
        {tokens ? compact(tokens.totalTokens) : "—"}<span className="wp-unit"> tokens</span>
        {cost && <strong className="wp-cost">{cost}</strong>}
      </Group>
      <Group label="Limits" details={<>
        <Row label="Rate limits" value={[provider, limits?.planLabel].filter(Boolean).join(" · ")} />
        {!windows.length && "No limits reported"}
        {windows.map((w, index) => <div key={index} data-pressure={pressure(w.usedPercent)}>
          <Row label={w.label} value={Math.round(w.usedPercent) + "%"} />
          <Meter percent={w.usedPercent} columns={80} />
          <div className="wp-muted">{w.reset?.detail ?? "Reset time unavailable"}</div>
        </div>)}
        {limits && <footer>Checked {age > 0 ? age + "m ago" : "just now"}</footer>}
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
