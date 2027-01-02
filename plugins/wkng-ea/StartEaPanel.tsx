import { useState } from "react";
import {
  experimental_NewThreadComposer,
  useBbNavigate,
  useRpc,
  type NewThreadRequest,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./rpc.ts";

const NewThreadComposer = experimental_NewThreadComposer;

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  return "Could not start the project EA";
}

function startRequest(request: NewThreadRequest) {
  return {
    projectId: request.projectId,
    providerId: request.providerId,
    model: request.model,
    reasoningLevel: request.reasoningLevel,
    permissionMode: request.permissionMode,
    ...(request.serviceTier === undefined ? {} : { serviceTier: request.serviceTier }),
    ...(request.sessionOptions === undefined ? {} : { sessionOptions: request.sessionOptions }),
    executionInputSources: request.executionInputSources,
    environment: request.environment,
    input: request.input,
    ...(request.sendAt === undefined ? {} : { sendAt: request.sendAt }),
  };
}

export function StartEaPanel({ subPath, experimental_search }: PluginNavPanelProps) {
  const projectId = decodeURIComponent(subPath);
  const search = new URLSearchParams(experimental_search ?? "");
  const projectName = search.get("name") ?? projectId;
  const fromThread = search.get("from");
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [error, setError] = useState<string | null>(null);

  const cancel = () => {
    if (fromThread) {
      navigate.toThread(fromThread);
      return;
    }
    navigate.toProject(projectId);
  };

  const start = async (request: NewThreadRequest) => {
    setError(null);
    try {
      const result = await rpc.call("startProjectEa", { projectId, request: startRequest(request) });
      navigate.toThread(result.threadId);
    } catch (caught) {
      setError(messageOf(caught));
      throw caught;
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6 sm:px-6">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <h1 className="text-lg font-semibold">Start Project EA — {projectName}</h1>
          <button type="button" className="rounded-md border px-3 py-1.5 text-sm" onClick={cancel}>
            Cancel
          </button>
        </div>
        <p className="text-sm text-muted-foreground">
          Send the first message to create this project's pinned EA thread. Nothing runs and no credits are spent until you send it.
          Keep {projectName} selected as the project.
        </p>
      </div>
      {error === null ? null : (
        <p role="alert" className="text-sm text-destructive">{error}</p>
      )}
      <NewThreadComposer
        defaultProjectId={projectId}
        placeholder={`Ask the ${projectName} project EA…`}
        focusRequest={1}
        onSubmit={start}
      />
    </div>
  );
}
