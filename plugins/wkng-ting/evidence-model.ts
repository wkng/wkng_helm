import { z } from "zod";

export const evidenceMode = z.enum(["off", "manual", "automatic"]);
export const report = z.object({
  summary: z.string().trim().min(1).max(500),
  before: z.string().trim().min(1).max(2000),
  after: z.string().trim().min(1).max(2000),
  verified: z.string().trim().min(1).max(2000),
  unverified: z.string().trim().min(1).max(2000),
  /** What the program really printed or returned, for a change that has no screenshots. */
  beforeOutput: z.string().trim().min(1).max(2000).optional(),
  afterOutput: z.string().trim().min(1).max(2000).optional(),
  mockOnly: z.literal(true, "must be true, which says that all data shown is invented"),
}).strict();
export const assets = ["before.png", "after.png", "before.mp4", "after.mp4", "demo.html"] as const;
export const evidenceView = z.object({
  mode: evidenceMode,
  /** `stale`: the ticket has newer code. `closed`: its PR takes nothing more. */
  status: z.enum(["off", "empty", "capturing", "ready", "stale", "closed", "published", "error"]),
  message: z.string(),
  pr: z.number().optional(), repo: z.string().optional(), thread: z.string().optional(),
  head: z.string().optional(), base: z.string().optional(), url: z.string().optional(), demo: z.string().optional(),
  preview: z.object({ report, digest: z.string(), files: z.array(z.object({
    name: z.enum(assets), content: z.string(),
  })) }).optional(),
});
export type Evidence = z.infer<typeof evidenceView>;
/** `repository`: where Ting may publish this project's reports without asking, while it is private. Null: nowhere. */
export const autoPublish = z.object({ project: z.string().min(1).max(100), repository: z.string().min(1).max(200).nullable() }).strict();
export type AutoPublish = z.infer<typeof autoPublish>;
/** Without what is undefined, which bb refuses to send to the page. */
export const sendable = <T extends object>(value: T) => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;

/** `nothing`: how many of the spec's tickets have nothing to show. The files themselves are only in each ticket's own view. */
export const specEvidence = z.object({ nothing: z.number(), tickets: z.array(
  evidenceView.pick({ status: true, message: true, pr: true, repo: true, url: true }).extend({ ticket: z.number(), project: z.string(), digest: z.string().nullable() })) });
export type SpecEvidence = z.infer<typeof specEvidence>;

/** What the user chose to publish. `digest` pins it to exactly what they were shown. */
export const evidenceChoice = z.array(z.object({ project: z.string(), spec: z.string(), ticket: z.string(), digest: z.string().regex(/^[a-f0-9]{64}$/) }).strict()).min(1).max(200);
export type EvidenceChoice = z.infer<typeof evidenceChoice>;
/** `madeUp`: the user looked at all of it and said that it only shows made-up data. */
export const evidenceConfirmed = z.object({ madeUp: z.literal(true) });
export type EvidenceResult = { failed: { ticket: string; reason: string }[] };
