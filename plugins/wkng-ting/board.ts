// Read-only view of specs and their tickets for the Ting page.
// Shared shapes for both trackers, and the GitHub tracker: a spec is an issue with sub-issues,
// each sub-issue a ticket (see docs/agents/issue-tracker.md). The local tracker is local-board.ts.
import { githubRest } from "./github.ts";
import { limit } from "./limit.ts";
import { z } from "zod";

const API = "https://api.github.com";

export const ticketStatus = z.enum([
  "merged", // GitHub: closed by a merged PR
  "done", // local: Status resolved
  "closed",
  "review",
  "failed",
  "triage", // local: needs-info, needs-triage or a Status we don't know; `note` says which
  "running",
  "ready",
  "waiting",
  "human", // local: ready-for-human
  "todo",
]);
export type TicketStatus = z.infer<typeof ticketStatus>;

const pullRequest = z.object({
  number: z.number(),
  state: z.enum(["open", "merged", "closed"]),
  url: z.string(),
});
export type PullRequest = z.infer<typeof pullRequest>;

/** How big a PR's change is, as GitHub counts it. */
const prSize = z.object({ files: z.number(), additions: z.number(), deletions: z.number() });
export type PrSize = z.infer<typeof prSize>;

const state = z.enum(["open", "closed"]);

/** `id` goes in the URL; `label` is what the page prints ("#6" on GitHub, "01" in a local tracker). `spec` is null for a ticket outside any spec. */
export const ticketRef = z.object({ id: z.string(), label: z.string(), title: z.string(), state, spec: z.string().nullable() });
export type TicketRef = z.infer<typeof ticketRef>;

export const ticketRow = z.object({
  id: z.string(),
  label: z.string(),
  title: z.string(),
  status: ticketStatus,
  /** The tracker's own word for the status, shown when `status` alone would hide it. */
  note: z.string().nullable(),
  blockedBy: z.number(),
  /** Labels of the blockers still open ("#28", "02"). */
  waitsOn: z.array(z.string()),
  pr: pullRequest.nullable(),
  /** The size of `pr` while it is open; null otherwise and for local trackers. */
  prSize: prSize.nullable(),
  /** ISO time the ticket closed; null when open or the tracker doesn't record it. */
  closedAt: z.string().nullable(),
  /** ISO time the ticket was made; null when the tracker doesn't record it. */
  createdAt: z.string().nullable(),
  /** The spec's user stories it delivers (see storiesOf). */
  stories: z.array(z.number()),
});
export type TicketRow = z.infer<typeof ticketRow>;

export const specSummary = z.object({
  id: z.string(),
  title: z.string(),
  state,
  total: z.number(),
  completed: z.number(),
  /** Ting only: a pull request of this spec still has to merge, even when every ticket is completed. */
  unmerged: z.boolean().optional(),
  /** Open tickets waiting on a human: a PR to review or triage. Only counted for open specs, as are the next three. */
  needsYou: z.number(),
  failed: z.number(),
  running: z.number(),
  ready: z.number(),
  /** The user dropped it. Only Ting's own specs can be. */
  dropped: z.boolean().optional(),
});
export type SpecSummary = z.infer<typeof specSummary>;

/** The sidebar's Done tab: at least one ticket, and every ticket merged or closed or the spec dropped. */
export const isDone = (s: Pick<SpecSummary, "total" | "completed" | "unmerged" | "dropped">) => s.total > 0 && (!!s.dropped || (s.completed === s.total && !s.unmerged));

/** Sidebar search: the item's number ("20", "#20"; "2" finds local "02"), or every word of the query in its title. */
export function matchesSearch(item: { id: string; title: string }, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return false;
  const number = /^#?(\d{1,9})$/.exec(q)?.[1];
  if (number !== undefined && /^\d+$/.test(item.id) && Number(number) === Number(item.id)) return true;
  const title = item.title.toLowerCase();
  return q.split(/\s+/).every((w) => title.includes(w));
}

/** The spec's user stories a ticket delivers, from its `Story: N` line (`/to-tickets` writes it); none without one. */
export function storiesOf(body: string): number[] {
  const list = /^\s*\**Story\b\**:\**[ \t]*(\d{1,3}(?:[ \t]*,[ \t]*\d{1,3})*)\b/im.exec(body)?.[1] ?? "";
  return list ? list.split(",").map((n) => Number(n.trim())) : [];
}

