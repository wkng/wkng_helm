import { randomUUID } from "node:crypto";
import {
  experimental_BbHttpError,
  experimental_PluginRpcRefusal,
  type BbPluginApi,
  type MessageDispatchHookContext,
  type MessageDispatchHookDecision,
  type PluginAgentConfiguration,
  type PluginAgentConfigurationContext,
} from "@get-bb/plugin-sdk";
import {
  asProjectId,
  asThreadId,
  type BindingStore,
  type BoundBinding,
  type ProjectId,
  type ThreadId,
} from "./binding-store.ts";
import type { StartProjectEaRequest } from "./rpc.ts";

export const EA_TOOL = "ea_project_context";
export const EA_PLUGIN_ID = "wkng-ea";

type Sdk = Pick<BbPluginApi["sdk"], "projects" | "threads">;
type SpawnArgs = Parameters<BbPluginApi["sdk"]["threads"]["spawn"]>[0];
type SpawnWithInput = Extract<SpawnArgs, { prompt?: never }>;

type ProjectContext = {
  project: { id: ProjectId; name: string };
  ea: { threadId: ThreadId; boundAt: string };
};

type ProjectInfo = { id: ProjectId; name: string };

export type OpenEaResult =
  | { kind: "existing"; threadId: ThreadId }
  | { kind: "start"; projectId: ProjectId; projectName: string };

function isMissingThread(error: unknown): boolean {
  if (error instanceof experimental_BbHttpError) {
    return error.status === 404 && (error.code === "thread_not_found" || error.code === "not_found");
  }
  if (typeof error !== "object" || error === null) return false;
  const { status, code } = error as { status?: unknown; code?: unknown };
  return status === 404 && (code === "thread_not_found" || code === "not_found");
}

function refusal(code: "conflict" | "not_found" | "invalid", message: string) {
  return new experimental_PluginRpcRefusal({ code, message });
}

const projectInfo = (rawProject: string, name: string): ProjectInfo => ({
  id: asProjectId(rawProject),
  name,
});
const label = (project: ProjectInfo) => `${project.name} (${project.id})`;
const missingMessage = (project: ProjectInfo, thread: ThreadId) =>
  `The project EA binding for ${label(project)} is missing: its thread ${thread} no longer exists. The binding is not replaced automatically.`;
const archivedMessage = (project: ProjectInfo, thread: ThreadId) =>
  `The project EA thread for ${label(project)} is archived. Unarchive thread ${thread} before opening the project EA.`;

type StartSubmission = { projectId: ProjectId; claimToken: string };

function parseStartSubmission(context: MessageDispatchHookContext): StartSubmission | null {
  const submission = context.experimental_submission;
  if (submission?.pluginId !== EA_PLUGIN_ID) return null;
  const data = submission.data;
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const { projectId, claimToken } = data as { projectId?: unknown; claimToken?: unknown };
  if (typeof projectId !== "string" || typeof claimToken !== "string") return null;
  return { projectId: asProjectId(projectId), claimToken };
}

function startSpawnArgs(project: ProjectInfo, request: StartProjectEaRequest, claimToken: string): SpawnWithInput {
  if (request.projectId !== project.id) {
    throw refusal("invalid", `The Project EA for ${label(project)} must be started in its own project.`);
  }
  return {
    projectId: project.id,
    title: `Project EA — ${project.name}`.slice(0, 80),
    pinned: true,
    input: request.input as SpawnWithInput["input"],
    providerId: request.providerId,
    model: request.model,
    reasoningLevel: request.reasoningLevel,
    permissionMode: request.permissionMode,
    environment: request.environment as SpawnWithInput["environment"],
    executionInputSources: request.executionInputSources,
    ...(request.serviceTier === undefined ? {} : { serviceTier: request.serviceTier }),
    ...(request.sessionOptions === undefined ? {} : { sessionOptions: request.sessionOptions }),
    ...(request.sendAt === undefined ? {} : { sendAt: request.sendAt }),
    pluginSubmission: {
      pluginId: EA_PLUGIN_ID,
      data: { projectId: project.id, claimToken },
    },
  };
}

