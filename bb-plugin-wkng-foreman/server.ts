// bb-plugin-wkng-foreman — turns `afk` GitHub issues into reviewed PRs.
// The control flow lives in foreman.ts; this file wires it to bb, GitHub and git.
import { PluginCliError, cliCommand, defineCli, type BbPluginApi } from "@get-bb/plugin-sdk";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { MAX_ISSUES_CAP, runForeman, selectIssues, type ForemanDeps } from "./foreman.ts";
import { createGit } from "./git.ts";
import { createGitHub } from "./github.ts";
import { versionLine } from "./version.ts";

const PROVIDER = "claude-code";
const REASONING = ["low", "medium", "high", "xhigh", "max"];
const LOG_LIMIT = 500;

type RunState = { startedAt: string; finishedAt?: string; lines: string[] };

const run = promisify(execFile);

// The token comes from the user's own gh login, read fresh for each run, so there is
// no second credential to store. It is never logged or given to an agent.
async function ghToken(user: string): Promise<string> {
  try {
    const { stdout } = await run("gh", ["auth", "token", "--hostname", "github.com", "--user", user]);
    const token = stdout.trim();
    if (token) return token;
  } catch (error) {
    const reason = (error as { code?: string }).code === "ENOENT" ? "gh not found on PATH" : "gh auth token failed";
    throw new PluginCliError(`${reason} for ${user}`, { code: "not_configured", hint: `gh auth login (as ${user})` });
  }
  throw new PluginCliError(`gh has no token for ${user}`, { code: "not_configured", hint: `gh auth login (as ${user})` });
}

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    project: { type: "project", label: "bb project the foreman works in" },
    repository: {
      type: "string",
      label: "GitHub repository (owner/name)",
      default: "wkng/wkng_helm",
      experimental_schema: z.string().regex(/^[\w.-]+\/[\w.-]+$/, "Use owner/name"),
    },
    githubUser: {
      type: "string",
      label: "gh account to act as (must be logged in: gh auth login)",
      default: "wkng",
      experimental_schema: z.string().regex(/^[\w-]+$/, "GitHub username"),
    },
    maxIssues: {
      type: "number",
      label: `Max issues per run (1–${MAX_ISSUES_CAP})`,
      default: MAX_ISSUES_CAP,
      experimental_schema: z.number().int().min(1).max(MAX_ISSUES_CAP),
    },
    implementerModel: { type: "string", label: "Implementer model", default: "claude-opus-5-5" },
    implementerReasoning: {
      type: "select",
      label: "Implementer reasoning",
      options: REASONING,
      default: "medium",
    },
    reviewerModel: { type: "string", label: "Reviewer model", default: "claude-opus-5-5" },
    reviewerReasoning: {
      type: "select",
      label: "Reviewer reasoning",
      options: REASONING,
      default: "high",
    },
    nightly: {
      type: "boolean",
      label: "Run nightly at 02:00 (server time)",
      default: false,
    },
  });

  let current: { controller: AbortController; state: RunState } | null = null;

  async function config() {
    const s = await settings.get();
    if (!s.project) {
      throw new PluginCliError("no project configured", {
        code: "not_configured",
        hint: "bb plugin config wkng-foreman set project <proj_id>",
      });
    }
    return { ...s, project: String(s.project), githubToken: await ghToken(s.githubUser) };
  }

  function buildDeps(
    s: Awaited<ReturnType<typeof config>>,
    signal: AbortSignal,
    log: (line: string) => void,
  ): ForemanDeps {
    const threads = bb.sdk.threads;
    async function spawn(title: string, prompt: string, model: string, reasoning: string, baseBranch?: string) {
      const project = await bb.sdk.projects.get({ projectId: s.project, signal });
      const hostId = project.sources.find((src) => src.isDefault)?.hostId;
      if (!hostId) throw new Error(`project ${s.project} has no default source host`);
      const thread = await threads.spawn({
        projectId: s.project,
        providerId: PROVIDER,
        model,
        reasoningLevel: reasoning,
        permissionMode: "auto", // never inherit `full`: workers stay in the workspace sandbox
        title,
        prompt,
        environment: {
          type: "host",
          hostId,
          workspace: {
            type: "managed-worktree",
            baseBranch: baseBranch ? { kind: "named", name: baseBranch } : { kind: "default" },
          },
        },
      });
      return String(thread.id);
    }
    return {
      github: createGitHub(s.repository, s.githubToken, signal),
      git: createGit(`https://github.com/${s.repository}.git`, async () => s.githubToken),
      log,
      agents: {
        spawnImplementer: (issue, prompt) =>
          spawn(
            `foreman #${issue.number}: ${issue.title}`.slice(0, 80),
            prompt,
            s.implementerModel,
            s.implementerReasoning,
          ),
        spawnReviewer: (issue, branch, round, prompt) =>
          spawn(`foreman #${issue.number} review ${round}`, prompt, s.reviewerModel, s.reviewerReasoning, branch),
        async waitIdle(threadId, timeoutMs) {
          const result = await threads.wait({ threadId, status: "idle", timeoutMs, signal });
          if (result.target.kind === "status" && "thread" in result && result.thread.status !== "idle") {
            throw new Error(`thread ${threadId} ended in status ${result.thread.status}`);
          }
        },
        async send(threadId, text) {
          await threads.send({ threadId, mode: "auto", input: [{ type: "text", text, mentions: [] }] });
        },
        async output(threadId) {
          return (await threads.output({ threadId, signal })).output ?? "";
        },
        async workspace(threadId) {
          const thread = await threads.get({ threadId, signal });
          if (!thread.environmentId) throw new Error(`thread ${threadId} has no environment`);
          const env = await bb.sdk.environments.get({ environmentId: thread.environmentId, signal });
          if (!env.path || !env.branchName) {
            throw new Error(`environment ${env.id} has no path or branch`);
          }
          return { path: env.path, branch: env.branchName };
        },
        async archive(threadId) {
          await threads.archive({ threadId });
        },
        async stop(threadId) {
          await threads.stop({ threadId });
        },
      },
    };
  }

  async function start(only?: number): Promise<string> {
    if (current && !current.state.finishedAt) {
      throw new PluginCliError("a foreman run is already in progress", {
        code: "already_running",
        hint: "bb wkng-foreman status",
      });
    }
    const s = await config();
    const controller = new AbortController();
    const state: RunState = { startedAt: new Date().toISOString(), lines: [] };
    const log = (line: string) => {
      const stamped = `${new Date().toISOString()} ${line}`;
      state.lines.push(stamped);
      if (state.lines.length > LOG_LIMIT) state.lines.shift();
      bb.log.info(`foreman: ${line}`);
    };
    current = { controller, state };
    const deps = buildDeps(s, controller.signal, log);
    void runForeman(
      deps,
      {
        maxIssues: s.maxIssues,
        baseRef: "origin/main",
        implementerTimeoutMs: 2 * 60 * 60_000,
        fixTimeoutMs: 60 * 60_000,
        reviewerTimeoutMs: 45 * 60_000,
      },
      controller.signal,
      only,
    )
      .catch((error: unknown) => log(`run failed: ${error instanceof Error ? error.message : String(error)}`))
      .finally(async () => {
        state.finishedAt = new Date().toISOString();
        await bb.storage.kv.set("lastRun", state);
      });
    return state.startedAt;
  }

  bb.cli.register(
    defineCli({
      name: "wkng-foreman",
      summary: "Turn afk GitHub issues into reviewed PRs with Claude Code threads",
      commands: {
        run: cliCommand({
          summary: `Start a run in the background (at most ${MAX_ISSUES_CAP} issues)`,
          options: {
            issue: { type: "integer", min: 1, max: 1_000_000, description: "Only this issue number, if it is eligible" },
          },
          async run(input) {
            const issue = input.options.issue;
            const startedAt = await start(issue === undefined ? undefined : Number(issue));
            return {
              exitCode: 0,
              stdout: `Foreman run started at ${startedAt}. Follow it with: bb wkng-foreman status`,
            };
          },
        }),
        plan: cliCommand({
          summary: "List the issues a run would pick now, without changing anything",
          async run() {
            const s = await config();
            const controller = new AbortController();
            const deps = buildDeps(s, controller.signal, () => {});
            const picked = await selectIssues(deps, s.maxIssues);
            const text = picked.length
              ? picked.map((c) => `#${c.number} ${c.title}`).join("\n")
              : "No eligible afk issues.";
            return { exitCode: 0, stdout: text };
          },
        }),
        status: cliCommand({
          summary: "Show the current or last run's log",
          async run() {
            const state = current?.state ?? (await bb.storage.kv.get<RunState>("lastRun"));
            if (!state) return { exitCode: 0, stdout: "No runs yet." };
            const head = state.finishedAt
              ? `Last run ${state.startedAt} → ${state.finishedAt}`
              : `Running since ${state.startedAt}`;
            return { exitCode: 0, stdout: [head, ...state.lines.slice(-100)].join("\n") };
          },
        }),
        stop: cliCommand({
          summary: "Stop the current run: stops its threads and removes in-progress labels",
          async run() {
            if (!current || current.state.finishedAt) return { exitCode: 0, stdout: "No run in progress." };
            current.controller.abort();
            return { exitCode: 0, stdout: "Stopping. Check with: bb wkng-foreman status" };
          },
        }),
        version: cliCommand({
          summary: "Print the plugin version",
          async run() {
            return { exitCode: 0, stdout: versionLine() };
          },
        }),
      },
    }),
  );

  bb.background.schedule("nightly", "0 2 * * *", async () => {
    if (!(await settings.get()).nightly) return;
    await start();
  });

  bb.onDispose(() => {
    current?.controller.abort();
  });

  bb.log.info("loaded");
}

