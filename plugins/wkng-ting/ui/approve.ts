import type { Approval } from "../backlog";

/** The user's click counts as approval of exactly these revisions. The server takes it only from this page, never as an RPC call. */
export async function approve(spec: { id: number; revision: number }, tickets: Approval["tickets"]) {
  const input: Approval = { id: spec.id, revision: spec.revision, tickets: tickets.map(({ id, revision }) => ({ id, revision })) };
  const response = await fetch("/api/v1/plugins/wkng-ting/http/approve", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
  });
  if (response.ok) return;
  const { error } = await response.json().catch(() => ({ error: null })) as { error: unknown };
  throw Error(typeof error === "string" ? error : `Could not approve (${response.status}).`);
}
