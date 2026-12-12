import { memo } from "react";
import { dots } from "./readings";

export const Meter = memo(function Meter({ percent, columns, running = false }: {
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

export function Row({ label, value }: { label: string; value?: string | number }) {
  return <div className="wp-row"><span>{label}</span><span>{value?.toLocaleString() ?? "—"}</span></div>;
}
