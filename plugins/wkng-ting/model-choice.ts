// The provider, model and effort that a role of a spec works with, and whether it may.
import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { PROVIDER } from "./skill-thread.ts";

/** What bb's model picker returns. Its efforts are the model's own, so there are more than a ticket can name. */
export const modelChoice = z.object({
  providerId: z.string().min(1).max(200), model: z.string().min(1).max(200), reasoningLevel: z.string().min(1).max(50),
  serviceTier: z.string().min(1).max(50).optional(),
  /** The user confirmed that this role works without a sandbox, because its provider has none. Never set for one that has. */
  fullAccess: z.literal(true).optional(),
});
export type ModelChoice = z.infer<typeof modelChoice>;

/**
 * Versions from before providers could be chosen fail on any other provider, and with that the whole page. After a
 * rollback they find a Claude Code model that does not exist: they show it, and refuse to start with it.
 */
export const forStorage = (choice: ModelChoice) => choice.providerId === PROVIDER ? choice
  : { providerId: PROVIDER, model: `${choice.providerId}: ${choice.model}`.slice(0, 200), reasoningLevel: choice.reasoningLevel, real: choice };
/** What `forStorage` was given. */
export const fromStorage = (stored: unknown) => z.object({ real: modelChoice }).safeParse(stored).data?.real ?? stored;

export type Role = "builder" | "reviewer";
/** `boss`: the spec's own thread. It has no setting, because without a choice it is Claude Code with its own default model. */
export type SpecRole = "boss" | Role;
export const roleNames: Record<SpecRole, string> = { boss: "Boss", builder: "Builder", reviewer: "Reviewer" };
/** What each role of a spec without a choice of its own works with. */
export type ModelSettings = Record<Role, ModelChoice>;

/** How to start a thread with a choice that `requireModel` returned. Without a confirmed full access it stays in the workspace sandbox. */
export function execution({ fullAccess, ...choice }: ModelChoice) {
  return { ...choice, permissionMode: fullAccess ? "full" as const : "auto" as const };
}

type Capabilities = { capabilities: { permissionModes: readonly string[] } };
/** `accept-edits` asks before every shell command, so nothing could finish by itself with it. */
export const needsFullAccess = ({ capabilities: { permissionModes } }: Capabilities) => !permissionModes.includes("auto") && permissionModes.includes("full");

/** The user has to choose something else. Trying again does not help. */
export class ModelRefused extends Error {}

/** Where the work happens. Some providers offer other models in each checkout. */
export type Place = { hostId: string; projectId: string };
/** What to change about a choice that can't be used. */
type Advice = { model: string; effort: string; access: string };

const TRIES = 3;

/** Throws unless this provider, model and effort can work there now. Returns the choice to start with, see `execution`. */
export async function requireModel(bb: BbPluginApi, place: Place, choice: ModelChoice, advice: Advice): Promise<ModelChoice> {
  const { model, reasoningLevel } = choice;
  const found = await catalog(bb, place, choice);
  const allowed = requireAccess(found, choice, advice);
  const offered = [...found.models, ...found.selectedOnlyModels].find(m => m.model === model);
  if (!offered && found.modelLoadError) throw Error(`Ting could not check that ${model} is available (${found.modelLoadError.code}). Try again later.`);
  if (!offered) throw new ModelRefused(`${model} is not available any more. ${advice.model}`);
  const { reasoningDiscovery, supportedReasoningEfforts: levels } = offered;
  // A model without levels works the same with any effort: bb leaves it out.
  if (reasoningDiscovery === "known" && levels.length && !levels.some(e => e.reasoningEffort === reasoningLevel))
    throw new ModelRefused(`${model} does not support effort ${reasoningLevel}. ${advice.effort}`);
  return allowed;
}

/** The same for a thread that goes on with the model it has, so only its provider and access are checked. */
export async function requireAllowed(bb: BbPluginApi, place: Place, choice: ModelChoice, advice: Advice) {
  requireAccess(await catalog(bb, place, choice), choice, advice);
}

type Catalog = Awaited<ReturnType<typeof catalog>>;
function requireAccess({ providers, permissionCeiling }: Catalog, { fullAccess, ...choice }: ModelChoice, advice: Advice): ModelChoice {
  const provider = providers.find(p => p.id === choice.providerId);
  if (!provider?.available) throw new ModelRefused(`${provider?.displayName ?? choice.providerId} is not available on this machine. ${advice.model}`);
  const name = provider.displayName;
  if (provider.capabilities.permissionModes.includes("auto")) return choice;
  if (!needsFullAccess(provider)) throw new ModelRefused(`${name} can't work without asking you before every step. ${advice.model}`);
  if (!fullAccess) throw new ModelRefused(`${name} only works with full access, which you have not confirmed. ${advice.access}`);
  // bb would start the thread with less instead of refusing it.
  if (permissionCeiling !== "full") throw new ModelRefused(`${name} only works with full access, and this machine's permission limit in bb is ${permissionCeiling}. Raise the limit, or: ${advice.model}`);
  return { ...choice, fullAccess };
}

/** Only reads, so a failure that can pass is safe to try again. */
async function catalog(bb: BbPluginApi, place: Place, { providerId, model }: ModelChoice) {
  for (let tries = 1; ; tries++) {
    const last = tries === TRIES;
    try {
      const found = await bb.sdk.providers.models({ ...place, providerId, selectedModel: model, signal: AbortSignal.timeout(20_000) });
      if (last || !["timeout", "failed"].includes(found.modelLoadError?.code ?? "")) return found;
    } catch (error) {
      if (last) throw Error(`Ting could not check that ${model} is available. Try again later.`, { cause: error });
    }
    await new Promise(resolve => setTimeout(resolve, tries * 1000));
  }
}
