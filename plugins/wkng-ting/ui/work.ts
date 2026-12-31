// Starting, pausing and stopping work from the page of a spec or a ticket.
import { experimental_useRpcMutation } from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";
import { MAX_PARALLEL, rpcContract, type Moved } from "../rpc";
import { standing, type Column } from "../states";
import type { CommentChoices } from "../backlog-service";
import { approve, fixComments, requestChanges } from "./approve";
import { goesOnWith, type Spec, type Ticket } from "./page";
import type { Refusal } from "./Steps";

const pins = (tickets: Ticket[]) => tickets.map(({ id, revision }) => ({ id, revision }));

export function useWork(spec: Spec) {
  const manage = experimental_useRpcMutation({ contract: rpcContract, method: "manageSpec" });
  const runAnyway = experimental_useRpcMutation({ contract: rpcContract, method: "runTicketAnyway" });
  const run = experimental_useRpcMutation({ contract: rpcContract, method: "runTicket" });
  const reReview = experimental_useRpcMutation({ contract: rpcContract, method: "reReview" });
  const move = experimental_useRpcMutation({ contract: rpcContract, method: "moveTicket" });
  const back = experimental_useRpcMutation({ contract: rpcContract, method: "bringBack" });
  const drop = experimental_useRpcMutation({ contract: rpcContract, method: "dropBacklogSpec" });
  const accept = experimental_useRpcMutation({ contract: rpcContract, method: "acceptSuggestion" });
  const decline = experimental_useRpcMutation({ contract: rpcContract, method: "declineSuggestion" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function attempt(work: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }
  const control = (action: "next" | "start" | "continue" | "pause" | "stop", tickets: Ticket[]) =>
    manage.mutate({ id: spec.id, revision: spec.revision, action, limit: MAX_PARALLEL, tickets: pins(tickets) });
  const startTicket = (t: Ticket) => run.mutate({ id: t.id, revision: t.revision });
  const startTicketAnyway = (t: Ticket) => runAnyway.mutate({ id: t.id, revision: t.revision });
  /** Approves the spec's text and these tickets. Only a run that was already going, and stood still for this, goes on. */
  const approveTickets = async (ids: number[]) => {
    const left = goesOnWith(spec, ids);
    await approve(spec, spec.tickets.filter(t => ids.includes(t.id)));
    if (left.length) await control("start", left);
  };
  const start = (action: "next" | "start") => (tickets: Ticket[]) => attempt(async () => {
    // Ting reports a run of a spec in its planning thread. Without one, it starts tickets one by one.
    if (!spec.thread) {
      for (const t of tickets) await startTicket(t);
      return;
    }
    await control(action, tickets);
  });
  /** The same, when the user chose to with few tokens left. */
  const startAnyway = (action: "next" | "start") => (tickets: Ticket[]) => attempt(async () => {
    if (!spec.thread) {
      for (const t of tickets) await startTicketAnyway(t);
      return;
    }
    await control(action, tickets);
    await control("continue", []);
  });
  return {
    error, busy, attempt,
    runNext: start("next"),
    runAll: start("start"),
    runNextAnyway: startAnyway("next"),
    runAllAnyway: startAnyway("start"),
    /** Lets a run that waits for tokens go on. */
    goOnAnyway: () => attempt(() => control("continue", [])),
    pause: () => attempt(() => control("pause", [])),
    stop: () => attempt(() => control("stop", [])),
    drop: () => attempt(() => drop.mutate({ id: spec.id })),
    /** `open` gets the new spec. */
    acceptSuggestion: (open: (spec: number) => void) => attempt(async () => open(await accept.mutate({ id: spec.id }))),
    declineSuggestion: () => attempt(() => decline.mutate({ id: spec.id })),
    bringBack: () => attempt(() => back.mutate({ id: spec.id })),
    /** Lets a stopped final review go on, or accepts findings that were closed without a fix. */
    approveReview: () => attempt(() => approve(spec, [])),
    approve: (ids: number[]) => attempt(() => approveTickets(ids)),
    requestChanges: (t: Ticket, note: string, sent: () => void) => attempt(async () => {
      await requestChanges({ id: t.id, revision: t.revision, note });
      sent();
    }),
    fixComments: (input: CommentChoices) => attempt(() => fixComments(input)),
    startTicket: (t: Ticket) => attempt(() => startTicket(t)),
    startTicketAnyway: (t: Ticket) => attempt(() => startTicketAnyway(t)),
    /** Reviews the saved code again. */
    reviewTicket: (t: Ticket) => attempt(() => reReview.mutate({ project: t.project!, spec: `S-${spec.id}`, ticket: `T-${t.id}` })),
    /** Dragging a card and the buttons on a ticket's page both do this. `then` gets the server's answer. */
    move: (t: Ticket, to: Column, then: (moved: Moved) => void) => attempt(async () => then(await move.mutate({ id: t.id, revision: t.revision, from: t.state.column, to }))),
  };
}

/** Why the last move was refused. Once that is out of date it is gone for good, also when everything is as it was again. */
export function useRefusal(spec: Spec) {
  const [last, setRefusal] = useState<Refusal | null>(null);
  const t = spec.tickets.find(t => t.id === last?.ticket);
  const refusal = t && standing(spec, t) === last?.seen ? last : null;
  // Not yet when it never matched: the page can be about to read what the server saw.
  useEffect(() => refusal ? () => setRefusal(now => now === refusal ? null : now) : undefined, [refusal]);
  return [refusal, setRefusal] as const;
}

/** The time, for lines that say how long something has been going on. */
export function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
