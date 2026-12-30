import { experimental_useRpcQuery, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { rpcContract } from "../rpc";
import { field, SpecForm, type Projects } from "./BacklogForms";
import { BoardLoading } from "./Loading";
import { PANEL_PATH, sharedRoute } from "./route";
import { setupPrompt } from "./setup-prompt";
import { sharedPath } from "./shared";
import { SpecView } from "./SpecView";
import { TicketView } from "./TicketView";

/** Ting's own specs: a new one, the page of one, or the page of one of its tickets. */
export function SharedBoard({ project, projects, path }: { project: string; projects: Projects; path: string }) {
  const { data, error } = experimental_useRpcQuery({ contract: rpcContract, method: "backlog", input: null });
  const navigate = useBbNavigate();
  const route = sharedRoute(path);
  const open = (id?: number, home = project) => navigate.toPluginPanel(PANEL_PATH, { subPath: sharedPath(home, id ? String(id) : null) });
  const current = projects.find(p => p.id === project);
  if (route.spec === "new") return <SpecForm project={project} projects={projects} onSaved={open} onCancel={() => open()} />;
  if (!data && !error) return <BoardLoading>Loading specs…</BoardLoading>;
  const spec = data?.find(s => String(s.id) === route.spec);
  const alert = error && <p role="alert" className="text-sm text-destructive">{error.message}</p>;
  if (!spec) return (
    <div className="mx-auto flex h-full max-w-[640px] flex-col justify-center gap-3 overflow-y-auto p-6 text-sm text-muted-foreground">
      {alert}
      <p className="text-center">{!data ? "Couldn’t load your specs." : route.spec ? "Spec not found." : data.length ? "Pick a spec on the left." : "No specs found. Choose New spec to get started."}</p>
      <details className="rounded-lg border border-border px-4 py-3">
        <summary className="cursor-pointer font-medium">Set up skills and import .scratch</summary>
        <p className="my-3 text-xs leading-5 text-muted-foreground">
          Copy this prompt into a project thread in {current?.name}. It previews local plans before sharing them across this bb server.
          Existing files stay in place.
        </p>
        <textarea readOnly aria-label="Setup and migration prompt" className={field} rows={9}
          value={setupPrompt(project)} onFocus={e => e.currentTarget.select()} />
      </details>
    </div>
  );
  const page = { spec, project, projects, alert };
  return route.ticket ? <TicketView key={route.ticket} {...page} id={route.ticket} view={route.view} /> : <SpecView {...page} />;
}