/** Unfinished tickets made before the spec body was last edited: they may build what the spec no longer says. */
export function staleTickets(editedAt: string | null, tickets: readonly { createdAt: string | null; status: TicketStatus }[]): number {
  if (editedAt === null) return 0;
  const edited = Date.parse(editedAt);
  const finished: TicketStatus[] = ["merged", "done", "closed"];
  return tickets.filter((t) => t.createdAt !== null && Date.parse(t.createdAt) < edited && !finished.includes(t.status)).length;
}

export type UserStory = { n: number; text: string };
/** The parts of a spec the Spec tab lays out, each null when absent; `rest` is everything else, as written. */
export type SpecSections = { problem: string | null; solution: string | null; stories: UserStory[]; outOfScope: string | null; rest: string };

/** A `/to-spec` body by its `##` sections (design B2), or null when it has none of the four. */
export function specSections(body: string): SpecSections | null {
  const { found, rest } = splitSections(body, { problem: /^problem/, solution: /^solution/, stories: /^user stor/, outOfScope: /^out of scope/ });
  if (!Object.keys(found).length) return null;
  const stories = listItems(found.stories?.text ?? "");
  return {
    problem: found.problem?.text ?? null, solution: found.solution?.text ?? null, stories, outOfScope: found.outOfScope?.text ?? null,
    rest: joinSections(rest, found.stories && !stories.length ? found.stories.source : ""),
  };
}

