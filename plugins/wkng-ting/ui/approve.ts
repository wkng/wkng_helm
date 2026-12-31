// What only the user's own click may do. The server takes these from this page, never as an RPC call.
import type { Approval } from "../backlog";
import type { CommentChoices } from "../backlog-service";

/** The user's click counts as approval of exactly these revisions. */
export function approve(spec: { id: number; revision: number }, tickets: Approval["tickets"]) {
  const input: Approval = { id: spec.id, revision: spec.revision, tickets: tickets.map(({ id, revision }) => ({ id, revision })) };
  return post("approve", input, "Could not approve");
}

/** Sends the comments the user kept to their tickets, and leaves the others out. */
export const fixComments = (input: CommentChoices) => post("fix-comments", input, "Could not send the comments");

async function post(path: string, input: unknown, failed: string) {
  const response = await fetch(`/api/v1/plugins/wkng-ting/http/${path}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
  });
  if (response.ok) return;
  const { error } = await response.json().catch(() => ({ error: null })) as { error: unknown };
  throw Error(typeof error === "string" ? error : `${failed} (${response.status}).`);
}
