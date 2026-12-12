import * as z from "zod/mini";

const scope = z.enum(["Session", "Weekly", "both"]);
export const credit = z.object({ id: z.string(), scope, expiresAt: z.nullable(z.number()) });
export const summary = z.object({ count: z.int(), credits: z.array(credit) });
export const outcome = z.enum(["reset", "nothingToReset", "noCredit", "alreadyRedeemed", "changed"]);
export type Credit = z.infer<typeof credit>;
export type Balance = z.infer<typeof summary>;
export type WindowName = Exclude<Credit["scope"], "both">;

const login = z.object({ account: z.object({ type: z.literal("chatgpt"), email: z.string() }) });
const snapshot = z.object({
  accountId: z.string(),
  rateLimitResetCredits: z.object({
    availableCount: z.int(),
    credits: z.nullable(z.array(z.object({
      id: z.string(), title: z.nullable(z.string()), status: z.string(),
      resetType: z.string(), expiresAt: z.nullable(z.int()),
    }))),
  }),
});

// Codex accepts a credit ID, never a target window. Only offer direct redemption
// for explicit coverage. Unrecognized or missing titles stay in Codex settings.
function coverage(title: string | null) {
  switch (title?.trim().toLowerCase()) {
    case "full reset (weekly + 5 hr)": return "both";
    case "5-hour reset": return "Session";
    case "weekly reset": return "Weekly";
  }
}

export function balance(expected: { accountKey: string; email: string }, user: unknown, data: unknown): Balance | null {
  const account = login.safeParse(user).data?.account;
  const usage = snapshot.safeParse(data).data;
  if (!usage?.accountId || !account?.email || account.email !== expected.email ||
      expected.accountKey !== "openai:chatgpt:" + usage.accountId) return null;
  const { availableCount: count, credits } = usage.rateLimitResetCredits;
  if (count < 0) return null;
  const available: Credit[] = [];
  for (const c of credits ?? []) {
    const scope = coverage(c.title);
    if (!scope || !c.id || c.resetType !== "codexRateLimits" || c.status !== "available") continue;
    if (c.expiresAt !== null && c.expiresAt * 1000 <= Date.now()) continue;
    available.push({ id: c.id, expiresAt: c.expiresAt, scope });
  }
  return count < available.length ? null : { count, credits: available };
}

export async function redeem(fresh: Balance | null, selected: Credit, consume: (id: string) => Promise<unknown>) {
  const found = fresh?.credits.some(c => c.id === selected.id && c.scope === selected.scope && c.expiresAt === selected.expiresAt);
  if (!found) return "changed" as const;
  const result = await consume(selected.id);
  return z.parse(z.object({ outcome }), result).outcome;
}
