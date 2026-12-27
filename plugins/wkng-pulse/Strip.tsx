import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Meter, Row } from "./Readout";
import { LimitCard, type RefreshLimits } from "./LimitCard";
import { compact, contextPercent, pressure, price, reset, resetWindow, shortLabel, type Context, type Limits, type Provider, type Tokens } from "./readings";
import { getMode, setMode, subscribe, visible, onToggle } from "./visibility";
import { Sources, SnapshotDetails } from "./Sources";
import type { Activity } from "./breakdown";
import { styles } from "./styles";

// Crossing the bar on the way to the composer should not open a card, and a bar
// that opens on hover has settled by the time its card is placed. Once one
// is open, or just closed, its neighbors swap in without a delay or animation.
let openCard: HTMLElement | null = null;
let closedAt = 0;
const isWarm = () => openCard !== null || Date.now() - closedAt < 300;

function Group({ label, children, details, onOpen, onClose }: {
  label: string; children: ReactNode; details: ReactNode; onOpen?: () => void; onClose?: () => void;
}) {
  const id = useId();
  const card = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  function close(instant: boolean) {
    clearTimeout(timer.current);
    card.current?.toggleAttribute("data-instant", instant);
    card.current?.hidePopover();
  }
  function show(instant: boolean) {
    clearTimeout(timer.current);
    const el = card.current;
    if (!el || !trigger.current || el.matches(":popover-open")) return;
    openCard?.toggleAttribute("data-instant", true);
    el.toggleAttribute("data-instant", instant);
    openCard = el;
    onOpen?.();
    el.showPopover();
    const box = trigger.current.getBoundingClientRect();
    const x = box.left + (box.width - el.offsetWidth) / 2;
    const left = Math.max(8, Math.min(x, innerWidth - el.offsetWidth - 8));
    el.style.left = left + "px";
    el.style.transformOrigin = box.left + box.width / 2 - left + "px 100%";
    el.style.bottom = innerHeight - box.top + "px";
    el.style.maxHeight = Math.min(innerHeight * 0.8, box.top - 14) + "px";
  }
  useEffect(() => {
    const dismiss = () => close(true);
    window.addEventListener("resize", dismiss);
    return () => {
      clearTimeout(timer.current);
      window.removeEventListener("resize", dismiss);
      if (openCard === card.current) openCard = null;
    };
  }, []);
  return <div className="wp-group" onMouseEnter={() => {
      clearTimeout(timer.current);
      if (isWarm()) show(true);
      else timer.current = setTimeout(show, 200, false);
    }}
    onMouseLeave={() => {
      clearTimeout(timer.current);
      if (!card.current?.querySelector(".wp-confirm")) timer.current = setTimeout(close, 120, false);
    }}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) close(true); }}
    onKeyDown={e => { if (e.key === "Escape") {
      trigger.current?.focus();
      close(true);
    } }}>
    <button type="button" ref={trigger} aria-describedby={id} onClick={() => show(isWarm())}
      onFocus={e => { if (e.currentTarget.matches(":focus-visible")) show(true); }}>
      <span className="wp-label">{label}</span>
      <span className="wp-value">{children}</span>
    </button>
    <div id={id} role="group" aria-label={label + " details"} popover="auto" ref={card} className="wp-popover"
      onToggle={e => {
        if (e.newState !== "closed") return;
        closedAt = Date.now();
        if (openCard === e.currentTarget) openCard = null;
        onClose?.();
      }}
      onMouseEnter={() => clearTimeout(timer.current)}>
      <div className="wp-card" data-wide={label === "Context" || label === "Usage"}>{details}</div>
    </div>
  </div>;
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

export function useVisibility(threadId: string, running: boolean, highest: number) {
  const mode = useSyncExternalStore(subscribe, getMode);
  const pinned = visible(mode, running, highest);
  const [preview, setPreview] = useState(false);
  function toggle() {
    setPreview(false);
    setMode(pinned ? "hidden" : "always");
  }
  const expanded = pinned || preview;
  // The shortcut is used often, so its change skips the transitions a click gets.
  const root = useRef<HTMLDivElement>(null);
  const instant = useRef(false);
  useEffect(() => onToggle(threadId, () => {
    instant.current = true;
    toggle();
  }), [threadId, pinned]);
  useLayoutEffect(() => {
    if (!instant.current) return;
    instant.current = false;
    for (const animation of root.current?.getAnimations({ subtree: true }) ?? []) {
      if (animation instanceof CSSTransition) animation.finish();
    }
  }, [expanded]);
  return { root, mode, pinned, expanded, highest, setPreview, toggle };
}

type Props = {
  visibility: ReturnType<typeof useVisibility>;
  hostId?: string;
  onRefreshLimits?: RefreshLimits;
  onCompact?: () => Promise<"complete" | "in-progress">;
  loadActivity: (signal: AbortSignal) => Promise<Activity>;
  context?: Context | null;
  tokens?: Tokens;
  usage?: Limits | string;
  provider: Provider;
  model?: string;
  running: boolean;
};

export function Strip({ visibility, hostId, onCompact, onRefreshLimits, loadActivity, context, tokens, usage, provider, model, running }: Props) {
  const { root, mode, pinned, expanded, highest, setPreview, toggle } = visibility;
  const limits = typeof usage === "object" ? usage : undefined;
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
    if (!expanded) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, [expanded]);
  const percent = contextPercent(context);
  const windows = (limits?.windows ?? []).map(w => ({
    ...w, reset: reset(w.resetsAt, now), short: shortLabel(w.label, provider.id, w.kind),
    action: provider.resets ? resetWindow(w.label, w.kind) : undefined,
  }));
  const [limitsOpen, setLimitsOpen] = useState(false);
  const cost = price(context?.cost);
  const action = pinned ? "Hide Token Bar" : "Pin Token Bar";
  return <div ref={root} className="wkng-pulse" data-expanded={expanded}
    onPointerEnter={e => { if (!pinned && e.pointerType === "mouse") setPreview(true); }}
    onPointerLeave={() => setPreview(false)}>
    <style>{styles}</style>
    <span className="wp-edge" data-pressure={pressure(highest)} />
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
      <Group label="Limits" onOpen={() => setLimitsOpen(true)} onClose={() => setLimitsOpen(false)}
        details={<LimitCard key={[limits?.accountKey, limits?.accountEmail].join("|")} open={limitsOpen}
          hostId={hostId} provider={provider} windows={windows} limits={limits} now={now} refresh={onRefreshLimits}
          notice={typeof usage === "string" ? usage : undefined} />}>
        {!windows.length && "—"}
        {windows.slice(0, 2).map((w, i) => <span className="wp-reading" key={i} data-pressure={pressure(w.usedPercent)}>
          <span className="wp-window">{w.short}</span>
          <Meter percent={w.usedPercent} columns={13} />
          {Math.round(w.usedPercent)}%
          <span className="wp-muted">{w.reset?.short}</span>
        </span>)}
      </Group>
      <Group label="Provider" details={<>
        <Row label="Provider" value={provider.name} />
        <Row label="Model" value={model} />
        <Row label="Plan" value={limits?.planLabel ?? undefined} />
      </>}><strong>{provider.name}</strong></Group>
    </div>
  </div>;
}
