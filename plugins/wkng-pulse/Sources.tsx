import type { Activity } from "./breakdown";
import { contextSources, type Snapshot } from "./readings";

function Line({ name, value }: { name: string; value: string }) {
  return <span className="wp-source"><span>{name}</span><span>{value}</span></span>;
}

export function SnapshotDetails({ snapshot }: { snapshot?: Snapshot }) {
  if (!snapshot?.categories.length) {
    return <footer>Skill and MCP context totals unavailable. See Usage for recorded calls.</footer>;
  }
  const count = (n: number) => (snapshot.estimated ? "~" : "") + n.toLocaleString();
  const sources = contextSources(snapshot);
  const featured = new Set(sources.flatMap(s => s.categories));
  function categoryRow(id: string, label: string, value: string, entries: Snapshot["categories"][number]["entries"]) {
    const line = <Line name={label} value={value} />;
    if (!entries.length) return <div key={id}>{line}</div>;
    return <details key={id}>
      <summary>{line}</summary>
      {[...entries].sort((a, b) => b.tokens - a.tokens).map(entry =>
        <Line key={entry.id} name={entry.label} value={count(entry.tokens)} />)}
    </details>;
  }
  return <section className="wp-sources">
    <strong>Context by source</strong>
    <p>{snapshot.estimated ? "Estimated" : "Reported"} · {new Date(snapshot.capturedAt).toLocaleString()}</p>
    {sources.map(({ label, tokens, percent, categories, deferred }) => {
      const share = percent === null ? "" : " · " + (percent > 0 && percent < 0.1 ? "<0.1" : percent.toFixed(1)) + "%";
      const value = tokens === null ? (deferred ? "Deferred only" : "Not reported") : count(tokens) + " tokens" + share;
      return categoryRow(label, label, value, categories.flatMap(c => c.entries));
    })}
    {(["used", "deferred", "reserved"] as const).map(kind => {
      const categories = snapshot.categories.filter(c => c.kind === kind && !featured.has(c)).sort((a, b) => b.tokens - a.tokens);
      if (!categories.length) return null;
      return <div key={kind}>
        {kind !== "used" && <p>{kind === "deferred" ? "Deferred · outside used context" : "Reserved"}</p>}
        {categories.map(c => categoryRow(c.id, c.label, count(c.tokens), c.entries))}
      </div>;
    })}
    <p>Percentages use the snapshot’s used tokens. Deferred tools are excluded. See Usage for calls.</p>
  </section>;
}

export function Sources({ activity }: { activity?: Activity | "error" }) {
  if (!activity) return <footer>Reading tool activity…</footer>;
  if (activity === "error") return <footer>Tool activity unavailable. Reopen to retry.</footer>;
  return <section className="wp-sources">
    <strong>Recorded tool activity</strong>
    <p>{activity.partial ? "Latest 300 completed items" : "This thread"} · Calls and estimated result tokens</p>
    {activity.groups.map(({ label, sources }) => {
      const calls = sources.reduce((sum, s) => sum + s.calls, 0);
      const tokens = sources.reduce((sum, s) => sum + s.tokens, 0);
      const missing = sources.reduce((sum, s) => sum + s.missing, 0);
      function value(n: number, amount: number, unknown: number) {
        return n + (n === 1 ? " call" : " calls") + (amount ? " · ~" + amount.toLocaleString() : "") + (unknown ? "*" : "");
      }
      return <details key={label}>
        <summary><Line name={label} value={value(calls, tokens, missing)} /></summary>
        {sources.map(s => <Line key={s.label} name={s.label} value={value(s.calls, s.tokens, s.missing)} />)}
      </details>;
    })}
    {!activity.groups.length && <p>No recorded tool calls or skill reads.</p>}
    <p>~1 token per 4 characters of saved result text. Excludes images and repeated input. These estimates do not add up to billed usage.</p>
    {activity.groups.some(g => g.sources.some(s => s.missing)) ?
      <p>* Some results lack separate text. Only their calls are counted.</p> : null}
  </section>;
}
