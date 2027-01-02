// What only the user's own click may do. The server takes these from this page, never as an RPC call.
import type { Approval } from "../backlog";
import type { ChangesWanted, CommentChoices, Comments, ModelsWanted, NewSpecWanted } from "../backlog-service";
import type { AutoPublish, EvidenceChoice, EvidenceResult } from "../evidence-model";

/** The user's click counts as approval of exactly these revisions. */
export function approve(spec: { id: number; revision: number }, tickets: Approval["tickets"]) {
  const input: Approval = { id: spec.id, revision: spec.revision, tickets: tickets.map(({ id, revision }) => ({ id, revision })) };
  return post("approve", input, "Could not approve");
}

/** Chooses who leads a spec, and what its new builders and reviewers work with. */
export const chooseModels = (input: ModelsWanted) => post("models", input, "Could not save the models");

/** Starts a spec from an idea, with the models chosen for it. */
export const startSpec = (input: NewSpecWanted): Promise<{ threadId: string }> => post("new-spec", input, "Could not start the spec");

/** Sends a Done ticket back with the user's note. */
export const requestChanges = (input: ChangesWanted) => post("request-changes", input, "Could not request changes");

/** What people wrote on GitHub, for the user to choose from. Null when no request is open. */
export const githubComments = (id: number): Promise<Comments | null> => post("github-comments", { id }, "Could not read the comments");

/** Sends the comments the user kept to their tickets, and leaves the others out. */
export const fixComments = (input: CommentChoices) => post("fix-comments", input, "Could not send the comments");

/** Puts evidence on its pull request. Only for after the user confirmed that all of it shows made-up data. Returns what could not be published. */
export const publishConfirmed = (evidence: EvidenceChoice): Promise<EvidenceResult> => post("publish-evidence", { madeUp: true, evidence }, "Could not publish the evidence");

/** Lets Ting publish a project's evidence without asking, or stops that. */
export const setAutoPublish = (input: AutoPublish) => post("auto-publish-evidence", input, "Could not save whether Ting publishes evidence itself");

async function post(path: string, input: unknown, failed: string) {
  const response = await fetch(`/api/v1/plugins/wkng-ting/http/${path}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
  });
  if (response.ok) return response.json();
  const { error } = await response.json().catch(() => ({ error: null })) as { error: unknown };
  throw Error(typeof error === "string" ? error : `${failed} (${response.status}).`);
}
