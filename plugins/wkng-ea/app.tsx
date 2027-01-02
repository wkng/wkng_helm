import {
  definePluginApp,
  experimental_showErrorToast,
  type ExperimentalPluginActionContext,
  type PluginRpcResult,
} from "@get-bb/plugin-sdk/app";
import { ConfigPanel } from "./ConfigPanel.tsx";
import { rpcContract } from "./rpc.ts";
import { StartEaPanel } from "./StartEaPanel.tsx";

const PLUGIN_ID = "wkng-ea";

type OpenContext = Pick<ExperimentalPluginActionContext, "sdk" | "navigate">;

function openConfigPanel(context: OpenContext, rawProject: string, fromThread: string | null) {
  const search = new URLSearchParams(fromThread === null ? {} : { from: fromThread });
  context.navigate.toPluginPanel("config", {
    subPath: rawProject,
    experimental_search: search.toString(),
  });
}

async function openProjectEa(context: OpenContext, rawProject: string, fromThread: string | null) {
  try {
    const result = await context.sdk.plugins.callRpc<PluginRpcResult<typeof rpcContract.openProjectEa>>({
      pluginId: PLUGIN_ID,
      method: "openProjectEa",
      input: { projectId: rawProject },
      outputSchema: rpcContract.openProjectEa.output,
    });
    if (result.kind === "existing") {
      context.navigate.toThread(result.threadId);
      return;
    }
    const search = new URLSearchParams({ name: result.projectName, ...(fromThread === null ? {} : { from: fromThread }) });
    context.navigate.toPluginPanel("start", {
      subPath: result.projectId,
      experimental_search: search.toString(),
    });
  } catch (error) {
    experimental_showErrorToast({ error, fallbackMessage: "Could not open the project EA" });
  }
}

export default definePluginApp((app) => {
  app.commands.register({
    id: "open-project-ea",
    title: "Project EA: open",
    isAvailable: ({ projectId }) => projectId !== null,
    async run(context) {
      if (context.projectId) await openProjectEa(context, context.projectId, context.threadId);
    },
  });

  app.commands.register({
    id: "configure-project-ea",
    title: "Project EA: configure",
    isAvailable: ({ projectId }) => projectId !== null,
    run(context) {
      if (context.projectId) openConfigPanel(context, context.projectId, context.threadId);
    },
  });

  app.slots.experimental_threadAction({
    id: "open-project-ea",
    title: "Open project EA",
    icon: "Bot",
    group: "project-ea",
    item: (input) => {
      const { thread } = input;
      if (thread.archivedAt !== null || thread.isHidden) return null;
      return {
        label: "Open project EA",
        detail: "Open this project's pinned EA thread",
        icon: "Bot",
        run: () => openProjectEa(input, thread.projectId, thread.id),
      };
    },
  });

  app.slots.navPanel({
    id: "start",
    title: "Project EA",
    icon: "Bot",
    path: "start",
    experimental_hideFromNavigation: true,
    component: StartEaPanel,
  });

  app.slots.navPanel({
    id: "config",
    title: "Project EA configuration",
    icon: "Bot",
    path: "config",
    experimental_hideFromNavigation: true,
    component: ConfigPanel,
  });
});
