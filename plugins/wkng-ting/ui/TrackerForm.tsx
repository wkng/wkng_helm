import { experimental_useRpcMutation, experimental_useRpcQuery, useBbNavigate, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { useId, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { defaultSpecialists, trialPrompt, type ExecutionSkills, type Role, type SpecialistConfig } from "../execution-skills";
import { rpcContract } from "../rpc";
import { setAutoPublish } from "./approve";
import { PANEL_PATH, routePath } from "./route";
import { Button, Card } from "./ui";

type Project = PluginRpcResult<(typeof rpcContract)["projects"]>[number];
type Suggested = PluginRpcResult<(typeof rpcContract)["suggestTracker"]>;

type FormProps = { project: Project; onDone?: () => void };

/** Where a project keeps its specs and tickets: GitHub Issues or the shared Ting backlog. */
export function TrackerForm(props: FormProps) {
  const { data, error } = experimental_useRpcQuery({ contract: rpcContract, method: "suggestTracker", input: { project: props.project.id } });
  const { data: accounts } = experimental_useRpcQuery({ contract: rpcContract, method: "githubAccounts", input: null });
  if (!data) return error ? <p role="alert">{error.message}</p> : <p role="status">Reading project settings…</p>;
  return <TrackerFields key={props.project.id} {...props} suggested={data} accounts={accounts} />;
}

function TrackerFields({ project, onDone, suggested, accounts }: FormProps & {
  suggested: Suggested;
  accounts: PluginRpcResult<(typeof rpcContract)["githubAccounts"]> | undefined;
}) {
  const t = project.tracker;
  const [skills, setSkills] = useState<Partial<ExecutionSkills> | null>(null);
  const [mode, setMode] = useState<SpecialistConfig["mode"] | null>(null);
  const start = t?.kind === "github" ? t : t?.code ?? suggested;
  const [kind, setKind] = useState<"ting" | "github">(t?.kind === "github" ? "github" : "ting");
  const [repository, setRepository] = useState(start.repository);
  const [githubUser, setGithubUser] = useState(start.githubUser);
  const [baseBranch, setBaseBranch] = useState(t && t.kind !== "github" ? (t.code?.baseBranch ?? "") : "");
  const [evidence, setEvidence] = useState(t ? t.evidence ?? "off" : "automatic");
  const [publishes, setPublishes] = useState(project.autoPublishes !== null && project.autoPublishes.toLowerCase() === start.repository.toLowerCase());
  const [unsaved, setUnsaved] = useState<string>();
  const [nightly, setNightly] = useState(t?.kind === "github" && t.nightly);
  const [pullRequests, setPullRequests] = useState<"ticket" | "spec">(t?.pullRequests ?? "ticket");
  const save = experimental_useRpcMutation({ contract: rpcContract, method: "setTracker" });
  // Logged-in accounts, plus the saved one if gh no longer has it, so the form shows what is stored.
  const logins = [...new Set([...(accounts ?? []).map((a) => a.login), ...(githubUser ? [githubUser] : [])])];
  const ids = { repo: useId(), user: useId(), branch: useId(), prs: useId() };

  async function submit() {
    const gh = { repository: repository.trim(), githubUser: githubUser.trim() };
    const tracker =
      kind === "github"
        ? { kind, ...gh, nightly, pullRequests }
        : { kind, code: gh.repository ? { ...gh, baseBranch: baseBranch.trim() || null } : null, pullRequests: "spec" as const };
    // Skills and specialists are left out while unchanged here, so what was chosen on the skills page stays.
    const specialists = mode && { ...(t?.specialists ?? defaultSpecialists), mode };
    await save.mutate({ project: project.id, tracker: { ...tracker, evidence, ...(skills && { skills }), ...(specialists && { specialists }) } });
    const allowed = evidence === "automatic" && publishes && gh.repository ? gh.repository : null;
    if (allowed !== project.autoPublishes) await setAutoPublish({ project: project.id, repository: allowed });
    onDone?.();
  }

  const showPrs = kind === "github";
  const input =
    "h-8 min-w-0 flex-1 rounded-sm border border-[var(--ting-control-border,var(--border))] bg-popover px-2.5 font-mono text-xs text-foreground outline-none placeholder:text-subtle-foreground focus:border-[var(--ting-accent-border,var(--ring))]";
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setUnsaved(undefined);
        submit().catch((error: unknown) => setUnsaved(error instanceof Error ? error.message : String(error)));
      }}
      className="flex flex-col gap-6"
    >
      <fieldset className="flex flex-col gap-2.5">
        <legend className="mb-2.5 text-[10.5px] leading-3.5 font-semibold tracking-[0.09em] text-muted-foreground uppercase">Where tickets live</legend>
        <div className="flex gap-2.5">
          {(
            [
              ["github", "GitHub issues", "A spec is an issue with sub-issues."],
              ["ting", "Ting", "Shared across bb projects. Assign a repository per ticket."],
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
          {kind === "github" ? "GitHub" : "Implementation target (optional)"}
        </h2>
        <Card>
          <Field label="PR evidence" htmlFor={ids.repo + "-evidence"} first>
            <select id={ids.repo + "-evidence"} className={input} value={evidence} onChange={e => setEvidence(e.target.value as typeof evidence)}>
              <option value="off">Off</option>
              <option value="manual">Only when I ask</option>
              <option value="automatic">With every ticket</option>
            </select>
          </Field>
          <p className="px-4 pb-3 text-xs text-muted-foreground">With every ticket: the implementer saves screenshots and a short report while it works. Capturing from the Evidence tab starts a separate Claude Code thread. Publishing waits for your approval.</p>
          {evidence === "automatic" && (
            <label className="flex cursor-pointer gap-2.5 px-4 pb-3.5 text-xs">
              <input type="checkbox" className="mt-0.5 shrink-0" checked={publishes} onChange={e => setPublishes(e.target.checked)} />
              <span className="flex flex-col gap-0.75">
                <span className="font-medium">Publish without asking, if the repository is private</span>
                <span className="leading-[17px] text-muted-foreground">Ting puts the report on the pull request when the ticket passes. Nobody checks it for private data first.</span>
              </span>
            </label>
          )}
          <Field label="Repository" htmlFor={ids.repo} first>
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
              required={kind === "github" || !!repository.trim()}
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
          {kind === "ting" && (
            <Field label="Base branch" htmlFor={ids.branch}>
              <input
                id={ids.branch}
                value={baseBranch}
                onChange={(e) => setBaseBranch(e.target.value)}
                placeholder="The repo's default branch"
                className={input}
              />
            </Field>
          )}
          {showPrs ? (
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
          ) : null}
          {showPrs && pullRequests === "spec" ? (
            <p className="px-4 pb-3.5 text-xs leading-[17px] text-muted-foreground">
              Each ticket of a spec is pushed to ting/spec-&lt;spec&gt; and adds to that branch's PR. A spec's tickets run one at a time.
            </p>
          ) : null}
        </Card>
      </section>

      <details className="text-xs">
        <summary className="cursor-pointer font-medium">Project skills</summary>
        <ProjectSkills project={project.id} skills={skills ?? t?.skills ?? {}} change={setSkills} isSetUp={!!t} mode={mode ?? (t?.specialists ?? defaultSpecialists).mode} changeMode={setMode} />
      </details>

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
                    ? "border-[var(--ting-accent,var(--foreground))]/40 bg-[var(--ting-accent-strong,var(--foreground))]"
                    : "border-input bg-[var(--ting-control,var(--muted))]",
                )}
              >
                <span className={cn("size-3.5 rounded-full shadow-sm transition-[translate,background-color] duration-150 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none", nightly ? "translate-x-3.5 bg-[var(--ting-on-accent,var(--background))]" : "bg-muted-foreground")} />
              </span>
            </label>
          </Card>
        </section>
      )}

      {unsaved ? (
        <p role="alert" className="text-sm text-destructive">
          {unsaved}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        {onDone ? (
          <Button variant="secondary" onClick={onDone}>
            Cancel
          </Button>
        ) : null}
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

const roles = [
  ["ticketSkill", "Implement and fix"], ["reviewSkill", "Review code"],
] as const;
const control = "w-full min-w-0 rounded-md border border-border bg-popover px-2 py-1.5 text-foreground";
function ProjectSkills({ project, skills, change, isSetUp, mode, changeMode }: {
  project: string; skills: Partial<ExecutionSkills>; change: (next: Partial<ExecutionSkills>) => void;
  isSetUp: boolean; mode: SpecialistConfig["mode"]; changeMode: (next: SpecialistConfig["mode"]) => void;
}) {
  const { data, error } = experimental_useRpcQuery({ contract: rpcContract, method: "skillCatalog", input: { project } });
  const navigate = useBbNavigate();
  const [provider, setProvider] = useState<"claude-code" | "codex">("claude-code");
  const [trial, setTrial] = useState("");
  const [task, setTask] = useState("");
  if (!data) return <p role="status">{error?.message ?? "Reading installed skills…"}</p>;
  const available = data.skills.filter(s => s.providers.includes(provider));
  const selected = available.find(s => s.name === trial);
  const workers = data.skills.filter(s => s.providers.includes("claude-code"));
  function update(role: Role, name: string) {
    const next = { ...skills };
    if (name) next[role] = name;
    else delete next[role];
    change(next);
  }
  return <div className="mt-4 flex flex-col gap-3 leading-4">
    <strong>Try a skill</strong>
    <p className="text-muted-foreground">Copy a feedback prompt into a separate thread. This keeps your automation settings unchanged.</p>
    <div className="flex gap-2">
      <select aria-label="Trial provider" className={control + " max-w-32"} value={provider}
        onChange={e => { setProvider(e.target.value === "codex" ? "codex" : "claude-code"); setTrial(""); }}>
        <option value="claude-code">Claude Code</option><option value="codex">Codex</option>
      </select>
      <select aria-label="Trial skill" className={control} value={trial} onChange={e => setTrial(e.target.value)}>
        <option value="">{available.length ? "Choose a skill" : "No skills available"}</option>
        {available.map(s => <option key={s.name}>{s.name}</option>)}
      </select>
    </div>
    {selected ? <>
      <p className="max-h-24 overflow-auto text-muted-foreground">{selected.description}</p>
      <textarea aria-label="Trial task" className={control} placeholder="What should the skill look at?"
        value={task} onChange={e => setTask(e.target.value)} />
      {task.trim() ? <label>Prompt · select to copy
        <textarea readOnly rows={6} className={control + " mt-1 font-mono"} onFocus={e => e.currentTarget.select()}
          value={trialPrompt(selected.name, provider, task)} />
      </label> : null}
    </> : null}
    <strong className="mt-1 border-t border-border pt-4">Automation</strong>
    <p className="text-muted-foreground">Only choose skills that support the role’s workflow. Saving changes affects future runs in this project.</p>
    {roles.map(([role, label]) => {
      const current = skills[role]?.replace(/^\//, "") ?? "";
      const inherited = data.defaults[role].replace(/^\//, "");
      const missing = !workers.some(s => s.name === (current || inherited));
      return <label key={role} className="flex flex-col gap-1">{label}
        <select className={control} value={current} onChange={e => update(role, e.target.value)}>
          <option value="">Inherit · {inherited}</option>
          {current && missing ? <option value={current}>{current}</option> : null}
          {workers.map(s => <option key={s.name}>{s.name}</option>)}
        </select>
        {missing ? <span role="alert">Unavailable in this project. Runs using this skill will stop.</span> : null}
      </label>;
    })}
    <strong className="mt-1 border-t border-border pt-4">Specialists</strong>
    <p className="text-muted-foreground">Extra skills a Ting ticket can add to its implementer or reviewer. Each one uses more tokens.</p>
    <label className="flex flex-col gap-1">Who chooses
      <select className={control} value={mode} onChange={e => changeMode(e.target.value as SpecialistConfig["mode"])}>
        <option value="manual">Manual · you choose per ticket</option>
        <option value="suggest">Suggest · the spec thread asks you</option>
        <option value="automatic">Automatic · the spec thread chooses</option>
      </select>
    </label>
    {isSetUp ? <Button variant="secondary" className="self-start"
      onClick={() => navigate.toPluginPanel(PANEL_PATH, { subPath: routePath({ project, spec: null, ticket: null, settings: true, skills: true }) })}>Choose skills</Button>
      : <p className="text-muted-foreground">Save the settings first, then choose the skills here.</p>}
  </div>;
}
