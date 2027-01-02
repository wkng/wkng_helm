// An idea on its way to a spec and tickets, in one Claude Code thread. New idea threads start grilling;
// any thread joins at /to-spec. The row under the thread's header shows spec → tickets → build.
import { z } from "zod";
import type { TicketRow } from "./board.ts";
import { skill, command, shellGuidance } from "./skill-thread.ts";

/**
 * Where the draft is; `running` says whether that stage's command is at work. Grilling comes before the row's stages.
 * `typedAt` is when a typed `/to-spec` or `/to-tickets` started the running stage; null when the plugin's own step
 * sent it, which asks for a closing line instead.
 */
const draftStage = z.enum(["grilling", "spec", "tickets", "build"]);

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
    ? { ...raw, ...OLD_STAGES[raw.stage], typedAt: null }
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
    typedAt: z.string().nullable(),
    spec: z.number().nullable(),
    tickets: z.array(z.number()),
    markdown: z.object({
      directory: z.string(),
      slug: z.string(),
      baseCommit: z.string(),
      published: z.string().nullable(),
      error: z.string().nullable(),
    }).optional(),
  }),
);
export type Draft = z.infer<typeof draft>;

type Start = Pick<Draft, "threadId" | "project" | "idea">;

export function startDraft(d: Start, at: string): Draft {
  return { ...d, createdAt: at, stage: "grilling", running: false, typedAt: null, spec: null, tickets: [] };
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
  const typedAt = first.includes(SPEC_LINE) || first.includes(TICKETS_LINE) ? null : at;
  if (TO_SPEC.test(first)) {
    return fresh.stage === "grilling" ? { ...fresh, stage: "spec", running: true, typedAt } : d;
  }
  const tickets = TO_TICKETS.exec(first);
  if (tickets) {
    const spec = tickets[1] ? Number(tickets[1]) : fresh.spec;
    if (spec === null || fresh.stage === "build") return d;
    const next: Draft = { ...fresh, stage: "tickets", running: true, typedAt, spec };
    return d && next.stage === d.stage && next.running === d.running && next.spec === d.spec ? d : next;
  }
  return d;
}

// New idea grills with one of these.
export const grillSkill = skill.extract(["grill-me", "grill-with-docs"]);

// Without this the closing-line request reads as leave to publish without asking.
const KEEP_CHECKS = shellGuidance + " Follow the skill's steps, including any where it checks with me first.";

// The skill's own output is free text, so each step asks for one closing line the plugin can read.
const SPEC_LINE = "SPEC: #<number>";
const TICKETS_LINE = "TICKETS: #<number>";

export function writeSpec(d: Draft, invoke = command("to-spec")): { draft: Draft; prompt: string } {
  if (d.stage !== "grilling") throw new Error("The spec is already being written or done");
  return {
    draft: { ...d, stage: "spec", running: true, typedAt: null },
    prompt: `${invoke}\n\n${KEEP_CHECKS} Only in the reply where the spec issue is published, end with one line: ${SPEC_LINE}`,
  };
}

export function makeTickets(d: Draft, invoke = command("to-tickets")): { draft: Draft; prompt: string } {
  if (d.stage !== "tickets" || d.running || d.spec === null) throw new Error("write the spec first");
  return {
    draft: { ...d, running: true, typedAt: null },
    prompt: `${invoke} #${d.spec}\n\nMake each ticket a sub-issue of #${d.spec}. ${KEEP_CHECKS} Only in the reply where the tickets are published, end with one line: ${TICKETS_LINE}, #<number>, …`,
  };
}

/** The draft after its thread went idle with `text` as the last reply; unchanged until the step's closing line shows. */
export function afterIdle(d: Draft, text: string): Draft {
  if (d.stage === "spec" && d.running) {
    const spec = /^SPEC:\s*#(\d+)\s*$/m.exec(text)?.[1];
    return spec ? { ...d, stage: "tickets", running: false, typedAt: null, spec: Number(spec) } : d;
  }
  if (d.stage === "tickets" && d.running) {
    const line = /^TICKETS:\s*(.+)$/m.exec(text)?.[1];
    const tickets = line ? [...line.matchAll(/#(\d+)/g)].map((m) => Number(m[1])) : [];
    return tickets.length ? { ...d, stage: "build", running: false, typedAt: null, tickets } : d;
  }
  return d;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const since = (d: Draft, createdAt: string | null) => d.typedAt !== null && createdAt !== null && createdAt >= d.typedAt;

/**
 * Issues in the tracker's `repository` that `text` links to, in order: the candidates for the spec a typed
 * `/to-spec` published (see withPublishedSpec). None when the step asked for the SPEC line.
 */
export function specLinks(d: Draft, text: string, repository: string | null): number[] {
  if (!(d.stage === "spec" && d.running && d.typedAt !== null) || repository === null) return [];
  const links = [...text.matchAll(new RegExp(`github\\.com/${escape(repository)}/issues/(\\d+)`, "gi"))].map((m) => Number(m[1]));
  return [...new Set(links)];
}

/** A typed `/to-spec` is done once a linked issue was made since it was sent: that one is the spec. */
export function withPublishedSpec(d: Draft, linked: readonly { number: number; createdAt: string | null }[]): Draft {
  if (!(d.stage === "spec" && d.running)) return d;
  const spec = linked.filter((i) => since(d, i.createdAt)).sort((a, b) => b.createdAt!.localeCompare(a.createdAt!))[0];
  return spec ? { ...d, stage: "tickets", running: false, typedAt: null, spec: spec.number } : d;
}

/** A typed `/to-tickets` is done once the spec has tickets made since it was sent. */
export function withTickets(d: Draft, specTickets: readonly Pick<TicketRow, "id" | "createdAt">[]): Draft {
  if (!(d.stage === "tickets" && d.running)) return d;
  const made = specTickets.filter((t) => since(d, t.createdAt)).map((t) => Number(t.id));
  return made.length ? { ...d, stage: "build", running: false, typedAt: null, tickets: made } : d;
}

/**
 * The row's Build stage: "N running · M of K merged" over the spec's tickets on the board, leaving out
 * tickets closed without merging; done once all the rest are merged.
 */
export function buildSummary(tickets: readonly Pick<TicketRow, "status">[]) {
  const counted = tickets.filter((t) => t.status !== "closed");
  const running = counted.filter((t) => t.status === "running").length;
  const merged = counted.filter((t) => t.status === "merged" || t.status === "done").length;
  return { running, merged, total: counted.length, done: counted.length > 0 && merged === counted.length };
}

/** Managed markdown threads and GitHub ideas still on their way to tickets, newest first: the sidebar's Drafts tab. */
export const openDrafts = (drafts: readonly Draft[], project: string): Draft[] =>
  drafts.filter((d) => d.project === project && (d.markdown || d.stage !== "build")).sort((a, b) => b.createdAt.localeCompare(a.createdAt));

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
