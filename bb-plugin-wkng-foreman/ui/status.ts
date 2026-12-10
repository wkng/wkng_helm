import type { PluginRpcResult } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../rpc";

export type Ticket = PluginRpcResult<(typeof rpcContract)["spec"]>["tickets"][number];
export type Status = Ticket["status"];

export function statusText(t: Pick<Ticket, "status" | "pr" | "waitsOn" | "note">): string {
  switch (t.status) {
    case "merged":
      return "merged";
    case "done":
      return "resolved";
    case "closed":
      return "closed";
    case "review":
      return `PR #${t.pr?.number} to review`;
    case "failed":
      return "failed review";
    case "triage":
      return t.note ?? "needs triage";
    case "running":
      return "running";
    case "ready":
      return "ready";
    case "waiting":
      return t.waitsOn.length ? `waits on ${t.waitsOn.join(", ")}` : "waiting";
    case "human":
      return "for a human";
    case "todo":
      return "not afk";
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
  running: "text-muted-foreground",
  ready: "text-muted-foreground",
  waiting: "text-muted-foreground/70",
  human: "text-muted-foreground",
  todo: "text-muted-foreground/70",
};

/** The 7px square status mark in front of a ticket (design B1). */
export const statusDot: Record<Status, string> = {
  merged: "bg-success",
  done: "bg-success",
  closed: "bg-muted-foreground",
  review: "bg-success",
  failed: "bg-destructive",
  triage: "bg-warning",
  running: "border-[1.5px] border-foreground/75",
  ready: "border-[1.5px] border-muted-foreground",
  waiting: "border-[1.5px] border-dashed border-muted-foreground/60",
  human: "border-[1.5px] border-muted-foreground",
  todo: "border-[1.5px] border-dashed border-muted-foreground/60",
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
    { id: "next" as const, title: "Up next · in order", tickets: pick("ready", "waiting", "human", "todo") },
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
