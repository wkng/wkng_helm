import type { BbPluginApi, PluginAgentToolContext, PluginAgentToolResult } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { asProjectId, asThreadId, createBindingStore, migrations } from "./binding-store.ts";
import { createConfigService } from "./config-service.ts";
import { configMigrations, createConfigStore } from "./config-store.ts";
import {
  createEaService,
  EA_CONFIG_PROFILE_TOOL,
  EA_CONFIG_PROVIDER_TOOL,
  EA_CONFIG_READ_TOOL,
  EA_CONFIG_RESET_TOOL,
  EA_TOOL,
} from "./ea-service.ts";
import { configTag, profileIdSchema, profileSkillsSchema, selectionSchema } from "./profile-config.ts";
import { rpcContract } from "./rpc.ts";

function jsonResult(value: unknown): PluginAgentToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

export default function plugin(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, [...migrations, ...configMigrations]);
  const store = createBindingStore(db);
  store.clearStaleClaims();
  const configStore = createConfigStore(db);
  const changed = (projectId: ReturnType<typeof asProjectId>) => bb.rpc.experimental_invalidate([configTag(projectId)]);
  const configService = createConfigService({ store: configStore, bindings: store, db, sdk: bb.sdk, changed });
  const service = createEaService(store, bb.sdk, configService);

  bb.rpc.register(rpcContract, {
    openProjectEa: (input) => service.open(asProjectId(input.projectId)),
    startProjectEa: async (input) => {
      const result = await service.start(asProjectId(input.projectId), input.request);
      return { threadId: result.threadId };
    },
    config: (input) => configService.read(asProjectId(input.projectId)),
    saveProjectProvider: (input) =>
      configService.saveProjectProvider(asProjectId(input.projectId), input.selection, input.confirmReplaceEa ?? false),
    saveProfile: (input) =>
      configService.saveProfile(asProjectId(input.projectId), input.profile, input.override, input.skills, input.confirmReplaceEa ?? false),
    resetProfile: (input) =>
      configService.resetProfile(asProjectId(input.projectId), input.profile, input.confirmReplaceEa ?? false),
  });

  bb.agents.configure((context) => service.configure(context));
  bb.experimental_hooks.on("message.dispatch", (context) => service.bindStart(context));

  async function boundProject(context: PluginAgentToolContext) {
    const { binding } = await service.requireBoundEa(asThreadId(context.threadId), asProjectId(context.projectId));
    return binding.projectId;
  }

  bb.agents.registerTool({
    name: EA_TOOL,
    description: "Read the bb project context bound to this thread's project EA. Only the bound project EA thread can use it.",
    instructions: `Use ${EA_TOOL} when you need the bound project's id and name. It is available only in the bound project EA thread, never in forks or unrelated threads.`,
    parameters: z.object({}).strict(),
    async execute(_params, context) {
      const payload = await service.readContext(asThreadId(context.threadId), asProjectId(context.projectId));
      return jsonResult(payload);
    },
  });

  bb.agents.registerTool({
    name: EA_CONFIG_READ_TOOL,
    description: "Read this project's provider, models, efforts, invocable skills and effective agent profiles.",
    instructions: `Use ${EA_CONFIG_READ_TOOL} to show the project's provider defaults, each profile's effective selection and inherited or overridden settings, and which skills are unavailable or person-only.`,
    parameters: z.object({}).strict(),
    async execute(_params, context) {
      const projectId = await boundProject(context);
      return jsonResult(await configService.read(projectId));
    },
  });

  bb.agents.registerTool({
    name: EA_CONFIG_PROVIDER_TOOL,
    description: "Set this project's default provider, model and reasoning effort after validating them.",
    instructions: `Use ${EA_CONFIG_PROVIDER_TOOL} only for the bound project. Validate the choice first; never silently substitute a provider, model, effort or skill. A change that replaces the EA thread needs the user's confirmation in Project EA: configure.`,
    parameters: z.object({ selection: selectionSchema }).strict(),
    async execute(params, context) {
      const projectId = await boundProject(context);
      return jsonResult(await configService.saveProjectProvider(projectId, params.selection, false));
    },
  });

  bb.agents.registerTool({
    name: EA_CONFIG_PROFILE_TOOL,
    description: "Set one agent profile's provider/model/effort override and its skill choices.",
    instructions: `Use ${EA_CONFIG_PROFILE_TOOL} only for the bound project. Pass null override to inherit the project provider. Skills are checked for installation and compatibility with the profile's effective provider; explain unavailable or person-only skills instead of replacing them. A change that replaces the EA thread needs the user's confirmation in Project EA: configure.`,
    parameters: z.object({
      profile: profileIdSchema,
      override: selectionSchema.nullable(),
      skills: profileSkillsSchema,
    }).strict(),
    async execute(params, context) {
      const projectId = await boundProject(context);
      return jsonResult(await configService.saveProfile(projectId, params.profile, params.override, params.skills, false));
    },
  });

  bb.agents.registerTool({
    name: EA_CONFIG_RESET_TOOL,
    description: "Return one agent profile to inheriting the project provider, model and effort.",
    instructions: `Use ${EA_CONFIG_RESET_TOOL} only for the bound project to clear a profile override. It keeps the profile's skills. A change that replaces the EA thread needs the user's confirmation in Project EA: configure.`,
    parameters: z.object({ profile: profileIdSchema }).strict(),
    async execute(params, context) {
      const projectId = await boundProject(context);
      return jsonResult(await configService.resetProfile(projectId, params.profile, false));
    },
  });

  bb.log.info("loaded");
}
