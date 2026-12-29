import { countTickets, matchesSearch, storiesOf, type SpecDetail, type SpecSummary, type TicketDetail, type TicketRow, type SearchHit } from "../board.ts";
import { dependencyReady, isMerged, type StoredSpec } from "../backlog.ts";
import { ticketState, type SpecState, type TicketFacts as Ticket } from "../states.ts";

export type Plan = StoredSpec & { tickets: Ticket[]; state: { state: SpecState; line: string } };
type Projects = readonly { id: string; name: string }[];

export function projectPlans(plans: Plan[], project: string, allProjects: boolean) {
  return allProjects ? plans : plans.filter(s =>
    s.planningProject === project || s.tickets.some(t => t.project === project));
}

export function sharedPath(project: string, spec?: string | null, ticket?: string | null) {
  return [project, "~backlog", spec?.replace(/^S-/, ""), ticket].filter(Boolean).join("/");
}

/** Ting's approval is not the end: the PR still has to merge, so say what the ticket waits for. */
export function reviewText(t: Pick<Ticket, "pr">, note: string | null) {
  return note === "Approved" && t.pr ? `Approved · waiting for PR #${t.pr.split("/").pop()} to merge` : note;
}

function row(plan: Plan, t: Ticket, projects: Projects): TicketRow {
  const id = "T-" + t.id;
  const assigned = projects.some(p => p.id === t.project);
  const { waitsFor } = ticketState(plan, t);
  const waitsOn = waitsFor ? ["T-" + waitsFor] : [];
  const status = t.running ? "running" : t.status !== "ready" ? t.status
    : waitsOn.length ? "waiting" : !assigned ? "todo" : t.result === "Changes requested" || t.result === "Approved" || t.result === "Awaiting re-review" ? "triage" : t.result ? "failed" : "ready";
  const number = Number(t.pr?.split("/").pop());
  return {
    id, label: id, title: t.title, status, waitsOn, blockedBy: waitsOn.length,
    note: status === "review" || status === "done" ? reviewText(t, t.syncNote ?? (status === "done" && !isMerged(t) ? "Approved" : null)) : status === "triage" ? t.result : status === "running" ? (t.result === "publishing-wait" ? "waiting to publish" :
      t.result === "pushing" ? "publishing" : t.result) : status === "todo" ? assigned ? "to do" : t.project ? "missing project" : "unassigned" : null,
    pr: t.pr && number ? { url: t.pr, number, state: t.syncNote === "Merged" ? "merged" : t.syncNote === "Closed without merge" ? "closed" : "open" } : null,
    createdAt: null, closedAt: null, stories: storiesOf(t.body), prSize: null,
  };
}

export function summary(plan: Plan, projects: Projects): SpecSummary {
  const tickets = plan.tickets.map(t => row(plan, t, projects));
  const completed = tickets.filter(t => t.status === "done").length;
  const counts = countTickets(tickets);
  // A Done ticket can still wait for a merge, which no ticket counts.
  const needsYou = plan.state.state === "Needs you" ? Math.max(1, counts.needsYou) : counts.needsYou;
  return { id: "S-" + plan.id, title: plan.title, completed, total: tickets.length,
    state: plan.state.state === "Merged" ? "closed" : "open", unmerged: plan.state.state !== "Merged", ...counts, needsYou };
}

export function specView(plan: Plan, projects: Projects): SpecDetail {
  const { id, title, state } = summary(plan, projects);
  return { id, title, state, label: id, body: plan.body, location: { kind: "ting" },
    createdAt: null, editedAt: null, tickets: plan.tickets.map(t => row(plan, t, projects)) };
}

export function ticketView(plan: Plan, t: Ticket, projects: Projects): TicketDetail {
  const spec = "S-" + plan.id;
  const ref = (other: Ticket, closed = other.status === "done") => ({ id: "T-" + other.id, label: "T-" + other.id, title: other.title,
    spec, state: closed ? "closed" as const : "open" as const });
  return { ...row(plan, t, projects), state: ref(t, isMerged(t)).state, body: t.body, location: { kind: "ting" },
    labels: [], history: [], parent: { id: spec, title: plan.title },
    blockedBy: plan.tickets.filter(b => b.id === t.after).map(b => ref(b, dependencyReady(t, b))),
    blocking: plan.tickets.filter(b => b.after === t.id).map(b => ref(b)) };
}

export function searchPlans(plans: Plan[], query: string) {
  const hits: SearchHit[] = [];
  for (const plan of plans) {
    const spec = { id: "S-" + plan.id, title: plan.title };
    if (matchesSearch({ id: String(plan.id), title: spec.id + " " + plan.title }, query))
      hits.push({ ...spec, kind: "spec", label: spec.id, spec: null });
    for (const t of plan.tickets) {
      const id = "T-" + t.id;
      if (matchesSearch({ id: String(t.id), title: id + " " + t.title }, query))
        hits.push({ kind: "ticket", id, label: id, title: t.title, spec });
    }
  }
  return hits;
}
