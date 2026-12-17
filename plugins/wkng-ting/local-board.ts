// The local markdown tracker: `<dir>/<slug>/spec.md` is a spec and `<dir>/<slug>/issues/NN-*.md` its
// tickets, each with a `Status:` line and a `Blocked by:` line (mattpocock/skills' local issue tracker).
import { countTickets, matchesSearch, storiesOf, type Board, type SearchHit, type SpecDetail, type TicketRef, type TicketRow, type TicketStatus } from "./board.ts";

/** Files of one project, by path relative to the project folder. */
export type ProjectFiles = {
  /** Every file under `dir`, as paths relative to `dir`. */
  list(dir: string): Promise<string[]>;
  /** The file's text, or null when it does not exist. */
  read(path: string): Promise<string | null>;
  /** The exact revision read by the board. */
  locate(path: string): { commit: string; url: string };
};

type Doc = { title: string | null; status: string | null; blockedBy: number[]; body: string };

/** Title from the first `# ` heading (without a leading "01: "), the `Status:` value and the `Blocked by:` numbers. */
export function parseDoc(text: string): Doc {
  const lines = text.split(/\r?\n/);
  const heading = lines.findIndex((l) => /^#\s+\S/.test(l));
  const title = heading === -1 ? null : lines[heading].replace(/^#\s+/, "").replace(/^\d+\s*[:.]\s*/, "").trim();
  const status = text.match(/^\**Status:?\**:?\s*(.+)$/m)?.[1].replace(/[`*]/g, "").trim() || null;
  const blockedLine = text.match(/^\s*(?:[-*]\s+)?\**Blocked by:?\**:?(.*)$/im)?.[1] ?? "";
  // Parentheses hold prose ("None (can start immediately)", "02 (the API from 01)"); only the bare numbers count.
  const blockedBy = [...blockedLine.replace(/\([^)]*\)/g, "").matchAll(/\b\d{1,3}\b/g)].map((m) => Number(m[0]));
  const body = heading === -1 ? text : lines.slice(heading + 1).join("\n");
  return { title, status, blockedBy, body: body.trim() };
}

/** Our label → the canonical role, from docs/agents/triage-labels.md's table. Labels not in the table are their own role. */
export function parseTriageLabels(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of text.matchAll(/^\|\s*`([^`]+)`\s*\|\s*`([^`]+)`\s*\|/gm)) out.set(m[2], m[1]);
  return out;
}

/** Where a local ticket stands. The first matching rule wins. */
export function localStatus(role: string | null, openBlockers: number): TicketStatus {
  if (role === "resolved") return "done";
  if (role === "wontfix") return "closed";
  if (role === "needs-info" || role === "needs-triage") return "triage";
  if (openBlockers > 0) return "waiting";
  if (role === "ready-for-agent") return "ready";
  if (role === "ready-for-human") return "human";
  return "triage";
}

const isClosed = (s: TicketStatus) => s === "done" || s === "closed";
const pad = (n: number) => String(n).padStart(2, "0");

type Ticket = { n: number; path: string; doc: Doc; status: TicketStatus; note: string | null; blockedBy: number[] };

/** Path relative to a spec folder. Nested notes are not tickets. */
export function ticketNumber(path: string): number | null {
  const match = /^issues\/(\d{1,3})-[^/]*\.md$/.exec(path);
  return match ? Number(match[1]) : null;
}

export function createLocalBoard(files: ProjectFiles, dir: string, specThreadId?: string): Board {
  async function layout() {
    const specs = new Map<string, { spec: boolean; issues: Map<number, string> }>();
    for (const path of await files.list(dir)) {
      const [slug, ...rest] = path.split("/");
      const entry = specs.get(slug) ?? { spec: false, issues: new Map<number, string>() };
      if (rest.length === 1 && rest[0] === "spec.md") entry.spec = true;
      const issue = ticketNumber(rest.join("/"));
      if (issue !== null) entry.issues.set(issue, `${dir}/${path}`);
      if (entry.spec || entry.issues.size) specs.set(slug, entry);
    }
    return specs;
  }

  let roles: Promise<Map<string, string>> | null = null;
  const role = async (status: string | null) => {
    roles ??= files.read("docs/agents/triage-labels.md").then((t) => (t ? parseTriageLabels(t) : new Map()));
    return status === null ? null : ((await roles).get(status) ?? status);
  };

  async function read(path: string): Promise<string> {
    const text = await files.read(path);
    if (text === null) throw new Error(`${path} disappeared while reading`);
    return text;
  }

  async function loadSpec(slug: string, entry: { spec: boolean; issues: Map<number, string> }) {
    const specPath = `${dir}/${slug}/spec.md`;
    const [specDoc, raw] = await Promise.all([
      entry.spec ? read(specPath).then(parseDoc) : null,
      Promise.all([...entry.issues].sort(([a], [b]) => a - b).map(async ([n, path]) => ({ n, path, doc: parseDoc(await read(path)) }))),
    ]);
    const tickets: Ticket[] = [];
    // Two passes: a ticket waits only on blockers that are still open.
    const settled = new Map<number, TicketStatus>();
    for (const t of raw) settled.set(t.n, localStatus(await role(t.doc.status), 0));
    for (const t of raw) {
      const r = await role(t.doc.status);
      const open = t.doc.blockedBy.filter((b) => !isClosed(settled.get(b) ?? "todo")).length;
      const status = localStatus(r, open);
      const note = status === "triage" ? (t.doc.status ?? "no Status line") : null;
      tickets.push({ n: t.n, path: t.path, doc: t.doc, status, note, blockedBy: t.doc.blockedBy });
    }
    const specRole = await role(specDoc?.status ?? null);
    const state =
      specRole === "resolved" || specRole === "wontfix" || (tickets.length > 0 && tickets.every((t) => isClosed(t.status)))
        ? ("closed" as const)
        : ("open" as const);
    return { slug, specPath, specDoc, tickets, state };
  }

  // A blocker missing from the spec counts as open.
  const openBlockers = (t: Ticket, all: Ticket[]) => t.blockedBy.filter((b) => !isClosed(all.find((o) => o.n === b)?.status ?? "todo"));

  const toRow = (t: Ticket, all: Ticket[]): TicketRow => ({
    id: pad(t.n),
    label: pad(t.n),
    title: t.doc.title ?? t.path.split("/").pop()!,
    status: t.status,
    note: t.note,
    blockedBy: openBlockers(t, all).length,
    waitsOn: openBlockers(t, all).map(pad),
    pr: null,
    prSize: null,
    closedAt: null,
    createdAt: null,
    stories: storiesOf(t.doc.body),
  });

  const toRef = (slug: string) => (t: Ticket): TicketRef => ({
    id: pad(t.n),
    label: pad(t.n),
    title: t.doc.title ?? pad(t.n),
    state: isClosed(t.status) ? "closed" : "open",
    spec: slug,
  });

  const local = (path: string) => ({ kind: "local" as const, path, file: files.locate(path) });

  async function spec(slug: string) {
    const entry = (await layout()).get(slug);
    if (!entry) throw new Error(`no spec ${slug.slice(0, 60)} in ${dir}`);
    return loadSpec(slug, entry);
  }

  return {
    async listSpecs() {
      const specs = await Promise.all([...(await layout())].map(([slug, entry]) => loadSpec(slug, entry)));
      return specs.map((s) => {
        const rows = s.tickets.map((t) => toRow(t, s.tickets));
        return {
          id: s.slug,
          title: s.specDoc?.title ?? s.slug,
          state: s.state,
          total: rows.length,
          completed: rows.filter((t) => isClosed(t.status)).length,
          ...(s.state === "open" ? countTickets(rows) : countTickets([])),
        };
      });
    },

    async search(query) {
      const specs = await Promise.all([...(await layout())].map(([slug, entry]) => loadSpec(slug, entry)));
      return specs.flatMap((s): SearchHit[] => {
        const title = s.specDoc?.title ?? s.slug;
        const spec: SearchHit[] = matchesSearch({ id: s.slug, title }, query) ? [{ kind: "spec", id: s.slug, label: `${dir}/${s.slug}`, title, spec: null }] : [];
        const tickets = s.tickets
          .map((t) => toRow(t, s.tickets))
          .filter((r) => matchesSearch(r, query))
          .map((r): SearchHit => ({ kind: "ticket", id: r.id, label: r.label, title: r.title, spec: { id: s.slug, title } }));
        return [...spec, ...tickets];
      });
    },

    async getSpec(slug): Promise<SpecDetail> {
      const s = await spec(slug);
      return {
        specThreadId,
        id: s.slug,
        label: `${dir}/${s.slug}`,
        title: s.specDoc?.title ?? s.slug,
        state: s.state,
        body: s.specDoc?.body ?? "",
        editedAt: null,
        createdAt: null,
        location: local(s.specDoc ? s.specPath : `${dir}/${s.slug}`),
        tickets: s.tickets.map((t) => toRow(t, s.tickets)),
      };
    },

    async getTicket(slug, id) {
      const s = await spec(slug);
      const n = /^\d{1,3}$/.test(id) ? Number(id) : NaN;
      const t = s.tickets.find((x) => x.n === n);
      if (!t) throw new Error(`no ticket ${id.slice(0, 10)} in ${dir}/${slug.slice(0, 60)}`);
      const row = toRow(t, s.tickets);
      const status = await role(t.doc.status);
      return {
        specThreadId,
        canTriage: !!specThreadId && (status === "needs-triage" || status === "needs-info"),
        id: row.id,
        label: row.label,
        title: row.title,
        state: isClosed(t.status) ? "closed" : "open",
        body: t.doc.body,
        location: local(t.path),
        labels: t.doc.status ? [t.doc.status] : [],
        status: t.status,
        note: t.note,
        pr: null,
        parent: { id: s.slug, title: s.specDoc?.title ?? s.slug },
        // A blocker missing from the spec still counts as open, so it shows rather than vanishing.
        blockedBy: t.blockedBy.map((b) => {
          const o = s.tickets.find((x) => x.n === b);
          return o ? toRef(s.slug)(o) : { id: pad(b), label: pad(b), title: "not in this spec", state: "open" as const, spec: s.slug };
        }),
        blocking: s.tickets.filter((o) => o.blockedBy.includes(t.n)).map(toRef(s.slug)),
        history: [],
      };
    },
  };
}