/** A spec in short, for the page where the user approves it. The full text is one click away. */
export function specBrief(body: string): { lead: string; decided: string[]; notIncluded: string[] } {
  const { found } = splitSections(body, { problem: /^problem/, solution: /^solution/, decided: /^(implementation )?decisions|^what we decided/, outOfScope: /^out of scope|^not included/ });
  const lines = (text = "") => {
    const prose = text.split("\n").filter(line => !/^\s*(#{1,6}\s|\|)/.test(line)).join("\n");
    const items = listItems(prose).map(item => item.text);
    return items.length ? items : prose.split(/\n\s*\n/).map(part => part.trim()).filter(Boolean);
  };
  return { lead: found.solution?.text ?? found.problem?.text ?? (found.decided || found.outOfScope ? "" : body.trim()), decided: lines(found.decided?.text), notIncluded: lines(found.outOfScope?.text) };
}

const joinSections = (...parts: string[]) => parts.filter(Boolean).join("\n\n");

/**
 * Takes the first non-empty section matching each pattern (on the lowercased `#`–`###` heading) out of a
 * markdown body. Deeper headings stay in their section; `#` lines in code fences aren't headings.
 */
function splitSections<K extends string>(body: string, known: Record<K, RegExp>) {
  const found: Partial<Record<K, { text: string; source: string }>> = {};
  const rest: string[] = [];
  let current: { key: K; level: number; lines: string[] } | null = null;
  let fence: string | null = null;
  const flush = () => {
    const text = current?.lines.slice(1).join("\n").trim();
    if (current && text) found[current.key] = { text, source: current.lines.join("\n").trim() };
  };
  for (const line of body.split(/\r?\n/)) {
    const mark = /^\s*(```|~~~)/.exec(line)?.[1];
    if (mark && (fence === null || fence === mark)) fence = fence === null ? mark : null;
    const heading = fence === null ? /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line) : null;
    if (heading && !(current && heading[1]!.length > current.level)) {
      flush();
      const name = heading[2]!.toLowerCase();
      const key = (Object.keys(known) as K[]).find((k) => !found[k] && known[k].test(name));
      current = key ? { key, level: heading[1]!.length, lines: [] } : null;
    }
    (current?.lines ?? rest).push(line);
  }
  flush();
  return { found, rest: rest.join("\n").trim() };
}

export type Criterion = { text: string; done: boolean };
/** The parts of a ticket the Details tab lays out (design B3); `rest` is everything else, as written. */
export type TicketSections = { whatToBuild: string | null; criteria: Criterion[]; rest: string };

/** A `/to-tickets` body's What to build and the checklist under its Acceptance criteria heading, or null when it has neither section. */
export function ticketSections(body: string): TicketSections | null {
  // The Links card shows the parent and the blockers.
  const { found, rest } = splitSections(body, { whatToBuild: /^what to build/, accept: /^acceptance criteria/, parent: /^parent/, blockedBy: /^blocked by/ });
  if (!found.whatToBuild && !found.accept) return null;
  const { criteria, other } = checklist(found.accept?.text ?? "");
  return {
    whatToBuild: found.whatToBuild?.text ?? null, criteria,
    rest: joinSections(other.length ? `## Acceptance notes\n${other.join("\n")}` : "", rest),
  };
}

/** The checklist items in a section, and the lines that are something else. */
function checklist(text: string) {
  const criteria: Criterion[] = [];
  const other: string[] = [];
  for (const line of text.split("\n")) {
    const item = /^\s{0,3}[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(line);
    if (item) criteria.push({ text: item[2].trim(), done: item[1] !== " " });
    else if (/^\s+\S/.test(line) && criteria.length) criteria[criteria.length - 1].text += ` ${line.trim()}`; // indented: continues the item
    else if (line.trim()) other.push(line);
  }
  return { criteria, other };
}

/** The two fields a ticket is edited in. `doneWhen` has one item per line. */
export type TicketFields = { build: string; doneWhen: string };
const buildHeading = /^#{1,3}\s+what to build\s*#*\s*$/im;
/** The field's own label says the same. Below other text the heading stays, so that both keep their place. */
const firstHeading = /^\s*#{1,3}[ \t]+what to build[ \t]*#*[ \t]*(\r?\n|$)/i;

/** Everything but the checklist is in `build`, so that nothing in the text stays out of sight. */
export function ticketFields(body: string): TicketFields {
  const { found, rest } = splitSections(body, { accept: /^acceptance criteria/ });
  const { criteria, other } = checklist(found.accept?.text ?? "");
  const only = criteria.length > 0 && !other.length;
  return { build: (only ? rest : body).replace(firstHeading, "").trim(), doneWhen: only ? criteria.map(c => c.text).join("\n") : "" };
}

/** `body` with the user's edits to its fields. Items that were ticked and are still there stay ticked. */
export function withTicketFields(body: string, { build, doneWhen }: TicketFields) {
  const old = ticketFields(body);
  if (build === old.build && doneWhen === old.doneWhen) return body;
  const ticks = new Set(checklist(splitSections(body, { accept: /^acceptance criteria/ }).found.accept?.text ?? "").criteria.flatMap(c => c.done ? [c.text] : []));
  const items = doneWhen.split("\n").map(line => line.trim()).filter(Boolean).map(text => `- [${ticks.has(text) ? "x" : " "}] ${text}`);
  let text = build.replace(/\r\n/g, "\n").trim();
  // Criteria that are not a checklist are part of `build`, and new items join them there.
  const section = splitSections(text, { accept: /^acceptance criteria/ }).found.accept?.source;
  if (section && items.length) text = text.replace(section, () => `${section}\n${items.splice(0).join("\n")}`);
  const titled = firstHeading.test(body) || (items.length > 0 && !buildHeading.test(text) && !/^#{1,3}\s/.test(text));
  return joinSections(titled ? `## What to build\n\n${text}` : text, items.length ? `## Acceptance criteria\n\n${items.join("\n")}` : "");
}

/** One line of a ticket's history (design B3). `detail` is the label, the spec ("#14") or the PR ("#23"); `by` is a login, "you", or null. */
export const historyEntry = z.object({
  kind: z.enum(["created", "labelled", "pr", "closed"]),
  at: z.string(),
  by: z.string().nullable(),
  detail: z.string().nullable(),
});
export type HistoryEntry = z.infer<typeof historyEntry>;

/** The labels whose adding is history: Ting's gates. */
const HISTORY_LABELS = ["afk", "needs-human", "in-progress", "blocked"];

/** A GitHub issue timeline event, as far as history reads it. */
export type TimelineEvent = {
  event: string;
  created_at?: string;
  actor?: { login: string } | null;
  label?: { name: string };
  source?: { issue?: { number: number; pull_request?: unknown; repository?: { full_name: string } } };
};

/**
 * History from the issue's timeline: gate labels added, PRs opened that close it, closing, and its creation (from `spec`); newest first.
 * A PR counts when it is in `repo` and in `closingPulls` (see closedIssues), as the Links PR row does; a PR that only mentions the ticket doesn't.
 */
export function ticketHistory(
  timeline: readonly TimelineEvent[],
  t: { createdAt: string; spec: string | null; viewer: string; repo: string; closingPulls: ReadonlySet<number> },
): HistoryEntry[] {
  const by = (e: TimelineEvent) => (e.actor ? (e.actor.login === t.viewer ? "you" : e.actor.login) : null);
  const out: HistoryEntry[] = [{ kind: "created", at: t.createdAt, by: null, detail: t.spec }];
  const isClosingPull = (i: NonNullable<TimelineEvent["source"]>["issue"]): i is NonNullable<typeof i> =>
    i?.pull_request !== undefined && i.repository?.full_name === t.repo && t.closingPulls.has(i.number);
  const prs = new Set<number>();
  for (const e of timeline) {
    if (!e.created_at) continue;
    if (e.event === "labeled" && e.label && HISTORY_LABELS.includes(e.label.name)) out.push({ kind: "labelled", at: e.created_at, by: by(e), detail: e.label.name });
    else if (e.event === "closed") out.push({ kind: "closed", at: e.created_at, by: by(e), detail: null });
    else if (e.event === "cross-referenced" && isClosingPull(e.source?.issue) && !prs.has(e.source.issue.number)) {
      prs.add(e.source.issue.number);
      out.push({ kind: "pr", at: e.created_at, by: by(e), detail: `#${e.source.issue.number}` });
    }
  }
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/** Items of a markdown list, numbered as written or from 1; indented lines continue the item above. */
function listItems(text: string): UserStory[] {
  const items: UserStory[] = [];
  for (const line of text.split("\n")) {
    const item = /^\s{0,3}(?:(\d+)[.)]|[-*+])\s+(.*)$/.exec(line);
    if (item) items.push({ n: item[1] ? Number(item[1]) : items.length + 1, text: item[2].trim() });
    else if (line.trim() && items.length) items[items.length - 1].text += ` ${line.trim()}`;
  }
  return items;
}

/** Where the item lives: a GitHub link, or a path inside the project for a local tracker. */
const location = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ting") }),
  z.object({ kind: z.literal("github"), url: z.string() }),
  /** `path` is relative to the project; `file` is the matching revision on GitHub. */
  z.object({ kind: z.literal("local"), path: z.string(), file: z.object({ commit: z.string(), url: z.string() }) }),
]);

export const specDetail = z.object({
  specThreadId: z.string().optional(),
  id: z.string(),
  label: z.string(),
  title: z.string(),
  state,
  body: z.string(),
  /** ISO time the body was last edited; null when never edited or the tracker doesn't record it. */
  editedAt: z.string().nullable(),
  /** ISO time the spec was made; null when the tracker doesn't record it. */
  createdAt: z.string().nullable(),
  location,
  tickets: z.array(ticketRow),
});
export type SpecDetail = z.infer<typeof specDetail>;

export const ticketDetail = z.object({
  specThreadId: z.string().optional(),
  canTriage: z.boolean().optional(),
  id: z.string(),
  label: z.string(),
  title: z.string(),
  state,
  body: z.string(),
  location,
  labels: z.array(z.string()),
  status: ticketStatus,
  note: z.string().nullable(),
  pr: pullRequest.nullable(),
  parent: z.object({ id: z.string(), title: z.string() }).nullable(),
  blockedBy: z.array(ticketRef),
  blocking: z.array(ticketRef),
  /** Newest first; always empty for markdown trackers. */
  history: z.array(historyEntry),
});
export type TicketDetail = z.infer<typeof ticketDetail>;

/** A sidebar search result; a ticket names the spec it opens under, a spec has `spec: null`. */
export const searchHit = z.object({
  kind: z.enum(["spec", "ticket"]),
  id: z.string(),
  label: z.string(),
  title: z.string(),
  spec: z.object({ id: z.string(), title: z.string() }).nullable(),
});
export type SearchHit = z.infer<typeof searchHit>;

/** Both trackers answer the page through this. */
export type Board = {
  listSpecs(): Promise<SpecSummary[]>;
  /** Specs and tickets matching `query` (see matchesSearch); tickets outside any spec are left out. */
  search(query: string): Promise<SearchHit[]>;
  getSpec(id: string): Promise<SpecDetail>;
  getTicket(spec: string, ticket: string): Promise<TicketDetail>;
};

/** The sidebar's counts for one spec's tickets. */
export const countTickets = (tickets: readonly Pick<TicketRow, "status">[]) => {
  const n = (...s: TicketStatus[]) => tickets.filter((t) => s.includes(t.status)).length;
  return { needsYou: n("review", "triage"), failed: n("failed"), running: n("running"), ready: n("ready") };
};

type RawIssue = {
  number: number;
  title: string;
  state: "open" | "closed";
  body: string | null;
  html_url: string;
  labels: Array<{ name: string } | string>;
  pull_request?: unknown;
  issue_dependencies_summary?: { blocked_by?: number };
  sub_issues_summary?: { total?: number; completed?: number };
  closed_at: string | null;
  created_at: string;
};

type RawPull = { number: number; state: "open" | "closed"; merged_at: string | null; html_url: string; body: string | null };

const labelNames = (raw: RawIssue) => raw.labels.map((l) => (typeof l === "string" ? l : l.name));

/** Where a ticket stands. The first matching rule wins. */
export function deriveStatus(t: {
  state: "open" | "closed";
  labels: readonly string[];
  blockedBy: number;
  pr: PullRequest | null;
}): TicketStatus {
  if (t.state === "closed") return t.pr?.state === "merged" ? "merged" : "closed";
  if (t.pr?.state === "open") return "review";
  if (t.labels.includes("needs-human")) return "failed";
  if (t.labels.includes("in-progress")) return "running";
  // Ting refuses `blocked` tickets (server implement), so they wait like ones with open blockers.
  if (t.blockedBy > 0 || t.labels.includes("blocked")) return "waiting";
  if (t.labels.includes("afk")) return "ready";
  return "todo";
}

const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)\b/gi;

/** The issues a PR body closes with a closing keyword ("Closes #23"). */
export const closedIssues = (body: string | null) => [...(body ?? "").matchAll(CLOSING)].map((m) => Number(m[1]));

/** Issue number → the PR that closes it. An open PR beats a merged one, which beats a closed one. */
export function pullsByIssue(pulls: readonly RawPull[]): Map<number, PullRequest> {
  const rank = { open: 0, merged: 1, closed: 2 } as const;
  const out = new Map<number, PullRequest>();
  for (const p of pulls) {
    const pr: PullRequest = {
      number: p.number,
      state: p.state === "open" ? "open" : p.merged_at ? "merged" : "closed",
      url: p.html_url,
    };
    for (const n of closedIssues(p.body)) {
      const seen = out.get(n);
      if (!seen || rank[pr.state] < rank[seen.state]) out.set(n, pr);
    }
  }
  return out;
}

const asNumber = (id: string) => {
  if (!/^\d{1,9}$/.test(id)) throw new Error(`not a GitHub issue number: ${id.slice(0, 20)}`);
  return Number(id);
};

type TicketSummary = Pick<TicketDetail, "label" | "labels" | "status" | "pr">;
type GitHubBoard = Board & { getTicketSummary(id: string): Promise<TicketSummary> };

/** `viewer` is the gh login the token belongs to; history says "you" for it. */
export function createGitHubBoard(repo: string, token: string, signal: AbortSignal, viewer: string): GitHubBoard {
  const read = limit(8, signal);
  /** `path` under the repo; `api` for an API path outside it (search). */
  const get = <T>(path: string) => api<T>(`/repos/${repo}${path}`);
  const request = githubRest(token, signal);
  const api = <T>(path: string) => read(() => request<T>("GET", path));

  // REST has no time for the last body edit; GraphQL's lastEditedAt is it (title changes don't count).
  async function bodyEditedAt(n: number): Promise<string | null> {
    const [owner, name] = repo.split("/");
    const res = await fetch(`${API}/graphql`, {
      method: "POST",
      signal,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "user-agent": "bb-plugin-wkng-ting" },
      body: JSON.stringify({
        query: "query($owner: String!, $name: String!, $n: Int!) { repository(owner: $owner, name: $name) { issue(number: $n) { lastEditedAt } } }",
        variables: { owner, name, n },
      }),
    });
    if (!res.ok) throw new Error(`GitHub GraphQL lastEditedAt of #${n} failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
    const out = (await res.json()) as { data?: { repository?: { issue?: { lastEditedAt: string | null } | null } | null }; errors?: { message: string }[] };
    if (out.errors?.length) throw new Error(`GitHub GraphQL lastEditedAt of #${n} failed: ${out.errors[0].message.slice(0, 300)}`);
    return out.data?.repository?.issue?.lastEditedAt ?? null;
  }

  // shortcut: newest 100 PRs only; a ticket whose PR is older shows no PR. Page through when that happens.
  const rawPulls = () => get<RawPull[]>("/pulls?state=all&sort=updated&direction=desc&per_page=100");
  const pulls = async () => pullsByIssue(await rawPulls());
  // One board per RPC. A batch checks each issue against the same list of PRs.
  let summaryPulls: ReturnType<typeof pulls> | undefined;

  // shortcut: 100 sub-issues per spec; paginate if a spec ever has more.
  const subIssues = (n: number) => get<RawIssue[]>(`/issues/${n}/sub_issues?per_page=100`);

  function summary(raw: RawIssue, prs: Map<number, PullRequest>) {
    const pr = prs.get(raw.number) ?? null;
    const blockedBy = raw.issue_dependencies_summary?.blocked_by ?? 0;
    const labels = labelNames(raw);
    const status = deriveStatus({ state: raw.state, labels, blockedBy, pr });
    return { label: `#${raw.number}`, labels, status, pr, blockedBy };
  }

  function toRow(raw: RawIssue, prs: Map<number, PullRequest>): TicketRow {
    const { label, status, pr, blockedBy } = summary(raw, prs);
    return {
      id: String(raw.number),
      label,
      title: raw.title,
      status,
      note: null,
      blockedBy,
      waitsOn: [],
      pr,
      prSize: null,
      closedAt: raw.closed_at,
      createdAt: raw.created_at,
      stories: storiesOf(raw.body ?? ""),
    };
  }

  // The list endpoint only counts blockers; name the open ones for the tickets that have any.
  const withWaitsOn = (rows: TicketRow[]) =>
    Promise.all(
      rows.map(async (r) => {
        if (r.blockedBy === 0 || r.status === "merged" || r.status === "closed") return r;
        const blockers = await get<RawIssue[]>(`/issues/${r.id}/dependencies/blocked_by?per_page=100`);
        return { ...r, waitsOn: blockers.filter((b) => b.state === "open").map((b) => `#${b.number}`) };
      }),
    );

  // Multiple tickets can share a PR. Share only this spec read's requests.
  async function withSize(rows: TicketRow[]) {
    const sizes = new Map<number, Promise<PrSize>>();
    return Promise.all(rows.map(async (row) => {
      if (row.pr?.state !== "open") return row;
      const n = row.pr.number;
      if (!sizes.has(n)) {
        sizes.set(n, get<{ changed_files: number; additions: number; deletions: number }>(`/pulls/${n}`)
          .then(({ changed_files: files, additions, deletions }) => ({ files, additions, deletions })));
      }
      return { ...row, prSize: await sizes.get(n)! };
    }));
  }

  const notFound = (error: unknown) => error instanceof Error && error.message.includes(" 404 ");

  const parentOf = (n: number) =>
    get<RawIssue>(`/issues/${n}/parent`).catch((error: unknown) => {
      if (notFound(error)) return null; // no parent
      throw error;
    });

  // shortcut: one parent lookup per blocker; fine for a handful, batch through GraphQL if tickets get dozens.
  const toRefs = (raws: RawIssue[]): Promise<TicketRef[]> =>
    Promise.all(
      raws.map(async (raw) => {
        const parent = await parentOf(raw.number);
        return { id: String(raw.number), label: `#${raw.number}`, title: raw.title, state: raw.state, spec: parent ? String(parent.number) : null };
      }),
    );

  /** A spec hit, a ticket hit under its parent spec, or null for an issue outside any spec. */
  async function toHit(raw: RawIssue): Promise<SearchHit | null> {
    if ((raw.sub_issues_summary?.total ?? 0) > 0) return { kind: "spec", id: String(raw.number), label: `spec #${raw.number}`, title: raw.title, spec: null };
    const parent = await parentOf(raw.number);
    if (!parent) return null;
    return { kind: "ticket", id: String(raw.number), label: `#${raw.number}`, title: raw.title, spec: { id: String(parent.number), title: parent.title } };
  }

  return {
    async getTicketSummary(id) {
      const [issue, prs] = await Promise.all([get<RawIssue>(`/issues/${asNumber(id)}`), summaryPulls ??= pulls()]);
      return summary(issue, prs);
    },

    async search(query) {
      const q = query.trim();
      if (!q) return [];
      const number = /^#?(\d{1,9})$/.exec(q)?.[1];
      // shortcut: the 20 best title matches, each with a parent lookup; page through or batch via GraphQL if users miss results.
      const words = q.replace(/["\\]/g, " ").trim();
      const [byNumber, byTitle] = await Promise.all([
        number === undefined ? null : get<RawIssue>(`/issues/${number}`).catch((error: unknown) => (notFound(error) ? null : Promise.reject(error))),
        words
          ? api<{ items: RawIssue[] }>(`/search/issues?per_page=20&q=${encodeURIComponent(`repo:${repo} is:issue in:title ${words}`)}`).then((r) => r.items)
          : [],
      ]);
      const seen = new Set<number>();
      const raws = [...(byNumber && byNumber.pull_request === undefined ? [byNumber] : []), ...byTitle].filter(
        (r) => !seen.has(r.number) && seen.add(r.number) && matchesSearch({ id: String(r.number), title: r.title }, q),
      );
      return (await Promise.all(raws.map(toHit))).filter((h) => h !== null);
    },

    async listSpecs() {
      // shortcut: the 100 most recently updated issues; older specs drop off the list. Page through when they matter.
      const raw = await get<RawIssue[]>("/issues?state=all&sort=updated&direction=desc&per_page=100");
      const specs = raw.filter((r) => r.pull_request === undefined && (r.sub_issues_summary?.total ?? 0) > 0);
      const open = specs.filter((s) => s.state === "open");
      // Independent reads share the board's concurrency limit.
      const [prs, children] = await Promise.all([
        open.length ? pulls() : new Map<number, PullRequest>(),
        Promise.all(open.map(async (s) => [s.number, await subIssues(s.number)] as const)),
      ]);
      const rows = new Map(children);
      return specs.map((s) => {
        const tickets = (rows.get(s.number) ?? []).map((t) => summary(t, prs));
        return {
          id: String(s.number),
          title: s.title,
          state: s.state,
          total: s.sub_issues_summary?.total ?? 0,
          completed: s.sub_issues_summary?.completed ?? 0,
          ...countTickets(tickets),
        };
      });
    },

    async getSpec(id) {
      const n = asNumber(id);
      const [raw, children, prs, editedAt] = await Promise.all([get<RawIssue>(`/issues/${n}`), subIssues(n), pulls(), read(() => bodyEditedAt(n))]);
      return {
        id,
        label: `spec #${raw.number}`,
        title: raw.title,
        state: raw.state,
        body: raw.body ?? "",
        editedAt,
        createdAt: raw.created_at,
        location: { kind: "github", url: raw.html_url },
        tickets: await withSize(await withWaitsOn(children.map((t) => toRow(t, prs)))),
      };
    },

    async getTicket(_spec, id) {
      const n = asNumber(id);
      // shortcut: the first 100 timeline events; a ticket with more loses its latest history. Page through when that happens.
      const [raw, allPulls, blockedBy, blocking, parent, timeline] = await Promise.all([
        get<RawIssue>(`/issues/${n}`),
        rawPulls(),
        get<RawIssue[]>(`/issues/${n}/dependencies/blocked_by?per_page=100`),
        get<RawIssue[]>(`/issues/${n}/dependencies/blocking?per_page=100`),
        parentOf(n),
        get<TimelineEvent[]>(`/issues/${n}/timeline?per_page=100`),
      ]);
      const row = summary(raw, pullsByIssue(allPulls));
      const closingPulls = new Set(allPulls.filter((p) => closedIssues(p.body).includes(n)).map((p) => p.number));
      return {
        id: String(raw.number),
        label: row.label,
        title: raw.title,
        state: raw.state,
        body: raw.body ?? "",
        location: { kind: "github", url: raw.html_url },
        labels: row.labels,
        status: row.status,
        note: null,
        pr: row.pr,
        parent: parent ? { id: String(parent.number), title: parent.title } : null,
        blockedBy: await toRefs(blockedBy),
        blocking: await toRefs(blocking),
        history: ticketHistory(timeline, { createdAt: raw.created_at, spec: parent ? `#${parent.number}` : null, viewer, repo, closingPulls }),
      };
    },
  };
}
