import { experimental_useRpcMutation, experimental_useRpcQuery, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { useId, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { rpcContract } from "../rpc";
import { Button, Card } from "./ui";

type Project = PluginRpcResult<(typeof rpcContract)["projects"]>[number];
type Suggested = PluginRpcResult<(typeof rpcContract)["suggestTracker"]>;

type FormProps = { project: Project; onDone?: () => void };

/** Where a project keeps its specs and tickets: GitHub issues, or markdown files in the project. */
export function TrackerForm(props: FormProps) {
  const { data, error } = experimental_useRpcQuery({ contract: rpcContract, method: "suggestTracker", input: { project: props.project.id } });
  const { data: accounts } = experimental_useRpcQuery({ contract: rpcContract, method: "githubAccounts", input: null });
  if (!data) return error ? <p role="alert">{error.message}</p> : <p role="status">Reading project settings…</p>;
  return <TrackerFields {...props} suggested={data} accounts={accounts} />;
}

function TrackerFields({ project, onDone, suggested, accounts }: FormProps & {
  suggested: Suggested;
  accounts: PluginRpcResult<(typeof rpcContract)["githubAccounts"]> | undefined;
}) {
  const t = project.tracker;
  const start: Suggested = !t
    ? suggested
    : t.kind === "github"
      ? { ...suggested, ...t }
      : { ...suggested, kind: "local", directory: t.directory, repository: t.code?.repository ?? "", githubUser: t.code?.githubUser ?? "" };
  const [kind, setKind] = useState<Suggested["kind"]>(start.kind);
  const [repository, setRepository] = useState(start.repository);
  const [githubUser, setGithubUser] = useState(start.githubUser);
  const [directory, setDirectory] = useState(start.directory);
  const [baseBranch, setBaseBranch] = useState(t?.kind === "local" ? (t.code?.baseBranch ?? "") : "");
  const [nightly, setNightly] = useState(t?.kind === "github" && t.nightly);
  const [pullRequests, setPullRequests] = useState<"ticket" | "spec">(t?.pullRequests ?? "ticket");
  const save = experimental_useRpcMutation({ contract: rpcContract, method: "setTracker" });
  // Logged-in accounts, plus the saved one if gh no longer has it, so the form shows what is stored.
  const logins = [...new Set([...(accounts ?? []).map((a) => a.login), ...(githubUser ? [githubUser] : [])])];
  const ids = { repo: useId(), user: useId(), dir: useId(), branch: useId(), prs: useId() };

  async function submit() {
    const gh = { repository: repository.trim(), githubUser: githubUser.trim() };
    // A local tracker's GitHub repo is optional: both fields blank means no Code tab.
    const tracker =
      kind === "github"
        ? { kind, ...gh, nightly, pullRequests }
        : { kind, directory: directory.trim(), code: gh.repository || gh.githubUser ? { ...gh, baseBranch: baseBranch.trim() || null } : null, pullRequests };
    await save.mutate({ project: project.id, tracker });
    onDone?.();
  }

  const showPrs = kind === "github" || repository.trim() !== "";
  const input =
    "h-8 min-w-0 flex-1 rounded-sm border border-[var(--ting-control-border,var(--border))] bg-popover px-2.5 font-mono text-xs text-foreground outline-none placeholder:text-subtle-foreground focus:border-[var(--ting-accent-border,var(--ring))]";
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
                  ? "border-[var(--ting-accent-border,var(--input))] bg-[var(--ting-accent-surface,var(--accent))] [box-shadow:var(--ting-accent-card-shadow,none)]"
                  : "border-border bg-[var(--ting-card,transparent)] [box-shadow:var(--ting-card-shadow,none)] hover:bg-accent/50",
              )}
            >
              <input type="radio" name="kind" value={value} checked={kind === value} onChange={() => setKind(value)} className="peer sr-only" />
              <span
                aria-hidden
                className={cn(
                  "mt-px flex size-4 shrink-0 items-center justify-center rounded-full border-[1.5px]",
                  kind === value ? "border-[var(--ting-accent,var(--foreground))]" : "border-input",
                )}
              >
                {kind === value && <span className="size-1.75 rounded-full bg-[var(--ting-accent,var(--foreground))]" />}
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
                Optional: the GitHub repo, to show the code that resolved each ticket and to run tickets. With it, tickets are read and runs build on its base branch on GitHub (the checkout's current branch unless set below), never on this Mac's unpushed commits.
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
          {kind === "local" && (
            <Field label="Base branch" htmlFor={ids.branch}>
              <input
                id={ids.branch}
                value={baseBranch}
                onChange={(e) => setBaseBranch(e.target.value)}
                placeholder="The checkout's current branch"
                className={input}
              />
            </Field>
          )}
          {showPrs && (
            <Field label="Pull requests" labelId={ids.prs}>
              <div role="radiogroup" aria-labelledby={ids.prs} className="flex h-8 flex-1 gap-0.5 rounded-[9px] border border-border bg-background p-[3px]">
                {(
                  [
                    ["ticket", "One per ticket"],
                    ["spec", "One per spec"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={pullRequests === value}
                    onClick={() => setPullRequests(value)}
                    className={cn(
                      "flex-1 basis-0 rounded-[6px] text-xs leading-4 font-medium text-muted-foreground hover:text-foreground",
                      pullRequests === value &&
                        "bg-[var(--ting-control-active,var(--accent))] text-foreground [box-shadow:var(--ting-control-shadow,none)]",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </Field>
          )}
          {showPrs && pullRequests === "spec" && (
            <p className="px-4 pb-3.5 text-xs leading-[17px] text-muted-foreground">
              Each ticket of a spec is pushed to ting/spec-&lt;spec&gt; and adds to that branch's PR. A spec's tickets run one at a time.
              {kind === "local" && " The PR targets the branch checked out in the project folder when you queue tickets. Push that branch first."}
            </p>
          )}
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
                    ? "justify-end border-[var(--ting-accent,var(--foreground))]/40 bg-[var(--ting-accent-strong,var(--foreground))]"
                    : "justify-start border-input bg-[var(--ting-control,var(--muted))]",
                )}
              >
                <span className={cn("size-3.5 rounded-full shadow-sm", nightly ? "bg-[var(--ting-on-accent,var(--background))]" : "bg-muted-foreground")} />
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
  labelId,
  first,
  children,
}: {
  label: string;
  htmlFor?: string;
  labelId?: string;
  first?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cn("flex min-h-13 items-center gap-4 py-2.5 pr-2.5 pl-4", !first && "border-t border-border-hairline")}>
      <label htmlFor={htmlFor} id={labelId} className="w-35 shrink-0 text-[13px] text-foreground/85">
        {label}
      </label>
      {children}
    </div>
  );
}
