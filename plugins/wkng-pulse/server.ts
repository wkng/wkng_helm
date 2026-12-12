import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { contract } from "./rpc.ts";

export default function plugin(bb: BbPluginApi) {
  const host = bb.hosts.experimental_client({ contract });
  bb.rpc.register(contract, {
    credits: (input, ctx) => host.call("credits", input, { hostId: input.hostId, signal: ctx.experimental_signal }),
    useCredit: (input, ctx) => host.call("useCredit", input, { hostId: input.hostId, signal: ctx.experimental_signal }),
  });
  bb.log.info("loaded");
}
