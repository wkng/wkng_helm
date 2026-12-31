// What GitHub's checks say about one commit. Actions and apps report check runs, older services commit statuses.
import { githubRest } from "./github.ts";

type App = { id: number; slug?: string; name: string } | null;
type Suite = { status: string | null; conclusion: string | null; latest_check_runs_count: number; app: App };
type Run = { name: string; status: string; conclusion: string | null; started_at: string | null; app: App };
type Status = { context: string; state: string };
/** `none`: nothing has reported on the commit. `unreadable`: the account may not see its checks. */
/** `total`: how many checks there are for the commit, the failed ones included. */
export type Checks = { checks: "pending" | "none" | "unreadable" } | { checks: "passing"; total: number } | { checks: "failing"; failing: string[]; total: number };

const PASSED = ["success", "neutral", "skipped"];
const PER_PAGE = 100;

/** Any app or token that can report on a commit picks these names, and they end up in prompts. */
const plainName = (name: string) => name.replace(/[^\p{L}\p{N} ._:/()-]+/gu, " ").replace(/ +/g, " ").trim().slice(0, 80) || "Unnamed check";

export async function readChecks(repository: string, token: string, commit: string): Promise<Checks> {
  const call = githubRest(token, AbortSignal.timeout(30_000), `/repos/${repository}/commits/${commit}`);
  async function all<K extends string, T>(path: string, key: K): Promise<T[]> {
    const found: T[] = [];
    for (let page = 1; ; page++) {
      const batch = (await call<Record<K, T[]>>("GET", `${path}?per_page=${PER_PAGE}&page=${page}`))[key];
      found.push(...batch);
      if (batch.length < PER_PAGE) return found;
    }
  }
  let suites: Suite[], runs: Run[], statuses: Status[];
  try {
    // Suites first. If one is still open here, a job that starts between the two calls cannot be missed.
    suites = await all<"check_suites", Suite>("/check-suites", "check_suites");
    runs = await all<"check_runs", Run>("/check-runs", "check_runs");
    statuses = await all<"statuses", Status>("/status", "statuses");
  } catch (error) {
    // The PR itself could be read, so a refusal here is about the checks. GitHub also hides things behind a 404.
    if (error instanceof Error && / failed: 40[34] /.test(error.message) && !/rate limit/i.test(error.message)) return { checks: "unreadable" };
    throw error;
  }
  // GitHub opens a suite for every installed app, also for those that never report. Actions opens one per workflow,
  // and it stays open between two jobs, when all runs so far are complete.
  const reports = suites.filter(s => s.latest_check_runs_count > 0 || s.app?.slug === "github-actions");
  // A workflow that cancels its own older run leaves that one behind on the same commit.
  const current = runs.filter(r => r.conclusion !== "cancelled" ||
    !runs.some(o => o.name === r.name && o.app?.id === r.app?.id && (o.started_at ?? "") > (r.started_at ?? "")));
  if (reports.some(s => s.status !== "completed") || current.some(r => r.status !== "completed") || statuses.some(s => s.state === "pending"))
    return { checks: "pending" };
  // A workflow file that GitHub cannot start fails without a single run.
  const failing = [...reports.filter(s => !s.latest_check_runs_count && !PASSED.includes(s.conclusion ?? "")).map(s => s.app?.name ?? "A workflow"),
    ...current.filter(r => !PASSED.includes(r.conclusion ?? "")).map(r => r.name),
    ...statuses.filter(s => s.state !== "success").map(s => s.context)];
  const total = reports.filter(s => !s.latest_check_runs_count && !PASSED.includes(s.conclusion ?? "")).length + current.length + statuses.length;
  if (failing.length) return { checks: "failing", failing: [...new Set(failing.map(plainName))], total };
  return reports.length || total ? { checks: "passing", total } : { checks: "none" };
}
