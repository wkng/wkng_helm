export const PANEL_PATH = "foreman";

export type Route = { project: string | null; spec: string | null; ticket: string | null };

// Ids we put in URLs: bb project ids, GitHub issue numbers, local spec slugs and ticket numbers.
// None of them needs percent-encoding, so a segment that would is not one of ours.
const PROJECT = /^proj_[a-z0-9]{1,40}$/;
const ITEM = /^[\w.-]{1,100}$/;
const ok = (re: RegExp, s: string | undefined) => (s !== undefined && re.test(s) && s !== "." && s !== ".." ? s : null);

/** `subPath` is untrusted URL text: "<project>[/<spec>[/<ticket>]]". Anything else is the empty page. */
export function parseRoute(subPath: string): Route {
  const [p, s, t] = subPath.split("/");
  const project = ok(PROJECT, p);
  const spec = project === null ? null : ok(ITEM, s);
  const ticket = spec === null ? null : ok(ITEM, t);
  return { project, spec, ticket };
}

export const routePath = (r: Route) => [r.project, r.project && r.spec, r.project && r.spec && r.ticket].filter(Boolean).join("/");
