// An idea on its way to a spec and tickets, grilled in one Claude Code thread:
// grilling → (/to-spec) → spec → (/to-tickets) → tickets.
import { z } from "zod";
import { skill } from "./skill-thread.ts";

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

// New idea grills with one of these.
export const grillSkill = skill.extract(["grill-me", "grill-with-docs"]);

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

/** The project's ideas still on their way to tickets, newest first: the sidebar's Drafts tab. */
export const openDrafts = (drafts: readonly Draft[], project: string): Draft[] =>
  drafts.filter((d) => d.project === project && d.stage !== "tickets").sort((a, b) => b.createdAt.localeCompare(a.createdAt));

/** The draft whose thread grilled and published GitHub spec `spec`: its Grilling log. */
export const draftForSpec = (drafts: readonly Draft[], project: string, spec: string): Draft | null =>
  drafts.find((d) => d.project === project && d.spec !== null && String(d.spec) === spec) ?? null;

export const grillingEntry = z.object({ question: z.string(), answer: z.string().nullable() });
export type GrillingEntry = z.infer<typeof grillingEntry>;

/**
 * A grilling thread's questions, each with the answer that followed it. The first user message is the
 * idea itself; the log ends at the next skill command the user sends (`/to-spec`).
 */
export function grillingLog(messages: readonly { role: "user" | "assistant"; text: string }[]): GrillingEntry[] {
  const log: GrillingEntry[] = [];
  for (const m of messages.slice(1)) {
    const last = log.at(-1);
    if (m.role === "assistant") {
      if (last && last.answer === null) last.question += `\n\n${m.text.trim()}`;
      else log.push({ question: m.text.trim(), answer: null });
    } else {
      if (m.text.trimStart().startsWith("/")) break;
      if (last && last.answer === null) last.answer = m.text.trim();
    }
  }
  return log;
}
