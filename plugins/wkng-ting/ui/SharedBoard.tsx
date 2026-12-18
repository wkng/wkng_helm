import { Markdown, UrlLink, experimental_useRpcMutation, experimental_useRpcQuery, useBbNavigate, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import { exportPlan } from "../backlog";
import { rpcContract } from "../rpc";
import { setupPrompt } from "./setup-prompt";
import { PANEL_PATH } from "./route";
import { Button, Card } from "./ui";

type Projects = PluginRpcResult<typeof rpcContract.projects>;
type Spec = PluginRpcResult<typeof rpcContract.backlog>[number];
type Ticket = Spec["tickets"][number];
const field = "w-full rounded-md border border-border bg-popover px-3 py-2 text-sm text-foreground focus:border-ring";
const label = "text-[11px] font-semibold uppercase tracking-wide text-muted-foreground";

function useShared(project: string, path: string) {
  const navigate = useBbNavigate();
  const result = experimental_useRpcQuery({ contract: rpcContract, method: "backlog", input: null });
  const selected = path.split("/")[2];
  const open = (id: number | "new") => navigate.toPluginPanel(PANEL_PATH, { subPath: `${project}/~backlog/${id}` });
  return { ...result, selected, open };
}

export function SharedList({ project, path }: { project: string; path: string }) {
  const { data, selected, open } = useShared(project, path);
  const [query, search] = useState("");
  const q = query.trim().toLowerCase();
  const matches = data?.filter(s => [`S-${s.id} ${s.title}`, ...s.tickets.map(t => `T-${t.id} ${t.title}`)].some(v => v.toLowerCase().includes(q)));
  return <>
    <div className="flex items-center justify-between">
      <span className={label}>Shared backlog</span>
      <Button variant="primary" size="sm" onClick={() => open("new")}>New spec</Button>
    </div>
    <input type="search" aria-label="Search shared specs and tickets" className={field} placeholder="Search specs and tickets" value={query} onChange={e => search(e.target.value)} />
    <div className="min-h-0 flex-1 overflow-y-auto">
      {matches?.map(s => (
        <button key={s.id} onClick={() => open(s.id)} aria-current={selected === String(s.id)}
          className="flex w-full flex-col gap-1 rounded-md p-2 text-left text-sm hover:bg-accent aria-current:bg-accent">
          <span className="w-full truncate font-medium">{s.title}</span>
          <span className="text-xs text-muted-foreground">S-{s.id} · {s.tickets.filter(t => t.status === "done").length}/{s.tickets.length} done</span>
        </button>
      ))}
      {!matches?.length && data && <p className="p-2 text-xs text-muted-foreground">{q ? "No matches" : "No shared specs yet"}</p>}
    </div>
  </>;
}

type Context = { project: string; projects: Projects };
export function SharedBoard({ project, projects, path }: Context & { path: string }) {
  const { data, error, selected, open } = useShared(project, path);
  const [exporting, setExporting] = useState(false);
  const [editing, edit] = useState<Spec | null>(null);
  const save = experimental_useRpcMutation({ contract: rpcContract, method: "saveSpec" });
  const plan = experimental_useRpcMutation({ contract: rpcContract, method: "planSpec" });
  const navigate = useBbNavigate();
  const spec = data?.find(s => String(s.id) === selected);
  const current = projects.find(p => p.id === project);
  return <div className="h-full overflow-y-auto">
    <main className="mx-auto flex max-w-[820px] flex-col gap-5 p-7 text-sm">
      <div className="flex items-center justify-between gap-3">
        <span className={label}>Ting / {spec ? `S-${spec.id}` : "Shared backlog"}</span>
        <span className="text-xs text-muted-foreground">All projects on this bb server</span>
      </div>
      <details className="rounded-lg border border-border px-4 py-3">
        <summary className="cursor-pointer font-medium">Set up skills and import .scratch</summary>
        <p className="my-3 text-xs leading-5 text-muted-foreground">
          Copy this prompt into a project thread in {current?.name}. It previews local plans before sharing them across this bb server.
          Existing files stay in place.
        </p>
        <textarea readOnly aria-label="Setup and migration prompt" className={field} rows={9}
          value={setupPrompt(project)} onFocus={e => e.currentTarget.select()} />
      </details>
      {(error || save.error || plan.error) && <p role="alert" className="text-destructive">{(error ?? save.error ?? plan.error)?.message}</p>}
      {!data ? <p>Loading backlog…</p> : selected === "new" || editing ? (
        <Editor initial={editing ?? undefined} pending={save.isPending} cancel={spec ? () => edit(null) : undefined}
          submit={fields => save.mutate({ ...fields, ...(editing && { id: editing.id, revision: editing.revision }) })
            .then(s => { edit(null); open(s.id); }).catch(() => undefined)} />
      ) : spec ? <>
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-xl font-semibold break-words">{spec.title}</h1>
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={() => setExporting(!exporting)}>{exporting ? "Hide export" : "Export Markdown"}</Button>
            <Button variant="ghost" onClick={() => edit(spec)}>Edit spec</Button>
            <Button variant="secondary" disabled={plan.isPending} onClick={() => spec.thread ? navigate.toThread(spec.thread)
              : plan.mutate({ id: spec.id, project }).then(id => navigate.toThread(id)).catch(() => undefined)}>
              {spec.thread ? "Open planning thread" : `Plan in ${current?.name}`}
            </Button>
          </div>
        </header>
        {exporting && <label className="flex flex-col gap-2 text-xs text-muted-foreground">
          Copy this Markdown to keep a backup outside bb.
          <textarea className={field} readOnly rows={8} onFocus={e => e.currentTarget.select()} value={exportPlan(spec)} />
        </label>}
        {spec.body && <Markdown content={spec.body} className="leading-6 text-foreground/85" />}
        <Tickets spec={spec} projects={projects} project={project} />
      </> : <>
        <h1 className="text-2xl font-semibold">Shared backlog</h1>
        <p className="max-w-lg leading-6 text-muted-foreground">Plan in bb and assign each ticket to the project that will implement it. Specs and tickets stay in Ting. Only implementation changes go to GitHub.</p>
        <div><Button variant="primary" onClick={() => open("new")}>Create a spec</Button></div>
        {data.map(s => <button key={s.id} onClick={() => open(s.id)} className="flex items-center gap-4 border-b border-border py-3 text-left hover:text-muted-foreground">
          <span className="font-mono text-xs text-muted-foreground">S-{s.id}</span>
          <span className="flex-1 truncate font-medium">{s.title}</span>
          <span className="text-xs">{s.tickets.length} tickets</span>
        </button>)}
      </>}
    </main>
  </div>;
}

function Editor({ initial, submit, cancel, pending, children }: {
  initial?: { title: string; body: string }; submit(fields: { title: string; body: string }): void;
  cancel?: () => void; pending: boolean; children?: React.ReactNode;
}) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [body, setBody] = useState(initial?.body ?? "");
  return <form className="flex flex-col gap-3" onSubmit={e => { e.preventDefault(); submit({ title, body }); }}>
    <input aria-label="Title" className={field} value={title} onChange={e => setTitle(e.target.value)} placeholder="Title" required maxLength={200} />
    <textarea aria-label="Description" className={field} rows={children ? 5 : 10} value={body} onChange={e => setBody(e.target.value)} placeholder="Describe the work in Markdown" maxLength={60000} />
    {children}
    <div className="flex justify-end gap-2">
      {cancel && <Button variant="ghost" onClick={cancel}>Cancel</Button>}
      <Button variant="primary" type="submit" disabled={!title.trim() || pending}>Save {children ? "ticket" : "spec"}</Button>
    </div>
  </form>;
}

