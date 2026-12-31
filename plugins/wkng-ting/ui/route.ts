export const PANEL_PATH = "ting";

/** `settings`: the project's settings page instead of its specs, or the skills page that opens from it. */
export type Route = { project: string | null; spec: string | null; ticket: string | null; settings?: true; skills?: true };

// "~" is not in ITEM, so no spec id can be this segment.
const SETTINGS = "~settings";
const SKILLS = "skills";

// Ids we put in URLs: bb project ids, GitHub issue numbers, local spec slugs and ticket numbers.
// None of them needs percent-encoding, so a segment that would is not one of ours.
const PROJECT = /^proj_[a-z0-9]{1,40}$/;
const ITEM = /^[\w.-]{1,100}$/;
const ok = (re: RegExp, s: string | undefined) => (s !== undefined && re.test(s) && s !== "." && s !== ".." ? s : null);

/** `subPath` is untrusted URL text: "<project>[/<spec>[/<ticket>]]" or "<project>/~settings[/skills]". Anything else is the empty page. */
export function parseRoute(subPath: string): Route {
  const [p, s, t] = subPath.split("/");
  const project = ok(PROJECT, p);
  if (project !== null && s === SETTINGS && t === undefined) return { project, spec: null, ticket: null, settings: true };
  if (project !== null && s === SETTINGS && t === SKILLS) return { project, spec: null, ticket: null, settings: true, skills: true };
  const spec = project === null ? null : ok(ITEM, s);
  const ticket = spec === null ? null : ok(ITEM, t);
  return { project, spec, ticket };
}

export const routePath = (r: Route) =>
  r.project && r.settings ? [r.project, SETTINGS, ...(r.skills ? [SKILLS] : [])].join("/") : [r.project, r.project && r.spec, r.project && r.spec && r.ticket].filter(Boolean).join("/");

export function sharedView(path: string, kind?: "ting" | "github" | "local") {
  const { settings, spec } = parseRoute(path);
  const section = path.split("/")[1];
  if (settings) return false;
  if (section === "~backlog") return true;
  if (kind === "local") return !spec && section !== "~legacy";
  return kind !== "github";
}

/** The views of a ticket that open from its page. `request`: that page, asking what should change. */
export const ticketViews = ["code", "evidence", "review", "run", "request"] as const;
export type TicketView = (typeof ticketViews)[number];

/** "<project>/~backlog/<spec>[/code|/evidence]" or "<project>/~backlog/<spec>/T-<ticket>[/<view>]". An unknown view is the ticket's own page. */
export function sharedRoute(path: string) {
  const [, , spec, ticket, view] = path.split("/");
  if (ticket === "code" || ticket === "evidence") return { spec: spec || null, ticket: null, view: ticket } as const;
  return { spec: spec || null, ticket: ticket || null, view: ticketViews.find(v => v === view) ?? null };
}
