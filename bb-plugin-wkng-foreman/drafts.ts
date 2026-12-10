// An idea on its way to a spec and tickets, grilled in one Claude Code thread:
// grilling → (/to-spec) → spec → (/to-tickets) → tickets.
import { z } from "zod";

export const draftStage = z.enum(["grilling", "writing-spec", "spec", "writing-tickets", "tickets"]);
export const draft = z.object({
  threadId: z.string(),
  project: z.string(),
  idea: z.string(),
  createdAt: z.string(),
  stage: draftStage,
  spec: z.number().nullable(),
  tickets: z.array(z.number()),
});
export type Draft = z.infer<typeof draft>;

export function startDraft(d: Pick<Draft, "threadId" | "project" | "idea">, at: string): Draft {
  return { ...d, createdAt: at, stage: "grilling", spec: null, tickets: [] };
}

// grill-me is the repo's own skill; grill-with-docs comes from the mattpocock-skills plugin
// and also writes the glossary and ADRs as decisions land.
export const grillSkill = z.enum(["grill-me", "grill-with-docs"]);
export type GrillSkill = z.infer<typeof grillSkill>;
const GRILL_COMMAND: Record<GrillSkill, string> = { "grill-me": "/grill-me", "grill-with-docs": "/mattpocock-skills:grill-with-docs" };

export function grillPrompt(skill: GrillSkill, idea: string): string {
  return `${GRILL_COMMAND[skill]} ${idea}`;
}

// Without this the closing-line request reads as leave to publish without asking.
const KEEP_CHECKS = "Follow the skill's steps, including any where it checks with me first.";

// The skill's own output is free text, so each step asks for one closing line the plugin can read.
export function writeSpec(d: Draft): { draft: Draft; prompt: string } {
  if (d.stage !== "grilling") throw new Error("The spec is already being written or done");
  return {
    draft: { ...d, stage: "writing-spec" },
    prompt: `/to-spec\n\n${KEEP_CHECKS} Only in the reply where the spec issue is published, end with one line: SPEC: #<number>`,
  };
}

export function makeTickets(d: Draft): { draft: Draft; prompt: string } {
  if (d.stage !== "spec" || d.spec === null) throw new Error("write the spec first");
  return {
    draft: { ...d, stage: "writing-tickets" },
    prompt: `/to-tickets #${d.spec}\n\nMake each ticket a sub-issue of #${d.spec}. ${KEEP_CHECKS} Only in the reply where the tickets are published, end with one line: TICKETS: #<number>, #<number>, …`,
  };
}

/** The draft after its thread went idle with `text` as the last reply; unchanged until the step's line shows. */
export function afterIdle(d: Draft, text: string): Draft {
  if (d.stage === "writing-spec") {
    const m = /^SPEC:\s*#(\d+)\s*$/m.exec(text);
    return m ? { ...d, stage: "spec", spec: Number(m[1]) } : d;
  }
  if (d.stage === "writing-tickets") {
    const line = /^TICKETS:\s*(.+)$/m.exec(text)?.[1];
    const nums = line ? [...line.matchAll(/#(\d+)/g)].map((m) => Number(m[1])) : [];
    return nums.length ? { ...d, stage: "tickets", tickets: nums } : d;
  }
  return d;
}
