import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { experimental_BbHttpError, type BbPluginApi, type PluginAgentToolResult } from "@get-bb/plugin-sdk";
import type { NewThreadRequest } from "@get-bb/plugin-sdk/app";
import { createFakePluginHost, makePluginAgentConfigurationContext, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";
import type { ConfigView } from "../profile-config.ts";

const PLUGIN_ID = "wkng-ea";
const TOOLS = ["ea_project_context", "ea_project_config", "ea_set_project_provider", "ea_set_profile", "ea_reset_profile"];
const LEGACY_MIGRATION = `CREATE TABLE ea_bindings (
    project_id TEXT PRIMARY KEY,
    thread_id TEXT UNIQUE,
    created_at INTEGER NOT NULL
  )`;

type Thread = ReturnType<typeof makeThreadResponse>;
type SpawnArgs = Parameters<BbPluginApi["sdk"]["threads"]["spawn"]>[0];
type Selection = { providerId: string; model: string; reasoningLevel: string };

const missing = (code: string, message: string) =>
  new experimental_BbHttpError({ body: null, code, message, status: 404 });

function toolView(result: PluginAgentToolResult): ConfigView {
  if (typeof result === "string") return JSON.parse(result) as ConfigView;
  const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
  return JSON.parse(text) as ConfigView;
}

type SkillFixture = { name: string; providers: string[]; userOnly?: boolean };

const skillCatalog: SkillFixture[] = [
  { name: "tdd", providers: ["claude-code", "codex"] },
  { name: "claude-only", providers: ["claude-code"] },
  { name: "motion-skill", providers: [] },
  { name: "deploy", providers: ["claude-code", "codex"], userOnly: true },
];

const providers = [
  {
    id: "codex", displayName: "Codex", available: true,
    capabilities: { permissionModes: ["accept-edits", "auto", "full"], modelCatalogScope: "host" },
  },
  {
    id: "claude-code", displayName: "Claude Code", available: true,
    capabilities: { permissionModes: ["accept-edits", "auto", "full"], modelCatalogScope: "host" },
  },
  {
    id: "cursor", displayName: "Cursor", available: true,
    capabilities: { permissionModes: ["accept-edits", "auto"], modelCatalogScope: "host" },
  },
  {
    id: "gemini", displayName: "Gemini", available: false,
    capabilities: { permissionModes: ["accept-edits", "auto"], modelCatalogScope: "host" },
  },
];

const modelList: Record<string, Array<{ model: string; displayName: string; efforts: string[]; defaultEffort: string }>> = {
  codex: [
    { model: "gpt-5", displayName: "GPT-5", efforts: ["low", "medium", "high"], defaultEffort: "medium" },
    { model: "gpt-5-mini", displayName: "GPT-5 mini", efforts: ["low", "medium"], defaultEffort: "low" },
  ],
  "claude-code": [
    { model: "claude-opus", displayName: "Claude Opus", efforts: ["low", "medium", "high"], defaultEffort: "high" },
  ],
  cursor: [
    { model: "cursor-1", displayName: "Cursor 1", efforts: ["low", "medium"], defaultEffort: "medium" },
  ],
  gemini: [],
};

function makeStartRequest(
  projectId: string,
  selection: Selection,
  text = "Plan the release",
  permissionMode: NewThreadRequest["permissionMode"] = "auto",
): NewThreadRequest {
  return {
    projectId,
    providerId: selection.providerId,
    model: selection.model,
    reasoningLevel: selection.reasoningLevel,
    permissionMode,
    executionInputSources: {
      providerId: "explicit", model: "explicit", reasoningLevel: "explicit", permissionMode: "explicit",
    },
    environment: { type: "project-default" },
    input: [{ type: "text", text, mentions: [] }],
  };
}

async function fixture(t: TestContext, options: { legacyBinding?: { projectId: string; threadId: string; createdAt: number } } = {}) {
  const projects = new Map([
    ["proj_alpha", { id: "proj_alpha", name: "Alpha", kind: "standard", sources: [], createdAt: 0, updatedAt: 0, gitRemoteUrl: null }],
    ["proj_beta", { id: "proj_beta", name: "Beta", kind: "standard", sources: [], createdAt: 0, updatedAt: 0, gitRemoteUrl: null }],
  ]);
  const threads = new Map<string, Thread>();
  const spawns: SpawnArgs[] = [];
  const firstTurns: Array<{ threadId: string; tools: string[]; instructions: string | null }> = [];
  const available = new Map(providers.map((provider) => [provider.id, provider.available]));
  let skills = skillCatalog;
  let spawnFailure: string | null = null;
  let nextId = 0;
  let host: ReturnType<typeof createFakePluginHost>;

  const providerInfo = () => providers.map((provider) => ({ ...provider, available: available.get(provider.id) ?? false }));
  const modelRows = (providerId: string) => (modelList[providerId] ?? []).map((model) => ({
    id: model.model, model: model.model, displayName: model.displayName, description: `${model.displayName} model`,
    isDefault: model.model === modelList[providerId]?.[0]?.model, reasoningDiscovery: "known",
    defaultReasoningEffort: model.defaultEffort,
    supportedReasoningEfforts: model.efforts.map((effort) => ({ reasoningEffort: effort, description: effort })),
  }));

  const sdk = {
    projects: {
      get: async ({ projectId }: { projectId: string }) => {
        const project = projects.get(projectId);
        if (!project) throw missing("not_found", "Project not found");
        return project;
      },
    },
    providers: {
      list: async () => providerInfo(),
      models: async ({ providerId }: { providerId?: string } = {}) => ({
        providers: providerInfo(), selectedOnlyModels: [], permissionCeiling: "auto", modelLoadError: null,
        models: providerId ? modelRows(providerId) : Object.keys(modelList).flatMap(modelRows),
      }),
    },
    skills: {
      list: async () => ({
        skills: skills.map((skill) => ({
          id: skill.name, name: skill.name, description: `About ${skill.name}`, scope: "plugin", providers: skill.providers,
        })),
      }),
      getContent: async ({ skillId }: { skillId: string }) => ({
        content: `---\nname: ${skillId}\n${skills.find((skill) => skill.name === skillId)?.userOnly ? "disable-model-invocation: true\n" : ""}---\n`,
        revision: "1",
      }),
    },
    threads: {
      spawn: async (args: SpawnArgs) => {
        if (spawnFailure !== null) throw new Error(spawnFailure);
        spawns.push(args);
        const project = projects.get(args.projectId)!;
        const id = `thr_ea_${++nextId}`;
        const thread = makeThreadResponse({
          id, projectId: args.projectId, providerId: args.providerId, title: args.title ?? null,
          pinnedAt: args.pinned ? 100 + nextId : null, createdAt: 100 + nextId,
        });
        threads.set(id, thread);
        const hook = host.harness.registrations.hooks["message.dispatch"];
        if (hook) {
          const decision = await hook({
            thread, project: { id: project.id, name: project.name },
            experimental_submission: args.pluginSubmission ?? null,
          } as Parameters<typeof hook>[0]);
          if (decision.action === "reject") throw new Error(decision.message);
        }
        const configuration = await host.harness.behavior.resolveAgentConfiguration(makePluginAgentConfigurationContext({
          thread: { id, title: args.title ?? null, sourceThreadId: null },
          project: { id: project.id, name: project.name },
        }));
        firstTurns.push({ threadId: id, tools: configuration.tools.map((tool) => tool.name), instructions: configuration.instructions });
        return thread;
      },
      get: async ({ threadId }: { threadId: string }) => {
        const thread = threads.get(threadId);
        if (!thread) throw missing("thread_not_found", "Thread not found");
        return thread;
      },
      pin: async ({ threadId }: { threadId: string }) => {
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
    firstTurns,
    setAvailable(providerId: string, value: boolean) { available.set(providerId, value); },
    setSkills(next: SkillFixture[]) { skills = next; },
    setSpawnFailure(message: string | null) { spawnFailure = message; },
    config(projectId: string) {
      return host.harness.behavior.callRpc("config", { projectId }) as Promise<ConfigView>;
    },
    saveProjectProvider(projectId: string, selection: Selection, confirmReplaceEa?: boolean) {
      return host.harness.behavior.callRpc("saveProjectProvider", { projectId, selection, ...(confirmReplaceEa === undefined ? {} : { confirmReplaceEa }) }) as Promise<ConfigView>;
    },
    saveProfile(projectId: string, profile: string, override: Selection | null, skills: string[], confirmReplaceEa?: boolean) {
      return host.harness.behavior.callRpc("saveProfile", { projectId, profile, override, skills, ...(confirmReplaceEa === undefined ? {} : { confirmReplaceEa }) }) as Promise<ConfigView>;
    },
    resetProfile(projectId: string, profile: string, confirmReplaceEa?: boolean) {
      return host.harness.behavior.callRpc("resetProfile", { projectId, profile, ...(confirmReplaceEa === undefined ? {} : { confirmReplaceEa }) }) as Promise<ConfigView>;
    },
    start(projectId: string, selection: Selection, text = "Plan the release", permissionMode?: NewThreadRequest["permissionMode"]) {
      return host.harness.behavior.callRpc("startProjectEa", {
        projectId, request: makeStartRequest(projectId, selection, text, permissionMode),
      }) as Promise<{ threadId: string }>;
    },
    open(projectId: string) {
      return host.harness.behavior.callRpc("openProjectEa", { projectId }) as Promise<
        { kind: "existing"; threadId: string } | { kind: "start"; projectId: string; projectName: string }
      >;
    },
    configure(threadId: string, projectId: string) {
      return host.harness.behavior.resolveAgentConfiguration(makePluginAgentConfigurationContext({
        thread: { id: threadId }, project: { id: projectId, name: projectId === "proj_alpha" ? "Alpha" : "Beta" },
      }));
    },
    callTool(name: string, input: unknown, threadId: string, projectId: string) {
      return host.harness.behavior.callAgentTool(name, input, { threadId, projectId });
    },
    async reload() {
      host = await host.harness.lifecycle.reload(plugin);
    },
  };
  return api;
}

const CODEX: Selection = { providerId: "codex", model: "gpt-5", reasoningLevel: "medium" };
const CODEX_MINI: Selection = { providerId: "codex", model: "gpt-5-mini", reasoningLevel: "low" };
const CLAUDE: Selection = { providerId: "claude-code", model: "claude-opus", reasoningLevel: "high" };
const CURSOR: Selection = { providerId: "cursor", model: "cursor-1", reasoningLevel: "medium" };

test("discovers providers, models, efforts and invocable skills for a project", async (t) => {
  const f = await fixture(t);
  const view = await f.config("proj_alpha");
  assert.equal(f.spawns.length, 0);

  const codex = view.providers.find((provider) => provider.id === "codex");
  assert.equal(codex?.available, true);
  assert.deepEqual(codex?.models.map((model) => model.id), ["gpt-5", "gpt-5-mini"]);
  assert.deepEqual(codex?.models[0]?.efforts.map((effort) => effort.id), ["low", "medium", "high"]);
  assert.equal(view.providers.find((provider) => provider.id === "gemini")?.available, false);

  const skills = Object.fromEntries(view.skills.map((skill) => [skill.name, skill]));
  assert.deepEqual(skills.tdd?.providers, ["claude-code", "codex"]);
  assert.equal(skills.deploy?.userOnly, true);
  assert.equal(skills.tdd?.userOnly, false);
  assert.deepEqual(view.profiles.map((profile) => profile.id), ["ea", "planner", "ui", "motion", "builder", "reviewer"]);
  assert.deepEqual(view.profiles.map((profile) => profile.label), ["EA", "Planner", "UI", "Motion", "Builder", "Reviewer"]);
  assert.ok(view.profiles.every((profile) => profile.source === "none" && profile.selection === null));
  assert.deepEqual(view.ea, { threadId: null, status: "unbound", providerId: null, active: null });
});

test("keeps independent project defaults, an agent override and returns the agent to inheritance", async (t) => {
  const f = await fixture(t);
  await f.saveProjectProvider("proj_alpha", CODEX);
  await f.saveProjectProvider("proj_beta", CLAUDE);

  const alpha = await f.config("proj_alpha");
  const beta = await f.config("proj_beta");
  assert.deepEqual(alpha.projectProvider, CODEX);
  assert.deepEqual(beta.projectProvider, CLAUDE);
  assert.ok(alpha.profiles.every((profile) => profile.selection?.providerId === "codex" && profile.source === "project"));

  const overridden = await f.saveProfile("proj_alpha", "builder", CLAUDE, ["tdd"]);
  const builder = overridden.profiles.find((profile) => profile.id === "builder")!;
  assert.deepEqual([builder.source, builder.inherited, builder.selection, builder.skills], ["override", false, CLAUDE, ["tdd"]]);
  assert.equal(overridden.profiles.find((profile) => profile.id === "planner")?.selection?.providerId, "codex");
  assert.equal((await f.config("proj_beta")).profiles.find((profile) => profile.id === "builder")?.selection?.providerId, "claude-code");

  await f.reload();
  assert.deepEqual((await f.config("proj_alpha")).projectProvider, CODEX);
  assert.deepEqual((await f.config("proj_beta")).projectProvider, CLAUDE);

  const reset = await f.resetProfile("proj_alpha", "builder");
  const inherited = reset.profiles.find((profile) => profile.id === "builder")!;
  assert.deepEqual([inherited.source, inherited.inherited, inherited.selection, inherited.skills], ["project", true, CODEX, ["tdd"]]);
});

test("validates provider, model, effort and skill choices on save without substituting", async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.saveProjectProvider("proj_alpha", { providerId: "missing", model: "x", reasoningLevel: "medium" }), /not available/i);
  await assert.rejects(f.saveProjectProvider("proj_alpha", { providerId: "codex", model: "missing", reasoningLevel: "medium" }), /not supported by Codex/i);
  await assert.rejects(f.saveProjectProvider("proj_alpha", { providerId: "codex", model: "gpt-5", reasoningLevel: "max" }), /does not support effort "max".*low, medium, high/i);
  await assert.rejects(f.saveProjectProvider("proj_alpha", { providerId: "gemini", model: "g", reasoningLevel: "medium" }), /not available on this machine/i);
  assert.equal((await f.config("proj_alpha")).projectProvider, null);

  await f.saveProjectProvider("proj_alpha", CODEX);
  await assert.rejects(f.saveProfile("proj_alpha", "builder", null, ["deploy"]), /only be started by a person/i);
  await assert.rejects(f.saveProfile("proj_alpha", "builder", null, ["claude-only"]), /not available for Codex.*Claude Code/i);
  await assert.rejects(f.saveProfile("proj_alpha", "builder", null, ["missing-skill"]), /not installed in this project/i);
  const unchanged = await f.config("proj_alpha");
  assert.deepEqual(unchanged.profiles.find((profile) => profile.id === "builder")?.skills, []);

  const chosen = await f.saveProfile("proj_alpha", "builder", CLAUDE, ["claude-only", "tdd", "motion-skill"]);
  const builder = chosen.profiles.find((profile) => profile.id === "builder")!;
  assert.deepEqual(builder.selection, CLAUDE);
  assert.deepEqual(builder.skills, ["claude-only", "tdd", "motion-skill"]);
  assert.deepEqual(builder.skillIssues, []);
});

test("refuses skills that stop matching when the project provider changes", async (t) => {
  const f = await fixture(t);
  await f.saveProjectProvider("proj_alpha", CLAUDE);
  await f.saveProfile("proj_alpha", "ui", null, ["claude-only"]);

  await assert.rejects(f.saveProjectProvider("proj_alpha", CODEX), /UI: Skill "claude-only" is not available for Codex/i);
  const view = await f.config("proj_alpha");
  assert.deepEqual(view.projectProvider, CLAUDE);
  assert.deepEqual(view.profiles.find((profile) => profile.id === "ui")?.skills, ["claude-only"]);
});

test("launches EA with its effective selection and skills, then applies changes only to new sessions", async (t) => {
  const f = await fixture(t);
  await f.saveProjectProvider("proj_alpha", CODEX);
  await f.saveProfile("proj_alpha", "ea", null, ["tdd"]);
  const first = await f.start("proj_alpha", CODEX, "First message");

  const spawn = f.spawns[0]!;
  assert.deepEqual([spawn.providerId, spawn.model, spawn.reasoningLevel], ["codex", "gpt-5", "medium"]);
  assert.match(f.firstTurns[0]!.instructions ?? "", /Launched with provider "codex", model "gpt-5" and effort "medium"/);
  assert.match(f.firstTurns[0]!.instructions ?? "", /"tdd"/);
  assert.deepEqual(f.firstTurns[0]!.tools, TOOLS);

  const started = await f.config("proj_alpha");
  assert.equal(started.ea.status, "bound");
  assert.equal(started.ea.threadId, first.threadId);
  assert.deepEqual(started.ea.active?.selection, CODEX);
  assert.deepEqual(started.ea.active?.skills, ["tdd"]);

  const updated = await f.saveProjectProvider("proj_alpha", CODEX_MINI);
  assert.deepEqual(updated.projectProvider, CODEX_MINI);
  assert.deepEqual(updated.profiles.find((profile) => profile.id === "planner")?.selection, CODEX_MINI);
  assert.deepEqual(updated.ea.active?.selection, CODEX);
  assert.equal(updated.ea.status, "bound");

  await assert.rejects(f.saveProjectProvider("proj_alpha", CLAUDE), /replaces its thread.*old conversation stays as an ordinary thread.*Confirm the EA replacement/is);
  assert.equal((await f.config("proj_alpha")).ea.threadId, first.threadId);

  const replaced = await f.saveProjectProvider("proj_alpha", CLAUDE, true);
  assert.deepEqual(replaced.projectProvider, CLAUDE);
  assert.equal(replaced.ea.status, "unbound");
  assert.equal(replaced.ea.threadId, null);
  assert.ok(f.threads.has(first.threadId));
  assert.deepEqual((await f.configure(first.threadId, "proj_alpha")).tools, []);
  assert.deepEqual(await f.open("proj_alpha"), { kind: "start", projectId: "proj_alpha", projectName: "Alpha" });

  const second = await f.start("proj_alpha", CLAUDE, "New EA conversation");
  assert.notEqual(second.threadId, first.threadId);
  const nextSpawn = f.spawns.at(-1)!;
  assert.deepEqual([nextSpawn.providerId, nextSpawn.model, nextSpawn.reasoningLevel], ["claude-code", "claude-opus", "high"]);
  const after = await f.config("proj_alpha");
  assert.equal(after.ea.threadId, second.threadId);
  assert.deepEqual(after.ea.active?.selection, CLAUDE);
});

test("a project provider change does not replace the EA when an EA override keeps its provider", async (t) => {
  const f = await fixture(t);
  await f.saveProjectProvider("proj_alpha", CODEX);
  await f.saveProfile("proj_alpha", "ea", CLAUDE, []);
  const { threadId } = await f.start("proj_alpha", CLAUDE);

  const changed = await f.saveProjectProvider("proj_alpha", CURSOR);
  assert.deepEqual(changed.projectProvider, CURSOR);
  assert.equal(changed.ea.status, "bound");
  assert.equal(changed.ea.threadId, threadId);
  assert.deepEqual(changed.ea.active?.selection, CLAUDE);
});

test("launch refuses a mismatched or unavailable effective selection and invokes nothing", async (t) => {
  const f = await fixture(t);
  await f.saveProjectProvider("proj_alpha", CODEX);
  await assert.rejects(f.start("proj_alpha", CLAUDE), /configured for Codex.*GPT-5.*medium/i);
  assert.equal(f.spawns.length, 0);

  f.setAvailable("codex", false);
  await assert.rejects(f.start("proj_alpha", CODEX), /Codex is not available on this machine/i);
  assert.equal(f.spawns.length, 0);

  const g = await fixture(t);
  await g.saveProjectProvider("proj_alpha", CODEX);
  await g.saveProfile("proj_alpha", "ea", null, ["tdd"]);
  g.setSkills(skillCatalog.filter((skill) => skill.name !== "tdd"));
  await assert.rejects(g.start("proj_alpha", CODEX), /Skill "tdd" is not installed in this project/i);
  assert.equal(g.spawns.length, 0);

  const h = await fixture(t);
  await h.saveProjectProvider("proj_alpha", CURSOR);
  await assert.rejects(h.start("proj_alpha", CURSOR, "Full access", "full"), /Cursor does not support permission mode "full"/);
  assert.equal(h.spawns.length, 0);
});

test("a failed first EA launch leaves the project provider unset so another selection can start", async (t) => {
  const f = await fixture(t);
  f.setSpawnFailure("provider unavailable");
  await assert.rejects(f.start("proj_alpha", CODEX), /provider unavailable/);
  assert.equal((await f.config("proj_alpha")).projectProvider, null);
  assert.equal(f.spawns.length, 0);

  f.setSpawnFailure(null);
  const { threadId } = await f.start("proj_alpha", CLAUDE);
  const view = await f.config("proj_alpha");
  assert.deepEqual(view.projectProvider, CLAUDE);
  assert.equal(view.ea.threadId, threadId);
});

test("a legacy EA thread launched before profile skills keeps its empty skill selection", async (t) => {
  const f = await fixture(t, { legacyBinding: { projectId: "proj_alpha", threadId: "thr_old", createdAt: 12 } });
  f.threads.set("thr_old", makeThreadResponse({
    id: "thr_old", projectId: "proj_alpha", providerId: "codex", pinnedAt: 100, createdAt: 12,
  }));
  await f.saveProjectProvider("proj_alpha", CODEX);
  await f.saveProfile("proj_alpha", "ea", null, ["tdd"]);
  const configured = await f.configure("thr_old", "proj_alpha");
  assert.ok(configured.tools.map((tool) => tool.name).includes("ea_project_context"));
  assert.doesNotMatch(configured.instructions ?? "", /Your profile skills/);
  assert.doesNotMatch(configured.instructions ?? "", /"tdd"/);
});

test("EA configuration tools change only the bound project and never confirm a provider replacement", async (t) => {
  const f = await fixture(t);
  await f.saveProjectProvider("proj_alpha", CODEX);
  await f.saveProjectProvider("proj_beta", CLAUDE);
  const alpha = await f.start("proj_alpha", CODEX);
  const beta = await f.start("proj_beta", CLAUDE);

  const read = toolView(await f.callTool("ea_project_config", {}, alpha.threadId, "proj_alpha"));
  assert.equal(read.project.id, "proj_alpha");
  assert.deepEqual(read.projectProvider, CODEX);

  await f.callTool("ea_set_profile", { profile: "builder", override: CLAUDE, skills: ["tdd"] }, alpha.threadId, "proj_alpha");
  const alphaView = await f.config("proj_alpha");
  assert.equal(alphaView.profiles.find((profile) => profile.id === "builder")?.selection?.providerId, "claude-code");
  const betaView = await f.config("proj_beta");
  assert.equal(betaView.profiles.find((profile) => profile.id === "builder")?.source, "project");
  assert.equal(betaView.profiles.find((profile) => profile.id === "builder")?.selection?.providerId, "claude-code");
  assert.equal(betaView.profiles.find((profile) => profile.id === "builder")?.skills.length, 0);

  await assert.rejects(
    f.callTool("ea_set_project_provider", { selection: CLAUDE }, alpha.threadId, "proj_alpha"),
    /Confirm the EA replacement/i,
  );
  assert.deepEqual((await f.config("proj_alpha")).projectProvider, CODEX);

  await f.callTool("ea_set_profile", { profile: "builder", override: null, skills: [] }, alpha.threadId, "proj_alpha");
  await assert.rejects(
    f.callTool("ea_set_profile", { profile: "builder", override: null, skills: ["deploy"] }, alpha.threadId, "proj_alpha"),
    /only be started by a person/i,
  );
  await assert.rejects(f.callTool("ea_project_config", {}, "thr_unrelated", "proj_alpha"), /not bound/i);
  await assert.rejects(f.callTool("ea_set_profile", { profile: "builder", override: null, skills: [] }, alpha.threadId, "proj_beta"), /different project/i);
  assert.equal((await f.config("proj_beta")).profiles.find((profile) => profile.id === "builder")?.source, "project");

  const betaAfter = toolView(await f.callTool("ea_reset_profile", { profile: "builder" }, beta.threadId, "proj_beta"));
  assert.equal(betaAfter.project.id, "proj_beta");
  assert.deepEqual(betaAfter.projectProvider, CLAUDE);
});