function Tickets({ spec, projects, project }: Context & { spec: Spec }) {
  const [editing, edit] = useState<Ticket | "new" | null>(null);
  const save = experimental_useRpcMutation({ contract: rpcContract, method: "saveTicket" });
  const run = experimental_useRpcMutation({ contract: rpcContract, method: "runTicket" });
  const stop = experimental_useRpcMutation({ contract: rpcContract, method: "stopTicket" });
  const error = save.error ?? run.error ?? stop.error;
  const editor = (t?: Ticket) => <Editor key={t?.id ?? "new"} initial={t} pending={save.isPending} cancel={() => edit(null)}
    submit={fields => save.mutate({ ...fields, ...(t && { id: t.id, revision: t.revision }), spec: spec.id, project: target || null, status, after })
      .then(() => edit(null)).catch(() => undefined)}>
    <div className="flex gap-2">
      <select aria-label="Implementation project" className={field} disabled={!!t?.pr} value={target} onChange={e => setTarget(e.target.value)}>
        <option value="">Unassigned</option>
        {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <select aria-label="Dependency" className={field} value={after ?? ""} onChange={e => setAfter(Number(e.target.value) || null)}>
        <option value="">No dependency</option>
        {spec.tickets.filter(item => item.id !== t?.id).map(item =>
          <option key={item.id} value={item.id}>After T-{item.id} · {item.title}</option>)}
      </select>
      <select aria-label="Status" className={field} value={status} onChange={e => setStatus(e.target.value as Ticket["status"])}>
        <option value="todo">To do</option><option value="ready">Ready</option><option value="review">Review</option><option value="done">Done</option>
      </select>
    </div>
  </Editor>;
  const [after, setAfter] = useState<number | null>(null);
  const [target, setTarget] = useState("");
  const [status, setStatus] = useState<Ticket["status"]>("todo");
  function begin(t?: Ticket) {
    setAfter(t?.after ?? null);
    setTarget(t ? t.project ?? "" : project);
    setStatus(t?.status ?? "todo");
    edit(t ?? "new");
  }
  return <>
    <div className="flex items-center justify-between border-t border-border pt-5">
      <h2 className="font-semibold">Tickets · {spec.tickets.length}</h2>
      <Button variant="primary" size="sm" disabled={editing !== null} onClick={() => begin()}>Add ticket</Button>
    </div>
    {error && <p role="alert" className="text-destructive">{error.message}</p>}
    {editing === "new" && editor()}
    {spec.tickets.map(t => {
      const p = projects.find(p => p.id === t.project);
      const blocked = t.after && spec.tickets.find(item => item.id === t.after)?.status !== "done";
      const ready = t.status === "ready" && !!p && !blocked;
      return <Card key={t.id} className="gap-3 p-4">
        {editing && editing !== "new" && editing.id === t.id ? editor(editing) : <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-muted-foreground">T-{t.id}</span>
            <h3 className="min-w-0 flex-1 font-medium break-words">{t.title}</h3>
            {t.running ? <Button variant="secondary" size="sm" disabled={stop.isPending} onClick={() => stop.mutate({ id: t.id }).catch(() => undefined)}>Stop</Button> : <>
              <Button variant="ghost" size="sm" disabled={editing !== null} onClick={() => begin(t)}>Edit</Button>
              {ready && <Button variant="primary" size="sm" disabled={run.isPending} onClick={() => run.mutate({ id: t.id, revision: t.revision }).catch(() => undefined)}>Implement</Button>}
            </>}
          </div>
          <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
            <span>{p?.name ?? (t.project ? "Missing project" : "Unassigned")}</span>
            <span className="capitalize">{t.running ? "Running" : t.status === "todo" ? "To do" : t.status}</span>
            {blocked && <span>Waiting for T-{t.after}</span>}
            {t.pr && <UrlLink className="underline" href={t.pr}>Pull request</UrlLink>}
          </div>
          {t.result && <p className="text-xs break-words">{t.result}</p>}
          {t.body && <Markdown content={t.body} className="text-sm leading-6 text-foreground/80" />}
        </>}
      </Card>;
    })}
  </>;
}
