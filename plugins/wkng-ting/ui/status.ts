import type { PluginRpcResult } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../rpc";
import { isActive, type Run } from "./run.ts";

export type Ticket = PluginRpcResult<(typeof rpcContract)["spec"]>["tickets"][number];
export type Status = Ticket["status"];

/** Markdown planning needs a live spec thread. GitHub issues use a new thread. */
export function canPlan(item: { location: { kind: "github" | "local" | "ting" }; specThreadId?: string }) {
  return item.location.kind === "github" || !!item.specThreadId;
}

export function statusText(t: Pick<Ticket, "status" | "pr" | "waitsOn" | "note">): string {
  switch (t.status) {
    case "merged":
      return "merged";
    case "done":
      return t.pr?.state === "open" && t.note ? t.note : "resolved";
    case "closed":
      return "closed";
    case "review":
      return t.note ?? (!t.pr ? "in review" : `PR #${t.pr?.number} to review`);
    case "failed":
      return "run interrupted";
    case "triage":
      return t.note ?? "needs triage";
    case "running":
      return t.note ?? "running";
    case "ready":
      return "ready";
    case "waiting":
      return t.waitsOn.length ? `waits on ${t.waitsOn.join(", ")}` : "waiting";
    case "human":
      return "for a human";
    case "todo":
      return t.note ?? "not afk";
  }
}

/** Colour of a ticket's status text (design B1). */
export const statusTone: Record<Status, string> = {
  merged: "text-success",
  done: "text-success",
  closed: "text-muted-foreground",
  review: "text-warning",
  failed: "text-destructive",
  triage: "text-warning",
  running: "text-[var(--ting-accent,var(--muted-foreground))]",
  ready: "text-muted-foreground",
  waiting: "text-subtle-foreground",
  human: "text-muted-foreground",
  todo: "text-subtle-foreground",
};

/** Tickets that only wait (blocked or not yet picked up) read dimmer, as in the design. */
export const isQuiet = (s: Status) => s === "waiting" || s === "todo";

export type Group = { id: "needs-you" | "running" | "next" | "done"; title: string; tickets: Ticket[] };

/** Tickets grouped by what you can do about them; order within a group follows the spec. */
export function groupTickets(tickets: readonly Ticket[]): Group[] {
  const pick = (...s: Status[]) => tickets.filter((t) => s.includes(t.status));
  return [
    { id: "needs-you" as const, title: "Needs you", tickets: pick("review", "failed", "triage") },
    { id: "running" as const, title: "Running", tickets: pick("running") },
    { id: "next" as const, title: "Up next", tickets: pick("ready", "waiting", "human", "todo") },
    { id: "done" as const, title: "Done", tickets: pick("merged", "done", "closed") },
  ].filter((g) => g.tickets.length > 0);
}

/** "2h ago" from an ISO time. */
export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  const units: [number, string][] = [
    [60 * 60 * 24 * 365, "y"],
    [60 * 60 * 24 * 30, "mo"],
    [60 * 60 * 24, "d"],
    [60 * 60, "h"],
    [60, "m"],
  ];
  const [size, unit] = units.find(([size]) => s >= size)!;
  return `${Math.floor(s / size)}${unit} ago`;
}

/** Ready tickets Ting isn't running or queueing yet: what "Implement remaining N" queues. */
export function implementable(tickets: readonly Ticket[], runs: ReadonlyMap<string, Run>): string[] {
  return tickets.filter((t) => t.status === "ready" && !isActive(runs.get(t.id))).map((t) => t.id);
}

/** Past this many files a change asks to be split (design B1: "106 files · too big, split?"). */
export const TOO_MANY_FILES = 50;

export type ChangeNote = { files: number; additions: number | null; deletions: number | null; tooBig: boolean };

/** How big a Needs-you ticket's change is: its open PR's size, or for a failed run the files its last review saw. */
export function changeNote(t: Pick<Ticket, "status" | "prSize">, run: Run | undefined): ChangeNote | null {
  const note = (files: number, additions: number | null, deletions: number | null) => ({ files, additions, deletions, tooBig: files > TOO_MANY_FILES });
  if (t.status === "review") return t.prSize ? note(t.prSize.files, t.prSize.additions, t.prSize.deletions) : null;
  if (t.status === "failed") {
    const last = run?.rounds.at(-1);
    return last ? note(last.files, null, null) : null;
  }
  return null;
}
