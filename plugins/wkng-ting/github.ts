// Minimal GitHub REST client for Ting. Deliberately has no merge call.
import type { Candidate, GitHubClient, Issue } from "./ting.ts";

const API = "https://api.github.com";
const TRUSTED = ["OWNER", "MEMBER", "COLLABORATOR"];

/** Only text from people with write access reaches an agent prompt. */
export function isTrusted(authorAssociation: string | undefined): boolean {
  return TRUSTED.includes(authorAssociation ?? "");
}

type RawIssue = {
  number: number;
  title: string;
  body: string | null;
  labels: Array<{ name: string } | string>;
  pull_request?: unknown;
  author_association?: string;
  issue_dependencies_summary?: { blocked_by?: number };
  sub_issues_summary?: { total?: number; completed?: number };
};

/** Why GitHub can't be reached, or null when it can. Any answer about the repository counts, also a refusal. */
export async function githubProblem(repository: string): Promise<string | null> {
  try {
    const { status } = await fetch(`${API}/repos/${repository}/branches/main`, { signal: AbortSignal.timeout(10_000) });
    return status < 500 ? null : `status ${status}`;
  } catch (error) {
    return error instanceof Error ? error.message : "unknown error";
  }
}

export function githubRest(token: string, signal: AbortSignal, prefix = "", version = "2022-11-28") {
  return async function call<T>(method: string, path: string, body?: unknown, requestSignal = signal): Promise<T> {
    const res = await fetch(`${API}${prefix}${path}`, {
      method,
      signal: requestSignal,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": version,
        "user-agent": "bb-plugin-wkng-ting",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      // Response bodies from GitHub carry no secrets; keep them short in errors.
      const text = (await res.text()).slice(0, 300);
      throw new Error(`GitHub ${method} ${path} failed: ${res.status} ${text}`);
    }
    return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
  };
}

export function createGitHub(
  repo: string,
  token: string,
  signal: AbortSignal,
): GitHubClient {
  const call = githubRest(token, signal, `/repos/${repo}`);
  const labelNames = (raw: RawIssue) =>
    raw.labels.map((l) => (typeof l === "string" ? l : l.name));

  return {
    async listAfkIssues(): Promise<Candidate[]> {
      // shortcut: one page of 100, enough for a nightly cap of 3; paginate if the afk queue grows past 100.
      const raw = await call<RawIssue[]>(
        "GET",
        "/issues?state=open&labels=afk&sort=created&direction=asc&per_page=100",
      );
      return raw
        .filter((r) => r.pull_request === undefined && isTrusted(r.author_association))
        .map((r) => ({ number: r.number, title: r.title, labels: labelNames(r) }));
    },
    async openBlockerCount(n) {
      const raw = await call<RawIssue>("GET", `/issues/${n}`);
      return raw.issue_dependencies_summary?.blocked_by ?? 0;
    },
    async openSubIssueCount(n) {
      const raw = await call<RawIssue>("GET", `/issues/${n}`);
      const s = raw.sub_issues_summary;
      return (s?.total ?? 0) - (s?.completed ?? 0);
    },
    async getIssue(n): Promise<Issue> {
      const raw = await call<RawIssue>("GET", `/issues/${n}`);
      if (!isTrusted(raw.author_association)) {
        throw new Error(`issue #${n} was not written by a repository collaborator`);
      }
      const comments = await call<Array<{ body: string | null; author_association?: string }>>(
        "GET",
        `/issues/${n}/comments?per_page=100`,
      );
      return {
        number: raw.number,
        title: raw.title,
        body: raw.body ?? "",
        comments: comments
          .filter((c) => isTrusted(c.author_association))
          .map((c) => c.body ?? ""),
      };
    },
    async addLabel(n, label) {
      await call("POST", `/issues/${n}/labels`, { labels: [label] });
    },
    async removeLabel(n, label) {
      try {
        // Stop runs after the worker's signal has already been aborted.
        const cleanup = label === "in-progress" && signal.aborted ? AbortSignal.timeout(5_000) : signal;
        await call("DELETE", `/issues/${n}/labels/${encodeURIComponent(label)}`, undefined, cleanup);
      } catch (error) {
        // Removing a label that is not on the issue is a no-op for us.
        if (!(error instanceof Error && error.message.includes(" 404 "))) throw error;
      }
    },
    async comment(n, body) {
      await call("POST", `/issues/${n}/comments`, { body });
    },
    async openPullRequest({ head, base, title, body, draft }) {
      const pr = await call<{ number: number }>("POST", "/pulls", {
        head,
        draft,
        base,
        title,
        body,
      });
      return pr.number;
    },
    async findOpenPullRequest(head) {
      const owner = repo.split("/")[0]!;
      const pulls = await call<Array<{ number: number; body: string | null; head: { sha: string }; base: { ref: string } }>>(
        "GET",
        `/pulls?state=open&head=${encodeURIComponent(`${owner}:${head}`)}&per_page=1`,
      );
      const pr = pulls[0];
      return pr ? { number: pr.number, sha: pr.head.sha, base: pr.base.ref, body: pr.body ?? "" } : null;
    },
    async editPullRequestBody(pr, body) {
      await call("PATCH", `/pulls/${pr}`, { body });
    },
    async branchExists(branch) {
      try {
        await call("GET", `/branches/${branch.split("/").map(encodeURIComponent).join("/")}`);
        return true;
      } catch (error) {
        if (error instanceof Error && error.message.includes(" 404 ")) return false;
        throw error;
      }
    },
    async contains(branch, commit) {
      try {
        const { status } = await call<{ status: string }>("GET", `/compare/${commit}...${encodeURIComponent(branch)}?per_page=1`);
        return status === "ahead" || status === "identical";
      } catch (error) {
        if (error instanceof Error && error.message.includes(" 404 ")) return false; // GitHub lacks the commit or the branch
        throw error;
      }
    },
    async parentIssue(n) {
      try {
        const raw = await call<RawIssue>("GET", `/issues/${n}/parent`);
        return { number: raw.number, title: raw.title };
      } catch (error) {
        if (error instanceof Error && error.message.includes(" 404 ")) return null; // no parent
        throw error;
      }
    },
  };
}

export async function closeDraft(repository: string, token: string, number: number, branch: string) {
  const call = githubRest(token, AbortSignal.timeout(30_000), `/repos/${repository}`);
  const path = `/pulls/${number}`;
  const pr = await call<{ state: string; draft: boolean; head: { ref: string } }>("GET", path);
  if (pr.state === "closed") return;
  if (!pr.draft || pr.head.ref !== branch) throw new Error(`PR #${number} is no longer a draft for ${branch}. Close it before dropping the spec.`);
  await call("PATCH", path, { state: "closed" });
}
