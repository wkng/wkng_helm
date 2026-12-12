import { defineRpcContract } from "@get-bb/plugin-sdk";
import * as z from "zod/mini";
import { credit, outcome, summary } from "./credits.ts";

const identity = { hostId: z.string(), accountKey: z.string(), email: z.string() };
export const contract = defineRpcContract({
  credits: { input: z.strictObject(identity), output: z.nullable(summary) },
  useCredit: {
    input: z.strictObject({ ...identity, selected: credit }),
    output: outcome,
  },
});
