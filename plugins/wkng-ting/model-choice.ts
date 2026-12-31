// The provider, model and effort that a role of a spec works with.
import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { PROVIDER } from "./skill-thread.ts";

/** What bb's model picker returns. Its efforts are the model's own, so there are more than a ticket can name. */
export const modelChoice = z.object({
  providerId: z.literal(PROVIDER), model: z.string().min(1).max(200), reasoningLevel: z.string().min(1).max(50),
  serviceTier: z.string().min(1).max(50).optional(),
});
export type ModelChoice = z.infer<typeof modelChoice>;
export type Role = "builder" | "reviewer";
/** What each role of a spec without a choice of its own works with. */
export type ModelSettings = Record<Role, ModelChoice>;

/** The user has to choose something else. Trying again does not help. */
export class ModelRefused extends Error {}

const TRIES = 3;

/** Throws unless the machine offers this model with this effort now. `model` and `effort`: what to change about each. */
export async function requireModel(bb: BbPluginApi, hostId: string, choice: ModelChoice, advice: { model: string; effort: string }) {
  const { model, reasoningLevel } = choice;
  const { models, selectedOnlyModels, modelLoadError } = await catalog(bb, hostId, choice);
  const found = [...models, ...selectedOnlyModels].find(m => m.model === model);
  if (!found && modelLoadError) throw Error(`Ting could not check that ${model} is available (${modelLoadError.code}). Try again later.`);
  if (!found) throw new ModelRefused(`${model} is not available any more. ${advice.model}`);
  if (found.reasoningDiscovery === "known" && !found.supportedReasoningEfforts.some(e => e.reasoningEffort === reasoningLevel))
    throw new ModelRefused(`${model} does not support effort ${reasoningLevel}. ${advice.effort}`);
}

/** Only reads, so a failure that can pass is safe to try again. */
async function catalog(bb: BbPluginApi, hostId: string, { providerId, model }: ModelChoice) {
  for (let tries = 1; ; tries++) {
    const last = tries === TRIES;
    try {
      const found = await bb.sdk.providers.models({ hostId, providerId, selectedModel: model, signal: AbortSignal.timeout(20_000) });
      if (last || !["timeout", "failed"].includes(found.modelLoadError?.code ?? "")) return found;
    } catch (error) {
      if (last) throw Error(`Ting could not check that ${model} is available. Try again later.`, { cause: error });
    }
    await new Promise(resolve => setTimeout(resolve, tries * 1000));
  }
}
