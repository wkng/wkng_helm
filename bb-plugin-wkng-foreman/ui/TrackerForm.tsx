import { experimental_useRpcMutation, experimental_useRpcQuery, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { useId, useState } from "react";
import { cn } from "@/lib/utils";
import { rpcContract } from "../rpc";

type Project = PluginRpcResult<(typeof rpcContract)["projects"]>[number];
type Kind = "github" | "local";

/** Where a project keeps its specs and tickets: GitHub issues, or markdown files in the project. */
export function TrackerForm({ project, onDone }: { project: Project; onDone?: () => void }) {
  const t = project.tracker;
  const start: Project["suggested"] = !t
    ? project.suggested
    : t.kind === "github"
      ? { ...project.suggested, ...t }
      : { ...project.suggested, kind: "local", directory: t.directory, repository: t.code?.repository ?? "", githubUser: t.code?.githubUser ?? "" };
  const [kind, setKind] = useState<Kind>(start.kind);
  const [repository, setRepository] = useState(start.repository);
  const [githubUser, setGithubUser] = useState(start.githubUser);
  const [directory, setDirectory] = useState(start.directory);
  const [nightly, setNightly] = useState(t?.kind === "github" && t.nightly);
  const save = experimental_useRpcMutation({ contract: rpcContract, method: "setTracker" });
  const { data: accounts } = experimental_useRpcQuery({ contract: rpcContract, method: "githubAccounts", input: null });
  // Logged-in accounts, plus the saved one if gh no longer has it, so the form shows what is stored.
  const logins = [...new Set([...(accounts ?? []).map((a) => a.login), ...(githubUser ? [githubUser] : [])])];
  const ids = { repo: useId(), user: useId(), dir: useId() };

  async function submit() {
    const gh = { repository: repository.trim(), githubUser: githubUser.trim() };
    // A local tracker's GitHub repo is optional: both fields blank means no Code tab.
    const tracker =
      kind === "github"
        ? { kind, ...gh, nightly }
        : { kind, directory: directory.trim(), code: gh.repository || gh.githubUser ? gh : null };
    await save.mutate({ project: project.id, tracker });
    onDone?.();
  }

  const input = "h-8 rounded-lg border border-border bg-background px-2 font-mono text-sm";
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit().catch(() => undefined); // the failure shows from save.error
      }} className="flex flex-col gap-4">
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">Where does {project.name} keep its tickets?</legend>
        {(
          [
            ["github", "GitHub issues", "A spec is an issue with sub-issues."],
            ["local", "Markdown files in the project", "<folder>/<spec>/spec.md and <folder>/<spec>/issues/NN-*.md."],
          ] as const
        ).map(([value, label, hint]) => (
          <label key={value} className={cn("flex cursor-pointer gap-3 rounded-lg border border-border p-3", kind === value && "bg-accent")}>
            <input type="radio" name="kind" value={value} checked={kind === value} onChange={() => setKind(value)} className="mt-1" />
            <span className="flex flex-col gap-0.5">
              <span className="text-sm font-medium">{label}</span>
              <span className="text-xs text-muted-foreground">{hint}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <div className="grid grid-cols-[140px_1fr] items-center gap-x-3 gap-y-2 text-sm">
        {kind === "local" && (
          <>
            <label htmlFor={ids.dir}>Folder</label>
            <input id={ids.dir} required value={directory} onChange={(e) => setDirectory(e.target.value)} placeholder=".scratch" className={input} />
            <p className="col-span-2 mt-2 text-xs text-muted-foreground">
              Optional: the GitHub repo, to show the code that resolved each ticket.
            </p>
          </>
        )}
        <label htmlFor={ids.repo}>Repository</label>
        <input
          id={ids.repo}
          required={kind === "github"}
          value={repository}
          onChange={(e) => setRepository(e.target.value)}
          placeholder="owner/name"
          className={input}
        />
        <label htmlFor={ids.user}>gh account</label>
        <select
          id={ids.user}
          required={kind === "github" || repository.trim() !== ""}
          value={githubUser}
          onChange={(e) => setGithubUser(e.target.value)}
          className={input}
        >
          <option value="">{accounts ? "Pick a gh account" : "Loading gh accounts…"}</option>
          {logins.map((login) => (
            <option key={login} value={login}>
              {login}
            </option>
          ))}
        </select>
      </div>

      {kind === "github" && (
        <label className="flex cursor-pointer items-start gap-3 text-sm">
          <input type="checkbox" checked={nightly} onChange={(e) => setNightly(e.target.checked)} className="mt-0.5" />
          <span className="flex flex-col gap-0.5">
            <span>Run nightly at 02:00</span>
            <span className="text-xs text-muted-foreground">The foreman takes this project's open afk issues (up to "Max issues per run" in Settings) and opens a PR for each that passes review.</span>
          </span>
        </label>
      )}

      {save.error && (
        <p role="alert" className="text-sm text-destructive">
          {save.error.message}
        </p>
      )}
      <div className="flex gap-2">
        <button type="submit" disabled={save.isPending} className="rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
          {save.isPending ? "Saving…" : "Save"}
        </button>
        {onDone && (
          <button type="button" onClick={onDone} className="rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-accent">
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
