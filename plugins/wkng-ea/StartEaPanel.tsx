import { useState } from "react";
import {
  experimental_NewThreadComposer,
  experimental_useRpcQuery,
  useBbNavigate,
  useRpc,
  type NewThreadRequest,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { rpcContract } from "./rpc.ts";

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
  const config = experimental_useRpcQuery({ contract: rpcContract, method: "config", input: { projectId } });
  const [error, setError] = useState<string | null>(null);
  const effective = config.data?.profiles.find((profile) => profile.id === "ea")?.selection ?? null;

  const cancel = () => {
    if (fromThread) {
      navigate.toThread(fromThread);
      return;
    }
    navigate.toProject(projectId);
  };

  const configure = () => {
    const next = new URLSearchParams(fromThread === null ? {} : { from: fromThread });
    navigate.toPluginPanel("config", { subPath: projectId, experimental_search: next.toString() });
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
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="rounded-md border px-3 py-1.5 text-sm" onClick={configure}>
              Project defaults &amp; profiles
            </button>
            <button type="button" className="rounded-md border px-3 py-1.5 text-sm" onClick={cancel}>
              Cancel
            </button>
          </div>
        </div>
        <p className="text-sm text-muted-foreground">
          Send the first message to create this project's pinned EA thread. Nothing runs and no credits are spent until you send it.
          Keep {projectName} selected as the project.
        </p>
        {effective ? (
          <p className="text-sm text-muted-foreground">
            The EA starts with this project's configured selection. Change it under Project defaults &amp; profiles before sending.
          </p>
        ) : null}
        {config.error ? <p role="alert" className="text-sm text-destructive">{config.error.message}</p> : null}
      </div>
      {error === null ? null : (
        <p role="alert" className="text-sm text-destructive">{error}</p>
      )}
      <NewThreadComposer
        defaultProjectId={projectId}
        {...(effective ? {
          defaultProviderId: effective.providerId,
          defaultModel: effective.model,
          defaultReasoningLevel: effective.reasoningLevel,
        } : {})}
        placeholder={`Ask the ${projectName} project EA…`}
        focusRequest={1}
        onSubmit={start}
      />
    </div>
  );
}
