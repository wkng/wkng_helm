import { memo, useEffect, useState } from "react";

// Dots fill each column upward, then move right.
const x = (i: number) => 2 + Math.floor(i / 3) * 3;
const y = (i: number) => 8.5 - i % 3 * 3;

function Dots({ from, to, className }: { from: number; to: number; className: string }) {
  if (to <= from) return null;
  // Each dot is a round line cap, so a whole run of them is one element.
  const path = Array.from({ length: to - from }, (_, i) => `M${x(from + i)} ${y(from + i)}h.01`).join("");
  return <path d={path} className={className} />;
}

const takeTime = 450;

// Remember which dots were just filled until their animation is over, so a
// closed card does not play it late.
function useTaken(filled: number) {
  const [last, setLast] = useState(filled);
  const [from, setFrom] = useState<number | null>(null);
  if (last !== filled) {
    setLast(filled);
    setFrom(filled > last ? last : null);
  }
  const step = from === null ? 0 : Math.min(60, 300 / (filled - from));
  useEffect(() => {
    if (from === null) return;
    const timer = setTimeout(() => setFrom(null), takeTime + step * (filled - from));
    return () => clearTimeout(timer);
  }, [from, filled]);
  return { from, step };
}

export const Meter = memo(function Meter({ filled, setup = 0, reserved = 0, columns, running = false }: {
  filled: number; setup?: number; reserved?: number; columns: number; running?: boolean;
}) {
  const all = columns * 3;
  const { from, step } = useTaken(filled);
  return <svg aria-hidden="true" width={all + 1} height="11" viewBox={`0 0 ${all + 1} 11`} className="wp-meter">
    <Dots from={filled} to={all - reserved} className="free" />
    <Dots from={all - reserved} to={all} className="reserved" />
    <Dots from={0} to={setup} className="setup" />
    <Dots from={setup} to={filled} className="used" />
    {from !== null ? Array.from({ length: filled - from }, (_, i) =>
      <circle key={from + i} cx={x(from + i)} cy={y(from + i)} r=".85"
        className={from + i === filled - 1 ? "take last" : "take"}
        style={{ animationDuration: takeTime + "ms", animationDelay: i * step + "ms" }} />) :
      filled > 0 && <circle cx={x(filled - 1)} cy={y(filled - 1)} r="1.1" className={running ? "lead pulse" : "lead"} />}
  </svg>;
});

export function Row({ label, value }: { label: string; value?: string | number }) {
  return <div className="wp-row"><span>{label}</span><span>{value?.toLocaleString() ?? "—"}</span></div>;
}
