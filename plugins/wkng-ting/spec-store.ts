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
  /** Most recent planning or ticket commit published by Ting. */
  expectedTip: z.string().min(1).optional(),
  lastTicketCommit: z.string().min(1).nullable(),
});
export type SpecState = z.infer<typeof specState>;
export type SpecKey = Pick<SpecState, "project" | "spec">;

const storageKey = ({ project, spec }: SpecKey) => `spec:${project}:${spec}`;

export function createSpecStore(kv: {
  list(prefix: string): Promise<string[]>;
  get(key: string): Promise<unknown>;
  set(key: string, value: SpecState): Promise<void>;
  delete(key: string): Promise<void>;
}) {
  async function load(key: string) {
    const raw = await kv.get(key);
    return raw == null ? null : specState.parse(raw);
  }

  return {
    async list(project?: string) {
      const keys = await kv.list(project === undefined ? "spec:" : `spec:${project}:`);
      return (await Promise.all(keys.map(load))).filter(s => s !== null);
    },
    remove: (key: SpecKey) => kv.delete(storageKey(key)),
    read: (key: SpecKey) => load(storageKey(key)),
    async save(state: SpecState) {
      await kv.set(storageKey(state), state);
    },
  };
}