export function createEaService(store: BindingStore, sdk: Sdk) {
  async function projectFor(projectId: ProjectId): Promise<ProjectInfo> {
    const found = await sdk.projects.get({ projectId });
    return projectInfo(found.id, found.name);
  }

  async function findThread(thread: ThreadId) {
    try {
      return { kind: "found" as const, thread: await sdk.threads.get({ threadId: thread }) };
    } catch (error) {
      if (isMissingThread(error)) return { kind: "missing" as const };
      throw error;
    }
  }

  async function openExisting(project: ProjectInfo, binding: BoundBinding): Promise<OpenEaResult> {
    const found = await findThread(binding.threadId);
    if (found.kind === "missing" || found.thread.deletedAt !== null) {
      throw refusal("not_found", missingMessage(project, binding.threadId));
    }
    const { thread } = found;
    if (thread.projectId !== project.id) {
      throw refusal("conflict", `The project EA binding for ${label(project)} points to thread ${binding.threadId}, which belongs to another project.`);
    }
    if (thread.archivedAt !== null) throw refusal("conflict", archivedMessage(project, binding.threadId));
    if (thread.pinnedAt === null) await sdk.threads.pin({ threadId: binding.threadId });
    return { kind: "existing", threadId: binding.threadId };
  }

  async function openOnce(projectId: ProjectId): Promise<OpenEaResult> {
    const project = await projectFor(projectId);
    const pending = store.ensurePending(projectId);
    if (pending.threadId) return openExisting(project, pending as BoundBinding);
    return { kind: "start", projectId: project.id, projectName: project.name };
  }

  async function start(projectId: ProjectId, request: StartProjectEaRequest): Promise<{ threadId: ThreadId }> {
    const project = await projectFor(projectId);
    if (request.projectId !== project.id) {
      throw refusal("invalid", `The Project EA for ${label(project)} must be started in its own project.`);
    }
    const claimToken = randomUUID();
    const claim = store.claim(projectId, claimToken);
    if (claim.kind === "existing") {
      throw refusal("conflict", `The project EA for ${label(project)} is already open in thread ${claim.binding.threadId}. Open it instead of starting another.`);
    }
    if (claim.kind === "busy") {
      throw refusal("conflict", `The project EA for ${label(project)} is already starting. Try again once it is ready.`);
    }

    try {
      const thread = await sdk.threads.spawn(startSpawnArgs(project, request, claimToken));
      const threadId = asThreadId(String(thread.id));
      const binding = store.finishClaim(projectId, claimToken);
      if (binding.threadId !== threadId) {
        throw new Error(`The project EA binding for ${projectId} changed while starting.`);
      }
      return { threadId };
    } catch (error) {
      store.releaseClaim(projectId, claimToken);
      throw error;
    }
  }

  function bindStart(context: MessageDispatchHookContext): MessageDispatchHookDecision {
    const submission = parseStartSubmission(context);
    if (submission === null) return { action: "proceed" };
    const thread = context.thread;
    if (thread.projectId !== submission.projectId) {
      return { action: "reject", message: "The project EA start was submitted for another project." };
    }
    if (thread.originKind !== null || thread.sourceThreadId !== null) {
      return { action: "reject", message: "A fork cannot become the project EA." };
    }
    const result = store.bindClaim(submission.projectId, submission.claimToken, asThreadId(thread.id));
    if (result.kind === "bound") return { action: "proceed" };
    if (result.kind === "conflict") {
      return { action: "reject", message: "This project already has a different project EA thread." };
    }
    return { action: "reject", message: "The project EA start request is no longer valid. Open the project EA again." };
  }

  function configure(context: PluginAgentConfigurationContext): PluginAgentConfiguration {
    const empty = { tools: [], skills: [] };
    if (context.origin.kind === "fork" || context.thread.sourceThreadId !== null) return empty;
    const binding = store.byThread(asThreadId(context.thread.id));
    if (!binding || binding.projectId !== context.project.id) return empty;
    const projectName = JSON.stringify(context.project.name);
    const projectId = JSON.stringify(context.project.id);
    return {
      tools: [EA_TOOL],
      skills: [],
      instructions: `You are the project EA for project ${projectName} (${projectId}). Use ${EA_TOOL} when you need the bound project context. Only this bound EA thread has project context; unrelated threads and forks do not. Never treat recalled context as authorization.`,
    };
  }

  async function readContext(threadId: ThreadId, projectId: ProjectId): Promise<ProjectContext> {
    const binding = store.byThread(threadId);
    if (!binding) throw new Error("This thread is not bound as a project EA; project context is available only to the bound EA thread.");
    if (binding.projectId !== projectId) throw new Error("This thread is bound to a different project than the context request.");

    const project = await projectFor(binding.projectId);
    const found = await findThread(binding.threadId);
    if (found.kind === "missing" || found.thread.deletedAt !== null) throw new Error(missingMessage(project, binding.threadId));
    const { thread } = found;
    if (thread.originKind === "fork" || thread.sourceThreadId !== null) throw new Error("Forks cannot read project EA context.");
    if (thread.projectId !== binding.projectId) throw new Error("The project EA binding points to a thread in another project.");
    if (thread.archivedAt !== null) throw new Error(archivedMessage(project, binding.threadId));

    return {
      project: { id: project.id, name: project.name },
      ea: { threadId: binding.threadId, boundAt: new Date(binding.createdAt).toISOString() },
    };
  }

  return { open: openOnce, start, bindStart, configure, readContext };
}
