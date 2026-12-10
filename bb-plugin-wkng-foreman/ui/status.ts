import type { PluginRpcResult } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../rpc";

export type Ticket = PluginRpcResult<(typeof rpcContract)["spec"]>["tickets"][number];
export type Status = Ticket["status"];

export function statusText(t: Pick<Ticket, "status" | "pr" | "blockedBy" | "note">): string {
  switch (t.status) {
    case "merged":
      return "merged";
    case "done":
      return "resolved";
    case "triage":
      return t.note ?? "needs triage";
    case "human":
      return "for a human";
    case "closed":
      return "closed";
    case "review":
      return `PR #${t.pr?.number} to review`;
    case "failed":
      return "failed review";
    case "running":
      return "running";
    case "ready":
      return "ready";
    case "waiting":
      return `waits on ${t.blockedBy}`;
    case "todo":
      return "not afk";
  }
}

export const statusTone: Record<Status, string> = {
  merged: "text-success",
  done: "text-success",
  triage: "text-warning",
  human: "text-muted-foreground",
  closed: "text-muted-foreground",
  review: "text-warning",
  failed: "text-destructive",
  running: "text-foreground",
  ready: "text-muted-foreground",
  waiting: "text-muted-foreground",
  todo: "text-muted-foreground",
};

export const statusDot: Record<Status, string> = {
  merged: "bg-success",
  done: "bg-success",
  triage: "bg-warning",
  human: "border-[1.5px] border-muted-foreground",
  closed: "bg-muted-foreground",
  review: "bg-warning",
  failed: "bg-destructive",
  running: "border-[1.5px] border-foreground",
  ready: "border-[1.5px] border-muted-foreground",
  waiting: "border-[1.5px] border-dashed border-muted-foreground",
  todo: "border-[1.5px] border-dashed border-muted-foreground",
};

export type Group = { id: "needs-you" | "running" | "next" | "done"; title: string; tickets: Ticket[] };

/** Tickets grouped by what you can do about them; order within a group follows the spec. */
export function groupTickets(tickets: readonly Ticket[]): Group[] {
  const pick = (...s: Status[]) => tickets.filter((t) => s.includes(t.status));
  return [
    { id: "needs-you" as const, title: "Needs you", tickets: pick("review", "failed", "triage") },
    { id: "running" as const, title: "Running", tickets: pick("running") },
    { id: "next" as const, title: "Up next · in order", tickets: pick("ready", "waiting", "human", "todo") },
    { id: "done" as const, title: "Done", tickets: pick("merged", "done", "closed") },
  ].filter((g) => g.tickets.length > 0);
}
