// RPC contract between the Foreman page (app.tsx) and the server. The app imports only its type.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { specDetail, specSummary, ticketDetail } from "./board.ts";

const relativeDir = z
  .string()
  .regex(/^[\w.-]+(\/[\w.-]+)*$/, "A folder inside the project, like .scratch")
  .refine((d) => !d.split("/").some((s) => s === "." || s === ".."), "Stay inside the project");

/** Where one bb project keeps its specs and tickets. */
export const trackerConfig = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("github"),
      repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/, "Use owner/name"),
      githubUser: z.string().regex(/^[\w-]+$/, "A gh account name"),
    })
    .strict(),
  z.object({ kind: z.literal("local"), directory: relativeDir }).strict(),
]);
export type TrackerConfig = z.infer<typeof trackerConfig>;

const projectId = z.string().regex(/^proj_[a-z0-9]{1,40}$/);
const itemId = z.string().regex(/^[\w.-]{1,100}$/);

export const trackersTag = "trackers";
export const boardTag = (input: { project: string }) => [`board:${input.project}`];

export const rpcContract = defineRpcContract({
  projects: {
    input: z.null(),
    output: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        tracker: trackerConfig.nullable(),
        /** A starting point for the setup form, from the project's docs and git remote; fields may be blank. */
        suggested: z.object({
          kind: z.enum(["github", "local"]),
          repository: z.string(),
          githubUser: z.string(),
          directory: z.string(),
        }),
      }),
    ),
    tags: () => [trackersTag],
  },
  setTracker: {
    input: z.object({ project: projectId, tracker: trackerConfig }).strict(),
    output: z.null(),
  },
  specs: {
    input: z.object({ project: projectId }).strict(),
    output: z.object({ source: z.string(), specs: z.array(specSummary) }),
    tags: boardTag,
  },
  spec: {
    input: z.object({ project: projectId, spec: itemId }).strict(),
    output: specDetail,
    tags: boardTag,
  },
  ticket: {
    input: z.object({ project: projectId, spec: itemId, ticket: itemId }).strict(),
    output: ticketDetail,
    tags: boardTag,
  },
});
