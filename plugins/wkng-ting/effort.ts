import { z } from "zod";

export const efforts = ["low", "medium", "high", "xhigh", "max"] as const;
/** How hard a ticket's implementer thinks. A ticket without one follows the Implementer reasoning setting. */
export const effort = z.enum(efforts, { error: `Unknown effort. Choose ${efforts.slice(0, -1).join(", ")} or ${efforts.at(-1)}.` });
export type Effort = z.infer<typeof effort>;

/** What a planner needs to give tickets their own effort. `setting`: the Implementer reasoning setting. */
export const effortGuidance = (setting: string) => ({
  setting, allowed: efforts,
  guidance: `Tickets are built and fixed with effort ${setting} unless they name their own. Suggest one only for a ticket that clearly needs more or less than that, such as less for a text change or more for a change to how states work. More effort costs more tokens. Show the suggested efforts with the ticket breakdown, so the user approves that choice, then pass them with --effort. Reviews have their own setting.`,
});
