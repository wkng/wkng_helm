// A markdown tracker's board with Ting's runs applied. Ting writes nothing to a markdown
// ticket during a run, so its file reads ready while a run is queued, running, failed, or has a PR open;
// every read of the board goes through here so the page, its counts and the server's checks agree.
import { countTickets, type Board, type PrSize, type PullRequest, type TicketStatus } from "./board.ts";
import type { RunRecord } from "./run-record.ts";

/**
 * A markdown ticket's last run: `active` when it is queued or running in this plugin (not cut off by a reload);
 * `branch` the implementer's worktree branch, once it had one; `resolved` when a human marked a failed run resolved.
 */
export type TicketRun = { spec: string; ticket: string; active: boolean; outcome: RunRecord["outcome"]; branch: string | null; resolved: boolean };

/** A PR on the tracker's code repository; `size` as the GitHub board reports an open PR's. */
export type PullLookup = (number: number) => Promise<{ pr: PullRequest; size: PrSize }>;
/** The PR on the tracker's code repository whose head is `branch`, or null when there is none. */
export type HeadPullLookup = (branch: string) => Promise<{ pr: PullRequest; size: PrSize } | null>;

type Applied = { status: TicketStatus; pr: PullRequest | null; prSize: PrSize | null };

const isClosed = (s: TicketStatus) => s === "done" || s === "closed";

/**
 * `board` with each `ready` ticket's run applied: an active run → running, a passed one by its PR: open →
 * review, merged → done, closed unmerged → ready (it can run again). A failed one by a PR from its branch (a
 * human may finish the work there): merged → done, open → review, else failed; marked resolved → done. `pulls` is null when the
 * tracker names no code repository; a passed run's ticket then stays ready (Implement says why), a failed
 * one failed. `runs` and each PR are read once per board.
 */
export function withRuns(board: Board, runs: () => Promise<readonly TicketRun[]>, pulls: { byNumber: PullLookup; byHead: HeadPullLookup } | null): Board {
  let all: Promise<readonly TicketRun[]> | null = null;
  const runsOnce = () => (all ??= runs());
  const once = <K, V>(lookup: (key: K) => Promise<V>) => {
    const seen = new Map<K, Promise<V>>();
    return (key: K) => {
      let p = seen.get(key);
      if (!p) seen.set(key, (p = lookup(key)));
      return p;
    };
  };
  const byNumber = pulls && once(pulls.byNumber);
  const byHead = pulls && once(pulls.byHead);

  /** What the ticket's run changes, or null when it changes nothing. */
  async function apply(spec: string, t: { id: string; status: TicketStatus }): Promise<Applied | null> {
    if (t.status !== "ready") return null;
    const run = (await runsOnce()).find((r) => r.spec === spec && r.ticket === t.id);
    if (!run) return null;
    if (run.active) return { status: "running", pr: null, prSize: null };
    if (run.outcome?.kind === "fail") {
      if (run.resolved) return { status: "done", pr: null, prSize: null };
      const head = run.branch && byHead ? await byHead(run.branch) : null;
      if (head?.pr.state === "merged") return { status: "done", pr: head.pr, prSize: null };
      if (head?.pr.state === "open") return { status: "review", pr: head.pr, prSize: head.size };
      return { status: "failed", pr: null, prSize: null };
    }
    if (run.outcome?.kind !== "pass" || !byNumber) return null;
    const { pr, size } = await byNumber(run.outcome.pr);
    if (pr.state === "open") return { status: "review", pr, prSize: size };
    return { status: pr.state === "merged" ? "done" : "ready", pr, prSize: null };
  }

  async function getSpec(id: string) {
    const s = await board.getSpec(id);
    return { ...s, tickets: await Promise.all(s.tickets.map(async (t) => ({ ...t, ...(await apply(id, t)) }))) };
  }

  return {
    search: (query) => board.search(query),

    async listSpecs() {
      const [specs, known] = await Promise.all([board.listSpecs(), runsOnce()]);
      const withRun = new Set(known.map((r) => r.spec));
      // Only an open spec with a run can count differently; it is read again with its tickets.
      return Promise.all(
        specs.map(async (s) => {
          if (s.state !== "open" || !withRun.has(s.id)) return s;
          const { tickets } = await getSpec(s.id);
          return { ...s, completed: tickets.filter((t) => isClosed(t.status)).length, ...countTickets(tickets) };
        }),
      );
    },

    getSpec,

    async getTicket(spec, id) {
      const t = await board.getTicket(spec, id);
      const applied = await apply(spec, t);
      if (!applied) return t;
      return { ...t, status: applied.status, pr: applied.pr, state: isClosed(applied.status) ? "closed" : t.state };
    },
  };
}
