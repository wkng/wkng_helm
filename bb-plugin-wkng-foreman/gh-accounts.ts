// The gh accounts logged in on this Mac, from `gh auth status --json hosts`.
import { z } from "zod";

const status = z.object({
  hosts: z.record(z.string(), z.array(z.object({ login: z.string(), active: z.boolean(), state: z.string() }))),
});

export const ghAccount = z.object({ login: z.string(), active: z.boolean(), ok: z.boolean() });
export type GhAccount = z.infer<typeof ghAccount>;

/** github.com accounts only; `ok` is false when gh can't use the account's token. Tokens are never read. */
export function parseGhAccounts(stdout: string): GhAccount[] {
  const { hosts } = status.parse(JSON.parse(stdout));
  return (hosts["github.com"] ?? []).map((a) => ({ login: a.login, active: a.active, ok: a.state === "success" }));
}
