import { countTickets, matchesSearch, storiesOf, type SpecDetail, type SpecSummary, type TicketDetail, type TicketRow, type SearchHit } from "../board.ts";
import { dependencyReady, unmergedPull, type StoredSpec, type StoredTicket } from "../backlog.ts";

type Ticket = StoredTicket & { running: boolean; result: string | null };
export type Plan = StoredSpec & { tickets: Ticket[] };
type Projects = readonly { id: string; name: string }[];

export function projectPlans(plans: Plan[], project: string, allProjects: boolean) {
  return allProjects ? plans : plans.filter(s =>
    s.planningProject === project || s.tickets.some(t => t.project === project));
}

export function sharedPath(project: string, spec?: string | null, ticket?: string | null) {
  return [project, "~backlog", spec?.replace(/^S-/, ""), ticket].filter(Boolean).join("/");
}

/** Ting's approval is not the end: the ticket is done once its PR merges, so say what it waits for. */
export function reviewText(t: Pick<Ticket, "pr">, note: string | null) {
  return note === "Approved" && t.pr ? `Approved · waiting for PR #${t.pr.split("/").pop()} to merge` : note;
}

function row(plan: Plan, t: Ticket, projects: Projects): TicketRow {
  const id = "T-" + t.id;
  const assigned = projects.some(p => p.id === t.project);
  const ahead = plan.strategy !== "stacked" || t.status !== "ready" || t.running ? undefined
    : unmergedPull(plan.tickets, t) ?? plan.tickets.find(o => o.id !== t.id && o.project === t.project && o.running);
  const waitsOn = t.after && !plan.tickets.some(b => b.id === t.after && dependencyReady(plan, t, b)) ? ["T-" + t.after]
    : ahead ? ["T-" + ahead.id] : [];
  const status = t.running ? "running" : t.status !== "ready" ? t.status
    : waitsOn.length ? "waiting" : !assigned ? "todo" : t.result === "Changes requested" || t.result === "Approved" || t.result === "Awaiting re-review" ? "triage" : t.result ? "failed" : "ready";
  const number = Number(t.pr?.split("/").pop());
  return {
    id, label: id, title: t.title, status, waitsOn, blockedBy: waitsOn.length,
    note: status === "review" || status === "done" ? reviewText(t, t.syncNote ?? null) : status === "triage" ? t.result : status === "running" ? (t.result === "publishing-wait" ? "waiting to publish" :
      t.result === "pushing" ? "publishing" : t.result) : status === "todo" ? assigned ? "to do" : t.project ? "missing project" : "unassigned" : null,
    pr: t.pr && number ? { url: t.pr, number, state: t.syncNote === "Merged" ? "merged" : t.syncNote === "Closed without merge" ? "closed" : "open" } : null,
    createdAt: null, closedAt: null, stories: storiesOf(t.body), prSize: null,
  };
}

export function summary(plan: Plan, projects: Projects): SpecSummary {
  const tickets = plan.tickets.map(t => row(plan, t, projects));
  const completed = tickets.filter(t => t.status === "done").length;
  return { id: "S-" + plan.id, title: plan.title, completed, total: tickets.length,
    state: completed && completed === tickets.length ? "closed" : "open", ...countTickets(tickets) };
}

export function specView(plan: Plan, projects: Projects): SpecDetail {
  const { id, title, state } = summary(plan, projects);
  return { id, title, state, label: id, body: plan.body, location: { kind: "ting" },
    createdAt: null, editedAt: null, tickets: plan.tickets.map(t => row(plan, t, projects)) };
}

export function ticketView(plan: Plan, t: Ticket, projects: Projects): TicketDetail {
  const spec = "S-" + plan.id;
  const ref = (other: Ticket) => ({ id: "T-" + other.id, label: "T-" + other.id, title: other.title,
    spec, state: other.status === "done" ? "closed" as const : "open" as const });
  return { ...row(plan, t, projects), state: ref(t).state, body: t.body, location: { kind: "ting" },
    labels: [], history: [], parent: { id: spec, title: plan.title },
    blockedBy: plan.tickets.filter(b => b.id === t.after).map(ref),
    blocking: plan.tickets.filter(b => b.after === t.id).map(ref) };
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
