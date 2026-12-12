import { randomUUID } from "node:crypto";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk";
import { contract } from "./rpc.ts";
import { check, confirm, withCodex } from "./codex.ts";

const busy = new Set<string>();

export default experimental_defineHostEntry({
  contract,
  handlers: {
    credits: (input, ctx) => withCodex(ctx.signal, request => check(request, input)),
    async useCredit(input, ctx) {
      if (busy.has(input.accountKey)) return "changed";
      busy.add(input.accountKey);
      try {
        return await withCodex(ctx.signal, request => confirm(request, { ...input, attempt: randomUUID() }));
      } finally {
        busy.delete(input.accountKey);
      }
    },
  },
});
