// RPC contract between the Foreman page (app.tsx) and the server. The app imports only its type.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { specDetail, specSummary, ticketDetail } from "./board.ts";
import { ticketCode } from "./code.ts";

const relativeDir = z
  .string()
  .regex(/^[\w.-]+(\/[\w.-]+)*$/, "A folder inside the project, like .scratch")
  .refine((d) => !d.split("/").some((s) => s === "." || s === ".."), "Stay inside the project");

const github = {
  repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/, "Use owner/name"),
  githubUser: z.string().regex(/^[\w-]+$/, "A gh account name"),
};

/** Where one bb project keeps its specs and tickets. A local tracker names its GitHub repo only to show code. */
export const trackerConfig = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("github"), ...github }).strict(),
  z.object({ kind: z.literal("local"), directory: relativeDir, code: z.object(github).strict().nullable() }).strict(),
]);
export type TrackerConfig = z.infer<typeof trackerConfig>;

const projectId = z.string().regex(/^proj_[a-z0-9]{1,40}$/);
const itemId = z.string().regex(/^[\w.-]{1,100}$/);

export const trackersTag = "trackers";
export const boardTag = (input: { project: string }) => [`board:${input.project}`];

const ticketInput = z.object({ project: projectId, spec: itemId, ticket: itemId }).strict();
export const viewedTag = (input: { project: string; spec: string; ticket: string }) => `viewed:${input.project}:${input.spec}:${input.ticket}`;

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
    output: z.object({ kind: z.enum(["github", "local"]), source: z.string(), specs: z.array(specSummary) }),
    tags: boardTag,
  },
  spec: {
    input: z.object({ project: projectId, spec: itemId }).strict(),
    output: specDetail,
    tags: boardTag,
  },
  ticket: {
    input: ticketInput,
    output: ticketDetail,
    tags: boardTag,
  },
  code: {
    input: ticketInput,
    output: ticketCode,
    tags: (input) => [...boardTag(input), viewedTag(input)],
  },
  /** Mark files Viewed (or not) at the version the Code tab showed. */
  markViewed: {
    input: ticketInput.extend({
      files: z.array(z.object({ path: z.string().min(1).max(1000), blob: z.string().regex(/^[0-9a-f]{40}$/) })).min(1).max(300),
      viewed: z.boolean(),
    }),
    output: z.null(),
  },
});
