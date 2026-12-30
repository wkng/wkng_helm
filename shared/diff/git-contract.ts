// Client copy of the parts of the bundled Git plugin's (`bb--git`) RPC
// contract these plugins read. Schemas mirror `bb plugin rpc inspect bb--git`;
// tags mirror the Git plugin's own so its invalidations refresh these reads.
// Shared code has no node_modules of its own, so each plugin hands in its zod
// and SDK: `createGitContract(z, defineRpcContract)`.
import type { defineRpcContract } from "@get-bb/plugin-sdk";
import type { z as Zod } from "zod";

export const GIT_PLUGIN_ID = "bb--git";

export type DiffTarget =
  | { type: "uncommitted" }
  | { type: "branch_committed"; mergeBaseBranch: string }
  | { type: "all"; mergeBaseBranch: string }
  | { type: "commit"; sha: string };

export type ChangedFile = {
  path: string;
  previousPath: string | null;
  changeKind: "added" | "modified" | "deleted" | "renamed" | "copied" | "type_changed";
  additions: number;
  deletions: number;
  binary: boolean;
  origin: "tracked" | "untracked";
  loadMode: "auto" | "on_demand" | "too_large";
  revision: string;
};

export type GitContract = ReturnType<typeof createGitContract>;

export function createGitContract(z: typeof Zod, define: typeof defineRpcContract) {
  const diffTargetSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("uncommitted") }),
    z.object({ type: z.literal("branch_committed"), mergeBaseBranch: z.string().min(1) }),
    z.object({ type: z.literal("all"), mergeBaseBranch: z.string().min(1) }),
    z.object({ type: z.literal("commit"), sha: z.string() }),
  ]);

  const failureSchema = z.object({ code: z.string(), message: z.string() });

  const changedFileSchema = z.object({
    path: z.string(),
    previousPath: z.string().nullable(),
    changeKind: z.enum(["added", "modified", "deleted", "renamed", "copied", "type_changed"]),
    additions: z.number(),
    deletions: z.number(),
    binary: z.boolean(),
    origin: z.enum(["tracked", "untracked"]),
    loadMode: z.enum(["auto", "on_demand", "too_large"]),
    revision: z.string(),
  });

  const filePatchSchema = z.object({
    path: z.string(),
    patch: z.string(),
    truncated: z.boolean(),
  });

  const notApplicableSchema = z.object({
    outcome: z.literal("not_applicable"),
    message: z.string(),
  });
  const unavailableSchema = z.object({
    outcome: z.literal("unavailable"),
    failure: failureSchema,
  });

  return define({
    status: {
      input: z.object({ keys: z.array(z.string()) }),
      output: z.record(
        z.string(),
        z.union([
          z.object({
            outcome: z.literal("available"),
            workspace: z.object({
              branch: z.object({
                currentBranch: z.string().nullable(),
                defaultBranch: z.string(),
              }),
              mergeBase: z
                .object({ mergeBaseBranch: z.string().nullable().optional() })
                .nullable()
                .optional(),
            }),
          }),
          notApplicableSchema,
          unavailableSchema,
          z.object({ outcome: z.literal("failed"), message: z.string() }),
        ]),
      ),
      keyTags: (key: string) => [`status:${key}`],
    },
    files: {
      input: z.object({
        environmentId: z.string(),
        target: diffTargetSchema,
        ignoreWhitespace: z.boolean(),
      }),
      output: z.union([
        z.object({
          outcome: z.literal("available"),
          files: z.array(changedFileSchema),
          truncated: z.boolean(),
          shortstat: z.string(),
          mergeBaseRef: z.string().nullable(),
          initialPatches: z.array(filePatchSchema),
        }),
        notApplicableSchema,
        unavailableSchema,
      ]),
      tags: ({ environmentId }: { environmentId: string }) => [`files:${environmentId}`],
    },
    patches: {
      input: z.object({ keys: z.array(z.string()) }),
      output: z.record(
        z.string(),
        z.union([
          z.object({ outcome: z.literal("available"), patch: filePatchSchema }),
          notApplicableSchema,
          unavailableSchema,
        ]),
      ),
    },
    viewed: {
      input: z.object({ environmentId: z.string(), target: diffTargetSchema }),
      output: z.object({ files: z.array(z.object({ path: z.string(), revision: z.string() })) }),
      tags: ({ environmentId }: { environmentId: string }) => [`viewed:${environmentId}`],
    },
    markViewed: {
      input: z.object({
        environmentId: z.string(),
        target: diffTargetSchema,
        path: z.string(),
        revision: z.string(),
      }),
      output: z.object({ ok: z.literal(true) }),
    },
    clearViewed: {
      input: z.object({
        environmentId: z.string(),
        target: diffTargetSchema,
        path: z.string().optional(),
      }),
      output: z.object({ ok: z.literal(true) }),
    },
    setMergeBase: {
      input: z.object({ environmentId: z.string(), mergeBaseBranch: z.string().nullable() }),
      output: z.union([
        z.object({ ok: z.literal(true) }),
        z.object({
          ok: z.literal(false),
          environmentStatus: z.enum(["creating", "provisioning", "ready", "error", "destroyed"]),
        }),
      ]),
    },
  });
}

/**
 * Key for the Git plugin's keyed `patches` read. Mirrors its
 * `gitPatchKey`, which parses `JSON.parse(key)` as this tuple.
 */
export function gitPatchKey(
  environmentId: string,
  target: DiffTarget,
  ignoreWhitespace: boolean,
  file: Pick<ChangedFile, "path" | "revision">,
): string {
  return JSON.stringify([environmentId, target, ignoreWhitespace, file.path, file.revision]);
}
