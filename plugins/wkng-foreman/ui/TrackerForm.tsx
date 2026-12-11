import { experimental_useRpcMutation, experimental_useRpcQuery, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { useId, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { rpcContract } from "../rpc";
import { Button, Card } from "./ui";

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

  const input =
    "h-8 min-w-0 flex-1 rounded-sm border border-[var(--foreman-control-border,var(--border))] bg-popover px-2.5 font-mono text-xs text-foreground outline-none placeholder:text-subtle-foreground focus:border-[var(--foreman-accent-border,var(--ring))]";
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit().catch(() => undefined); // the failure shows from save.error
      }}
      className="flex flex-col gap-6"
    >
      <fieldset className="flex flex-col gap-2.5">
        <legend className="mb-2.5 text-[10.5px] leading-3.5 font-semibold tracking-[0.09em] text-muted-foreground uppercase">Where tickets live</legend>
        <div className="flex gap-2.5">
          {(
            [
              ["github", "GitHub issues", "A spec is an issue with sub-issues."],
              ["local", "Markdown files in the project", "<folder>/<spec>/spec.md and <folder>/<spec>/issues/NN-*.md."],
            ] as const
          ).map(([value, label, hint]) => (
            <label
              key={value}
              className={cn(
                "flex flex-1 basis-0 cursor-pointer gap-2.5 rounded-[12px] border p-3.5 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                kind === value
                  ? "border-[var(--foreman-accent-border,var(--input))] bg-[var(--foreman-accent-surface,var(--accent))] [box-shadow:var(--foreman-accent-card-shadow,none)]"
                  : "border-border bg-[var(--foreman-card,transparent)] [box-shadow:var(--foreman-card-shadow,none)] hover:bg-accent/50",
              )}
            >
              <input type="radio" name="kind" value={value} checked={kind === value} onChange={() => setKind(value)} className="peer sr-only" />
              <span
                aria-hidden
                className={cn(
                  "mt-px flex size-4 shrink-0 items-center justify-center rounded-full border-[1.5px]",
                  kind === value ? "border-[var(--foreman-accent,var(--foreground))]" : "border-input",
                )}
              >
                {kind === value && <span className="size-1.75 rounded-full bg-[var(--foreman-accent,var(--foreground))]" />}
              </span>
              <span className="flex min-w-0 flex-col gap-0.75">
                <span className={cn("text-[13px] leading-4 font-semibold", kind !== value && "text-foreground/85")}>{label}</span>
                <span className="text-xs leading-[17px] break-words text-muted-foreground">{hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <section className="flex flex-col gap-2.5">
        <h2 className="text-[10.5px] leading-3.5 font-semibold tracking-[0.09em] text-muted-foreground uppercase">
          {kind === "github" ? "GitHub" : "Files"}
        </h2>
        <Card>
          {kind === "local" && (
            <>
              <Field label="Folder" htmlFor={ids.dir} first>
                <input id={ids.dir} required value={directory} onChange={(e) => setDirectory(e.target.value)} placeholder=".scratch" className={input} />
              </Field>
              <p className="border-t border-border-hairline px-4 pt-3 pb-1 text-xs text-muted-foreground">
                Optional: the GitHub repo, to show the code that resolved each ticket.
              </p>
            </>
          )}
          <Field label="Repository" htmlFor={ids.repo} first={kind === "github"}>
            <input
              id={ids.repo}
              required={kind === "github"}
              value={repository}
              onChange={(e) => setRepository(e.target.value)}
              placeholder="owner/name"
              className={input}
            />
          </Field>
          <Field label="gh account" htmlFor={ids.user}>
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
          </Field>
        </Card>
      </section>

      {kind === "github" && (
        <section className="flex flex-col gap-2.5">
          <h2 className="text-[10.5px] leading-3.5 font-semibold tracking-[0.09em] text-muted-foreground uppercase">Automation</h2>
          <Card>
            <label className="flex cursor-pointer items-center gap-4 px-4 py-3.5">
              <span className="flex min-w-0 flex-1 flex-col gap-0.75">
                <span className="text-[13px] leading-4 font-medium">Run nightly at 02:00</span>
                <span className="text-xs leading-[17px] text-muted-foreground">
                  Takes this project's open afk issues (up to "Max issues per run" in Settings) and opens a PR for each that passes review.
                </span>
              </span>
              <input type="checkbox" role="switch" checked={nightly} onChange={(e) => setNightly(e.target.checked)} className="peer sr-only" />
              <span
                aria-hidden
                className={cn(
                  "flex h-5 w-8.5 shrink-0 items-center rounded-full border px-0.5 transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-ring motion-reduce:transition-none",
                  nightly
                    ? "justify-end border-[var(--foreman-accent,var(--foreground))]/40 bg-[var(--foreman-accent-strong,var(--foreground))]"
                    : "justify-start border-input bg-[var(--foreman-control,var(--muted))]",
                )}
              >
                <span className={cn("size-3.5 rounded-full shadow-sm", nightly ? "bg-[var(--foreman-on-accent,var(--background))]" : "bg-muted-foreground")} />
              </span>
            </label>
          </Card>
        </section>
      )}

      {save.error && (
        <p role="alert" className="text-sm text-destructive">
          {save.error.message}
        </p>
      )}
      <div className="flex justify-end gap-2">
        {onDone && (
          <Button variant="secondary" onClick={onDone}>
            Cancel
          </Button>
        )}
        <Button type="submit" variant="primary" disabled={save.isPending}>
          {save.isPending ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
}

/** One labelled row of a settings card; rows after the first get a divider. */
function Field({
  label,
  htmlFor,
  first,
  children,
}: {
  label: string;
  htmlFor?: string;
  first?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cn("flex min-h-13 items-center gap-4 py-2.5 pr-2.5 pl-4", !first && "border-t border-border-hairline")}>
      <label htmlFor={htmlFor} className="w-35 shrink-0 text-[13px] text-foreground/85">
        {label}
      </label>
      {children}
    </div>
  );
}
