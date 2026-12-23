import { z } from "zod";

export const evidenceMode = z.enum(["off", "manual", "automatic"]);
export const report = z.object({
  summary: z.string().trim().min(1).max(500),
  before: z.string().trim().min(1).max(2000),
  after: z.string().trim().min(1).max(2000),
  verified: z.string().trim().min(1).max(2000),
  unverified: z.string().trim().min(1).max(2000),
  mockOnly: z.literal(true),
}).strict();
export const assets = ["before.png", "after.png", "before.mp4", "after.mp4", "demo.html"] as const;
export const evidenceView = z.object({
  mode: evidenceMode,
  status: z.enum(["off", "empty", "capturing", "ready", "stale", "published", "error"]),
  message: z.string(),
  pr: z.number().optional(), repo: z.string().optional(), thread: z.string().optional(),
  head: z.string().optional(), base: z.string().optional(), url: z.string().optional(), demo: z.string().optional(),
  preview: z.object({ report, digest: z.string(), files: z.array(z.object({
    name: z.enum(assets), content: z.string(),
  })) }).optional(),
});
export type Evidence = z.infer<typeof evidenceView>;
