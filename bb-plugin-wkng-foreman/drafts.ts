// An idea on its way to a spec and tickets, in one Claude Code thread. New idea threads start grilling;
// any thread joins at /to-spec. The row under the thread's header shows spec → tickets → build.
import { z } from "zod";
import type { TicketRow } from "./board.ts";
import { skill } from "./skill-thread.ts";

/** Where the draft is; `running` says whether that stage's command is at work. Grilling comes before the row's stages. */
export const draftStage = z.enum(["grilling", "spec", "tickets", "build"]);

// Records saved before the row had a build stage.
const OLD_STAGES: Record<string, { stage: z.infer<typeof draftStage>; running: boolean }> = {
  grilling: { stage: "grilling", running: false },
  "writing-spec": { stage: "spec", running: true },
  spec: { stage: "tickets", running: false },
  "writing-tickets": { stage: "tickets", running: true },
  tickets: { stage: "build", running: false },
};
const upgrade = (raw: unknown) =>
  raw && typeof raw === "object" && !("running" in raw) && "stage" in raw && typeof raw.stage === "string" && raw.stage in OLD_STAGES
    ? { ...raw, ...OLD_STAGES[raw.stage] }
    : raw;

export const draft = z.preprocess(
  upgrade,
  z.object({
    threadId: z.string(),
    project: z.string(),
    idea: z.string(),
    createdAt: z.string(),
    stage: draftStage,
    running: z.boolean(),
    spec: z.number().nullable(),
    tickets: z.array(z.number()),
  }),
);
export type Draft = z.infer<typeof draft>;

type Start = Pick<Draft, "threadId" | "project" | "idea">;

export function startDraft(d: Start, at: string): Draft {
  return { ...d, createdAt: at, stage: "grilling", running: false, spec: null, tickets: [] };
}

const TO_SPEC = /^\/(?:[\w-]+:)?to-spec(?:\s|$)/;
const TO_TICKETS = /^\/(?:[\w-]+:)?to-tickets(?:\s+#(\d+)\b)?/;

/**
 * The thread's draft after a message was dispatched to it: `/to-spec` or `/to-tickets` as the
 * message's first text starts or advances it; anything else leaves it as it was. Idempotent, since
 * core re-runs dispatch on every retry.
 */
export function afterDispatch(d: Draft | null, blocks: readonly { type: string; text?: string }[], start: Start, at: string): Draft | null {
  const first = blocks.find((b) => b.type === "text")?.text?.trimStart() ?? "";
  const fresh = d ?? startDraft(start, at);
  if (TO_SPEC.test(first)) {
    return fresh.stage === "grilling" ? { ...fresh, stage: "spec", running: true } : d;
  }
  const tickets = TO_TICKETS.exec(first);
  if (tickets) {
    const spec = tickets[1] ? Number(tickets[1]) : fresh.spec;
    if (spec === null || fresh.stage === "build") return d;
    const next: Draft = { ...fresh, stage: "tickets", running: true, spec };
    return d && next.stage === d.stage && next.running === d.running && next.spec === d.spec ? d : next;
  }
  return d;
}

// New idea grills with one of these.
export const grillSkill = skill.extract(["grill-me", "grill-with-docs"]);

// Without this the closing-line request reads as leave to publish without asking.
const KEEP_CHECKS = "Follow the skill's steps, including any where it checks with me first.";

// The skill's own output is free text, so each step asks for one closing line the plugin can read.
export function writeSpec(d: Draft): { draft: Draft; prompt: string } {
  if (d.stage !== "grilling") throw new Error("The spec is already being written or done");
  return {
    draft: { ...d, stage: "spec", running: true },
    prompt: `/to-spec\n\n${KEEP_CHECKS} Only in the reply where the spec issue is published, end with one line: SPEC: #<number>`,
  };
}

export function makeTickets(d: Draft): { draft: Draft; prompt: string } {
  if (d.stage !== "tickets" || d.running || d.spec === null) throw new Error("write the spec first");
  return {
    draft: { ...d, running: true },
    prompt: `/to-tickets #${d.spec}\n\nMake each ticket a sub-issue of #${d.spec}. ${KEEP_CHECKS} Only in the reply where the tickets are published, end with one line: TICKETS: #<number>, #<number>, …`,
  };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The draft after its thread went idle with `text` as the last reply; unchanged until the step's line shows.
 * A typed `/to-spec` asks for no SPEC line, so a link to an issue in the tracker's `repository` also counts.
 */
export function afterIdle(d: Draft, text: string, repository: string | null): Draft {
  if (d.stage === "spec" && d.running) {
    const line = /^SPEC:\s*#(\d+)\s*$/m.exec(text)?.[1];
    const link = repository ? [...text.matchAll(new RegExp(`github\\.com/${escape(repository)}/issues/(\\d+)`, "gi"))].at(-1)?.[1] : undefined;
    const spec = line ?? link;
    return spec ? { ...d, stage: "tickets", running: false, spec: Number(spec) } : d;
  }
  if (d.stage === "tickets" && d.running) {
    const line = /^TICKETS:\s*(.+)$/m.exec(text)?.[1];
    return withTickets(d, line ? [...line.matchAll(/#(\d+)/g)].map((m) => Number(m[1])) : []);
  }
  return d;
}

/** A running Tickets stage moves to Build once its tickets exist. */
export function withTickets(d: Draft, tickets: readonly number[]): Draft {
  return d.stage === "tickets" && d.running && tickets.length ? { ...d, stage: "build", running: false, tickets: [...tickets] } : d;
}

/** The row's Build stage: "N running · M of K merged" over the spec's tickets on the board; done once all are merged. */
export function buildSummary(tickets: readonly Pick<TicketRow, "status">[]) {
  const running = tickets.filter((t) => t.status === "running").length;
  const merged = tickets.filter((t) => t.status === "merged" || t.status === "done").length;
  return { running, merged, total: tickets.length, done: tickets.length > 0 && merged === tickets.length };
}

/** The project's ideas still on their way to tickets, newest first: the sidebar's Drafts tab. */
export const openDrafts = (drafts: readonly Draft[], project: string): Draft[] =>
  drafts.filter((d) => d.project === project && d.stage !== "build").sort((a, b) => b.createdAt.localeCompare(a.createdAt));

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
