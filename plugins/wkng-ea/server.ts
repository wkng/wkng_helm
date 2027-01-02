import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { asProjectId, asThreadId, createBindingStore, migrations } from "./binding-store.ts";
import { createEaService, EA_TOOL } from "./ea-service.ts";
import { rpcContract } from "./rpc.ts";

export default function plugin(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, migrations);
  const store = createBindingStore(db);
  store.clearStaleClaims();
  const service = createEaService(store, bb.sdk);

  bb.rpc.register(rpcContract, {
    openProjectEa: (input) => service.open(asProjectId(input.projectId)),
    startProjectEa: async (input) => {
      const result = await service.start(asProjectId(input.projectId), input.request);
      return { threadId: result.threadId };
    },
  });

  bb.agents.configure((context) => service.configure(context));
  bb.experimental_hooks.on("message.dispatch", (context) => service.bindStart(context));
  bb.agents.registerTool({
    name: EA_TOOL,
    description: "Read the bb project context bound to this thread's project EA. Only the bound project EA thread can use it.",
    instructions: `Use ${EA_TOOL} when you need the bound project's id and name. It is available only in the bound project EA thread, never in forks or unrelated threads.`,
    parameters: z.object({}).strict(),
    async execute(_params, context) {
      const payload = await service.readContext(asThreadId(context.threadId), asProjectId(context.projectId));
      return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
    },
  });
  bb.log.info("loaded");
}
