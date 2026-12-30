// Starting, pausing and stopping work from the page of a spec or a ticket.
import { experimental_useRpcMutation } from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";
import { MAX_PARALLEL, rpcContract } from "../rpc";
import { approve } from "./approve";
import type { Spec, Ticket } from "./page";

const pins = (tickets: Ticket[]) => tickets.map(({ id, revision }) => ({ id, revision }));

export function useWork(spec: Spec) {
  const manage = experimental_useRpcMutation({ contract: rpcContract, method: "manageSpec" });
  const run = experimental_useRpcMutation({ contract: rpcContract, method: "runTicket" });
  const reReview = experimental_useRpcMutation({ contract: rpcContract, method: "reReview" });
  const stop = experimental_useRpcMutation({ contract: rpcContract, method: "stopTicket" });
  const back = experimental_useRpcMutation({ contract: rpcContract, method: "bringBack" });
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
  const control = (action: "next" | "start" | "pause" | "stop", tickets: Ticket[]) =>
    manage.mutate({ id: spec.id, revision: spec.revision, action, limit: MAX_PARALLEL, tickets: pins(tickets) });
  // Until there is an approval page, starting is what approves the plan.
  const startTicket = async (t: Ticket) => {
    await approve(spec, [t]);
    await run.mutate({ id: t.id, revision: t.revision });
  };
  const start = (action: "next" | "start") => (tickets: Ticket[]) => attempt(async () => {
    // Ting reports a run of a spec in its planning thread. Without one, it starts tickets one by one.
    if (!spec.thread) {
      for (const t of tickets) await startTicket(t);
      return;
    }
    await approve(spec, tickets);
    await control(action, tickets);
  });
  return {
    error, busy, attempt,
    runNext: start("next"),
    runAll: start("start"),
    pause: () => attempt(() => control("pause", [])),
    stop: () => attempt(() => control("stop", [])),
    bringBack: () => attempt(() => back.mutate({ id: spec.id })),
    /** Lets a stopped final review go on, or accepts findings that were closed without a fix. */
    approveReview: () => attempt(() => approve(spec, [])),
    /** Approves the text of a ticket that waits for an answer, and that of its spec. */
    approveTicket: (t: Ticket) => attempt(() => approve(spec, [t])),
    startTicket: (t: Ticket) => attempt(() => startTicket(t)),
    /** Reviews the saved code again. Like starting, the click approves a changed ticket. */
    reviewTicket: (t: Ticket) => attempt(async () => {
      await approve(spec, [t]);
      await reReview.mutate({ project: t.project!, spec: `S-${spec.id}`, ticket: `T-${t.id}` });
    }),
    stopTicket: (t: Ticket) => attempt(() => stop.mutate({ id: t.id })),
  };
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
