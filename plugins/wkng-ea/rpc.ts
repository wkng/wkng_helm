import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const inputSource = z.enum(["explicit", "client-preference"]);

const promptBlock = z.object({ type: z.string().min(1) }).catchall(z.unknown());

const newThreadRequest = z.object({
  projectId: z.string().min(1),
  providerId: z.string().min(1),
  model: z.string().min(1),
  reasoningLevel: z.string().min(1),
  permissionMode: z.enum(["accept-edits", "auto", "full"]),
  serviceTier: z.string().min(1).optional(),
  sessionOptions: z.record(z.string(), z.union([z.string(), z.boolean()])).optional(),
  executionInputSources: z.object({
    model: inputSource.optional(),
    permissionMode: inputSource.optional(),
    providerId: inputSource.optional(),
    reasoningLevel: inputSource.optional(),
    serviceTier: inputSource.optional(),
  }).strict(),
  environment: z.object({ type: z.string().min(1) }).catchall(z.unknown()),
  input: z.array(promptBlock).min(1).refine(
    (blocks) => blocks.some((block) => block.type !== "text" || (typeof block.text === "string" && block.text.trim().length > 0)),
    { message: "Send a first message to start the project EA." },
  ),
  sendAt: z.number().int().nonnegative().optional(),
}).strict();

export const rpcContract = defineRpcContract({
  openProjectEa: {
    input: z.object({ projectId: z.string().min(1) }).strict(),
    output: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("existing"), threadId: z.string().min(1) }).strict(),
      z.object({ kind: z.literal("start"), projectId: z.string().min(1), projectName: z.string() }).strict(),
    ]),
  },
  startProjectEa: {
    input: z.object({
      projectId: z.string().min(1),
      request: newThreadRequest,
    }).strict(),
    output: z.object({ threadId: z.string().min(1) }).strict(),
  },
});

export type StartProjectEaRequest = z.infer<typeof newThreadRequest>;
