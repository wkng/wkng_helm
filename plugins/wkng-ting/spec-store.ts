import { z } from "zod";

const specState = z.object({
  project: z.string(),
  spec: z.string(),
  repository: z.string(),
  base: z.string(),
  branch: z.string(),
  environmentId: z.string(),
  specThreadId: z.string(),
  // True across a lost GitHub response or a failed PR number write.
  openingPr: z.boolean().optional(),
  prNumber: z.number().int().positive().nullable(),
  lastTicketCommit: z.string().min(1).nullable(),
});
export type SpecState = z.infer<typeof specState>;
export type SpecKey = Pick<SpecState, "project" | "spec">;

const storageKey = ({ project, spec }: SpecKey) => `spec:${project}:${spec}`;

export function createSpecStore(kv: {
  get(key: string): Promise<unknown>;
  set(key: string, value: SpecState): Promise<void>;
  delete(key: string): Promise<void>;
}) {
  return {
    remove: (key: SpecKey) => kv.delete(storageKey(key)),
    async read(key: SpecKey): Promise<SpecState | null> {
      const raw = await kv.get(storageKey(key));
      return raw == null ? null : specState.parse(raw);
    },
    async save(state: SpecState) {
      await kv.set(storageKey(state), state);
    },
  };
}
