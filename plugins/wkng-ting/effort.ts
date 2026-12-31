import { z } from "zod";
import type { ModelChoice } from "./model-choice.ts";
import type { RunRecord } from "./run-record.ts";

export const efforts = ["low", "medium", "high", "xhigh", "max"] as const;
/** How hard a ticket's implementer thinks. A ticket without one follows the Implementer reasoning setting. */
export const effort = z.enum(efforts, { error: `Unknown effort. Choose ${efforts.slice(0, -1).join(", ")} or ${efforts.at(-1)}.` });
export type Effort = z.infer<typeof effort>;

/**
 * How hard a ticket's builder thinks next, and what decides it. `run`: the work of a builder that already exists. It keeps its
 * model, so an effort chosen for another model is not for it.
 */
export function builderEffort(own: string | null, chosen: ModelChoice | null, setting: ModelChoice, run?: Pick<RunRecord, "effort" | "implementer">) {
  if (own) return { effort: own, from: "ticket" as const };
  const now = chosen ?? setting, before = run?.implementer?.startedWith;
  const sameModel = before ? before.model === now.model && before.providerId === now.providerId : !run || !chosen;
  return sameModel ? { effort: now.reasoningLevel, from: chosen ? "spec" as const : "setting" as const }
    : { effort: run?.effort ?? before?.reasoningLevel ?? setting.reasoningLevel, from: "builder" as const };
}

/** What a planner needs to give tickets their own effort. `setting`: the Implementer reasoning setting. */
export const effortGuidance = (setting: string) => ({
  setting, allowed: efforts,
  guidance: `Tickets are built and fixed with effort ${setting} unless they name their own. Suggest one only for a ticket that clearly needs more or less than that, such as less for a text change or more for a change to how states work. More effort costs more tokens. Show the suggested efforts with the ticket breakdown, so the user approves that choice, then pass them with --effort. Reviews have their own setting.`,
});
