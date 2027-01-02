import { experimental_useRpcQuery, useBbNavigate, type PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { ProjectProviderForm } from "./ConfigForm.tsx";
import type { ConfigView } from "./profile-config.ts";
import { ProfileCard } from "./ProfileCard.tsx";
import { rpcContract } from "./rpc.ts";

function eaStatusText(view: ConfigView): string {
  if (view.ea.status === "bound") return `Project EA thread ${view.ea.threadId} is bound to ${view.ea.providerId ?? "its provider"}. It keeps its launched selection.`;
  if (view.ea.status === "archived") return `Project EA thread ${view.ea.threadId} is archived. Unarchive it, or confirm a provider replacement to start a new thread.`;
  if (view.ea.status === "missing") return `Project EA thread ${view.ea.threadId} is missing. The binding is not replaced automatically.`;
  if (view.ea.status === "starting") return "A project EA thread is starting.";
  return "No project EA thread is open yet. The next time Project EA is opened, it starts with this project's configuration.";
}

function ConfigBody({ view, projectId }: { view: ConfigView; projectId: ConfigView["project"]["id"] }) {
  return (
    <div className="flex flex-col gap-4">
      <p className="rounded-md border px-3 py-2 text-sm text-muted-foreground">{eaStatusText(view)}</p>
      <ProjectProviderForm view={view} projectId={projectId} />
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-semibold">Agent profiles</h2>
        <p className="text-sm text-muted-foreground">Each profile inherits the project provider unless it has an override. Skills are checked for installation, provider compatibility and whether an agent may invoke them. Active sessions keep the selection they launched with.</p>
      </div>
      {view.profiles.map((profile) => <ProfileCard key={profile.id} view={view} profile={profile} projectId={projectId} />)}
    </div>
  );
}

export function ConfigPanel({ subPath, experimental_search }: PluginNavPanelProps) {
  const projectId = decodeURIComponent(subPath);
  const search = new URLSearchParams(experimental_search ?? "");
  const fromThread = search.get("from");
  const navigate = useBbNavigate();
  const query = experimental_useRpcQuery({ contract: rpcContract, method: "config", input: { projectId } });

  const cancel = () => {
    if (fromThread) {
      navigate.toThread(fromThread);
      return;
    }
    navigate.toProject(projectId);
  };

  const view = query.data;
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="text-lg font-semibold">Project EA configuration — {view?.project.name ?? projectId}</h1>
          <p className="text-sm text-muted-foreground">Choose the project provider and each agent profile. Changes apply to new sessions only and are scoped to this project.</p>
        </div>
        <button type="button" className="rounded-md border px-3 py-1.5 text-sm" onClick={cancel}>Close</button>
      </div>
      {query.error ? <p role="alert" className="text-sm text-destructive">{query.error.message}</p> : null}
      {view ? <ConfigBody key={view.project.id} view={view} projectId={projectId} /> : query.error ? null : <p role="status" className="text-sm text-muted-foreground">Reading providers, models and installed skills…</p>}
    </div>
  );
}
