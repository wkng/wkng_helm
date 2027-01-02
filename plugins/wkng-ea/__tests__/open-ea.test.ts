import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { experimental_BbHttpError, type BbPluginApi, type PluginAgentToolResult } from "@get-bb/plugin-sdk";
import type { NewThreadRequest } from "@get-bb/plugin-sdk/app";
import {
  createFakePluginHost,
  makeMessageDispatchHookContext,
  makePluginAgentConfigurationContext,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";

const TOOL = "ea_project_context";
const PLUGIN_ID = "wkng-ea";
const LEGACY_MIGRATION = `CREATE TABLE ea_bindings (
    project_id TEXT PRIMARY KEY,
    thread_id TEXT UNIQUE,
    created_at INTEGER NOT NULL
  )`;
type Thread = ReturnType<typeof makeThreadResponse>;
type SpawnArgs = Parameters<BbPluginApi["sdk"]["threads"]["spawn"]>[0];
type ConfigurationOverrides = Parameters<typeof makePluginAgentConfigurationContext>[0];
type OpenResult =
  | { kind: "existing"; threadId: string }
  | { kind: "start"; projectId: string; projectName: string };

const missing = (code: string, message: string) =>
  new experimental_BbHttpError({ body: null, code, message, status: 404 });

function textOf(result: PluginAgentToolResult) {
  if (typeof result === "string") return result;
  return result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

function makeStartRequest(
  projectId: string,
  text = "Plan the next release",
  overrides: Partial<NewThreadRequest> = {},
): NewThreadRequest {
  const request: NewThreadRequest = {
    projectId,
    providerId: "codex",
    model: "gpt-5",
    reasoningLevel: "medium",
    permissionMode: "auto",
    executionInputSources: {
      providerId: "explicit",
      model: "explicit",
      reasoningLevel: "explicit",
      permissionMode: "explicit",
    },
    environment: { type: "project-default" },
    input: [{ type: "text", text, mentions: [] }],
  };
  return { ...request, ...overrides };
}

async function fixture(t: TestContext, options: { legacyBinding?: { projectId: string; threadId: string; createdAt: number } } = {}) {
  const projects = new Map([
    ["proj_alpha", { id: "proj_alpha", name: "Alpha", kind: "standard", sources: [], createdAt: 0, updatedAt: 0, gitRemoteUrl: null }],
    ["proj_beta", { id: "proj_beta", name: "Beta", kind: "standard", sources: [], createdAt: 0, updatedAt: 0, gitRemoteUrl: null }],
  ]);
  const threads = new Map<string, Thread>();
  const spawns: SpawnArgs[] = [];
  const pins: string[] = [];
  const firstTurnConfigs: Array<{ threadId: string; tools: string[]; instructions: string | null }> = [];
  let nextId = 0;
  let failBeforeHook = false;
  let failAfterHook = false;

  let host: ReturnType<typeof createFakePluginHost>;

  const sdk = {
    projects: {
      get: async ({ projectId }: { projectId: string }) => {
        const project = projects.get(projectId);
        if (!project) throw missing("not_found", "Project not found");
        return project;
      },
    },
    providers: {
      list: async () => [{
        id: "codex", displayName: "Codex", available: true,
        capabilities: { permissionModes: ["accept-edits", "auto", "full"], modelCatalogScope: "host" },
      }],
      models: async ({ providerId }: { providerId?: string } = {}) => ({
        providers: [], selectedOnlyModels: [], permissionCeiling: "auto", modelLoadError: null,
        models: providerId === "codex" ? [{
          id: "gpt-5", model: "gpt-5", displayName: "GPT-5", description: "", isDefault: true,
          reasoningDiscovery: "known", defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [
            { reasoningEffort: "low", description: "Low" },
            { reasoningEffort: "medium", description: "Medium" },
            { reasoningEffort: "high", description: "High" },
          ],
        }] : [],
      }),
    },
    skills: {
      list: async () => ({ skills: [] }),
      getContent: async () => ({ content: "---\nname: unused\n---\n", revision: "1" }),
    },
    threads: {
      spawn: async (args: SpawnArgs) => {
        spawns.push(args);
        const project = projects.get(args.projectId)!;
        const id = `thr_ea_${++nextId}`;
        const thread = makeThreadResponse({
          id,
          projectId: args.projectId,
          providerId: args.providerId,
          title: args.title ?? null,
          pinnedAt: args.pinned ? 100 + nextId : null,
          createdAt: 100 + nextId,
        });
        if (failBeforeHook) throw new Error("provider unavailable");
        threads.set(id, thread);
        const hook = host.harness.registrations.hooks["message.dispatch"];
        if (hook) {
          const decision = await hook(makeMessageDispatchHookContext({
            thread,
            project: { id: project.id, name: project.name },
            experimental_submission: args.pluginSubmission ?? null,
          }));
          if (decision.action === "reject") throw new Error(decision.message);
          if (decision.action === "wait") throw new Error("unexpected dispatch wait");
        }
        if (failAfterHook) {
          threads.delete(id);
          throw new Error("dispatch failed after hook");
        }
        const configuration = await host.harness.behavior.resolveAgentConfiguration(makePluginAgentConfigurationContext({
          thread: { id, title: args.title ?? null, sourceThreadId: null },
          project: { id: project.id, name: project.name },
        }));
        firstTurnConfigs.push({
          threadId: id,
          tools: configuration.tools.map((tool) => tool.name),
          instructions: configuration.instructions,
        });
        return thread;
      },
      get: async ({ threadId }: { threadId: string }) => {
        const thread = threads.get(threadId);
        if (!thread) throw missing("thread_not_found", "Thread not found");
        return thread;
      },
      pin: async ({ threadId }: { threadId: string }) => {
        pins.push(threadId);
        const thread = threads.get(threadId)!;
        const pinned = makeThreadResponse({ ...thread, pinnedAt: 999 });
        threads.set(threadId, pinned);
        return pinned;
      },
    },
  };

  host = createFakePluginHost({ pluginId: PLUGIN_ID, sdk });
  if (options.legacyBinding) {
    const { projectId, threadId, createdAt } = options.legacyBinding;
    const db = host.bb.storage.database();
    host.bb.storage.migrate(db, [LEGACY_MIGRATION]);
    db.prepare("INSERT INTO ea_bindings (project_id, thread_id, created_at) VALUES (?, ?, ?)").run(projectId, threadId, createdAt);
  }
  await plugin(host.bb);
  t.after(() => host.harness.lifecycle.dispose());

  const api = {
    get host() { return host; },
    threads,
    spawns,
    pins,
    firstTurnConfigs,
    failBeforeHook(value: boolean) { failBeforeHook = value; },
    failAfterHook(value: boolean) { failAfterHook = value; },
    open(projectId: string) {
      return host.harness.behavior.callRpc("openProjectEa", { projectId }) as Promise<OpenResult>;
    },
    start(projectId: string, text = "Plan the next release", overrides?: Partial<NewThreadRequest>) {
      return host.harness.behavior.callRpc("startProjectEa", {
        projectId,
        request: makeStartRequest(projectId, text, overrides),
      }) as Promise<{ threadId: string }>;
    },
    configure(overrides: ConfigurationOverrides) {
      return host.harness.behavior.resolveAgentConfiguration(makePluginAgentConfigurationContext(overrides));
    },
    callTool(threadId: string, projectId: string, input: unknown = {}) {
      return host.harness.behavior.callAgentTool(TOOL, input, { threadId, projectId });
    },
    async reload() {
      host = await host.harness.lifecycle.reload(plugin);
    },
  };
  return api;
}

test("opening a project EA waits for the first explicit message and starts no turn", async (t) => {
  const f = await fixture(t);
  const [first, second] = await Promise.all([f.open("proj_alpha"), f.open("proj_alpha")]);
  assert.deepEqual(first, { kind: "start", projectId: "proj_alpha", projectName: "Alpha" });
  assert.deepEqual(second, first);
  assert.equal(f.spawns.length, 0);

  const beforeStart = await f.configure({ thread: { id: "thr_not_started" }, project: { id: "proj_alpha", name: "Alpha" } });
  assert.deepEqual(beforeStart.tools, []);
  assert.equal(beforeStart.instructions, null);

  await f.reload();
  assert.deepEqual(await f.open("proj_alpha"), first);
  assert.equal(f.spawns.length, 0);
});

test("starting sends the explicit first message once, binds before the first turn, and reopens without another turn", async (t) => {
  const f = await fixture(t);
  const message = "Plan the alpha release";
  const { threadId } = await f.start("proj_alpha", message);

  assert.equal(f.spawns.length, 1);
  const spawn = f.spawns[0]!;
  assert.equal(spawn.projectId, "proj_alpha");
  assert.equal(spawn.pinned, true);
  assert.match(String(spawn.title), /Alpha/);
  assert.equal("prompt" in spawn, false);
  assert.deepEqual(spawn.input, [{ type: "text", text: message, mentions: [] }]);
  assert.equal(spawn.pluginSubmission?.pluginId, PLUGIN_ID);

  assert.deepEqual(f.firstTurnConfigs, [{
    threadId,
    tools: [TOOL, "ea_project_config", "ea_set_project_provider", "ea_set_profile", "ea_reset_profile"],
    instructions: f.firstTurnConfigs[0]!.instructions,
  }]);
  assert.ok(f.firstTurnConfigs[0]!.instructions);

  const reopened = await f.open("proj_alpha");
  assert.deepEqual(reopened, { kind: "existing", threadId });
  assert.equal(f.spawns.length, 1);
});

test("repeated opens converge on one pinned EA while a second project has its own and survives reload", async (t) => {
  const f = await fixture(t);
  const alpha = await f.start("proj_alpha", "Alpha message");
  const beta = await f.start("proj_beta", "Beta message");
  assert.notEqual(alpha.threadId, beta.threadId);
  assert.equal(f.spawns.length, 2);

  const [first, second] = await Promise.all([f.open("proj_alpha"), f.open("proj_alpha")]);
  assert.deepEqual(first, { kind: "existing", threadId: alpha.threadId });
  assert.deepEqual(second, first);
  assert.equal(f.spawns.length, 2);

  const thread = f.threads.get(alpha.threadId)!;
  f.threads.set(alpha.threadId, { ...thread, pinnedAt: null });
  assert.deepEqual(await f.open("proj_alpha"), { kind: "existing", threadId: alpha.threadId });
  assert.deepEqual(f.pins, [alpha.threadId]);

  await f.reload();
  assert.deepEqual(await f.open("proj_alpha"), { kind: "existing", threadId: alpha.threadId });
  assert.deepEqual(await f.open("proj_beta"), { kind: "existing", threadId: beta.threadId });
  assert.equal(f.spawns.length, 2);

  const alphaContext = JSON.parse(textOf(await f.callTool(alpha.threadId, "proj_alpha"))) as {
    project: { id: string; name: string };
  };
  assert.deepEqual(alphaContext.project, { id: "proj_alpha", name: "Alpha" });
  const betaContext = JSON.parse(textOf(await f.callTool(beta.threadId, "proj_beta"))) as {
    project: { id: string; name: string };
  };
  assert.deepEqual(betaContext.project, { id: "proj_beta", name: "Beta" });
});

test("simultaneous starts create one thread and refuse the loser instead of starting a duplicate", async (t) => {
  const f = await fixture(t);
  const results = await Promise.allSettled([
    f.start("proj_alpha", "First user message"),
    f.start("proj_alpha", "Second user message"),
  ]);
  assert.equal(f.spawns.length, 1);
  const fulfilled = results.filter((result) => result.status === "fulfilled");
  assert.equal(fulfilled.length, 1);
  const rejected = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
  assert.match(String(rejected.reason?.message ?? rejected.reason), /already open|already starting/i);

  const winner = (fulfilled[0] as PromiseFulfilledResult<{ threadId: string }>).value.threadId;
  assert.deepEqual(await f.open("proj_alpha"), { kind: "existing", threadId: winner });
});

test("only the bound EA gets project context; unrelated threads, forks and other projects are refused", async (t) => {
  const f = await fixture(t);
  const { threadId: ea } = await f.start("proj_alpha", "Alpha first message");
  const unrelated = makeThreadResponse({ id: "thr_other", projectId: "proj_alpha" });
  const fork = makeThreadResponse({ id: "thr_fork", projectId: "proj_alpha", originKind: "fork", sourceThreadId: ea });
  f.threads.set(unrelated.id, unrelated);
  f.threads.set(fork.id, fork);

  const bound = await f.configure({ thread: { id: ea }, project: { id: "proj_alpha", name: "Alpha" } });
  assert.deepEqual(bound.tools.map((tool) => tool.name), [TOOL, "ea_project_config", "ea_set_project_provider", "ea_set_profile", "ea_reset_profile"]);

  const contexts: ConfigurationOverrides[] = [
    { thread: { id: "thr_other" }, project: { id: "proj_alpha", name: "Alpha" } },
    { thread: { id: "thr_other" }, project: { id: "proj_beta", name: "Beta" } },
    { thread: { id: fork.id, sourceThreadId: ea }, project: { id: "proj_alpha", name: "Alpha" }, origin: { kind: "fork", pluginId: null } },
    { thread: { id: ea }, project: { id: "proj_alpha", name: "Alpha" }, origin: { kind: "fork", pluginId: null } },
  ];
  for (const context of contexts) {
    const config = await f.configure(context);
    assert.deepEqual(config.tools, []);
    assert.equal(config.instructions, null);
  }

  const context = JSON.parse(textOf(await f.callTool(ea, "proj_alpha"))) as {
    project: { id: string; name: string };
    ea: { threadId: string };
  };
  assert.equal(context.project.id, "proj_alpha");
  assert.equal(context.ea.threadId, ea);

  await assert.rejects(f.callTool(unrelated.id, "proj_alpha"), /not bound|only the bound/i);
  await assert.rejects(f.callTool(fork.id, "proj_alpha"), /not bound|fork/i);
  await assert.rejects(f.callTool(ea, "proj_beta"), /different project|not bound/i);

  f.threads.set(ea, { ...f.threads.get(ea)!, originKind: "fork", sourceThreadId: unrelated.id });
  await assert.rejects(f.callTool(ea, "proj_alpha"), /fork/i);
});

test("an existing 074812f database upgrades and rolls back without losing its binding", async (t) => {
  const f = await fixture(t, { legacyBinding: { projectId: "proj_alpha", threadId: "thr_old", createdAt: 12 } });
  f.threads.set("thr_old", makeThreadResponse({ id: "thr_old", projectId: "proj_alpha", pinnedAt: 100, createdAt: 12 }));

  assert.deepEqual(await f.open("proj_alpha"), { kind: "existing", threadId: "thr_old" });
  assert.equal(f.spawns.length, 0);
  const context = JSON.parse(textOf(await f.callTool("thr_old", "proj_alpha"))) as { project: { id: string } };
  assert.equal(context.project.id, "proj_alpha");

  f.host.bb.storage.migrate(f.host.bb.storage.database(), [LEGACY_MIGRATION]);
  assert.deepEqual(await f.open("proj_alpha"), { kind: "existing", threadId: "thr_old" });
});

test("archived and missing bindings explain the problem and are not silently replaced", async (t) => {
  const f = await fixture(t);
  const { threadId } = await f.start("proj_alpha", "Alpha first message");

  f.threads.set(threadId, { ...f.threads.get(threadId)!, archivedAt: 500 });
  await assert.rejects(f.open("proj_alpha"), /archived/i);
  await assert.rejects(f.callTool(threadId, "proj_alpha"), /archived/i);
  assert.equal(f.spawns.length, 1);

  f.threads.delete(threadId);
  await assert.rejects(f.open("proj_alpha"), /missing|no longer exists/i);
  assert.equal(f.spawns.length, 1);
});

test("a failed start releases its claim so the next attempt creates the EA", async (t) => {
  const f = await fixture(t);
  f.failBeforeHook(true);
  await assert.rejects(f.start("proj_alpha", "First try"), /provider unavailable/);
  assert.equal(f.spawns.length, 1);
  assert.deepEqual(await f.open("proj_alpha"), { kind: "start", projectId: "proj_alpha", projectName: "Alpha" });

  f.failBeforeHook(false);
  f.failAfterHook(true);
  await assert.rejects(f.start("proj_alpha", "Second try"), /dispatch failed/);
  assert.equal(f.spawns.length, 2);
  assert.deepEqual(await f.open("proj_alpha"), { kind: "start", projectId: "proj_alpha", projectName: "Alpha" });

  f.failAfterHook(false);
  const { threadId } = await f.start("proj_alpha", "Third try");
  assert.equal(f.spawns.length, 3);
  assert.deepEqual(await f.open("proj_alpha"), { kind: "existing", threadId });
});

test("starting rejects another project and an empty first message", async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    f.host.harness.behavior.callRpc("startProjectEa", {
      projectId: "proj_alpha",
      request: makeStartRequest("proj_beta", "Wrong project"),
    }) as Promise<unknown>,
    /own project|must be started/i,
  );
  assert.equal(f.spawns.length, 0);

  await assert.rejects(
    f.start("proj_alpha", "   "),
    /rpc input validation failed/i,
  );
  assert.equal(f.spawns.length, 0);
});
