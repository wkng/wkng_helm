import { experimental_useRpcMutation, experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { cn } from "@/lib/utils";
import { rpcContract } from "../rpc";
import { outlineButton } from "./ui";

/** Settings: the gh accounts on this Mac, and which one gh and git over HTTPS use. */
export function GithubAccounts() {
  const { data, error, isLoading } = experimental_useRpcQuery({ contract: rpcContract, method: "githubAccounts", input: null });
  const sw = experimental_useRpcMutation({ contract: rpcContract, method: "switchGithubAccount" });
  if (isLoading) return <p className="text-sm text-muted-foreground">Loading gh accounts…</p>;
  if (error) return <p className="text-sm text-destructive">{error.message}</p>;
  if (!data?.length) return <p className="text-sm text-muted-foreground">gh is not logged in to github.com. Run gh auth login.</p>;
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
        {data.map((a) => (
          <li key={a.login} className="flex items-center gap-2.5 px-3 py-2">
            <span className="font-mono text-[13px]">{a.login}</span>
            {a.active && <span className="rounded border border-border px-1.5 py-0.5 text-[11px] text-success">active</span>}
            {!a.ok && <span className="text-[11px] text-destructive">token not working</span>}
            <span className="flex-1" />
            {!a.active && (
              <button
                onClick={() => sw.mutate({ login: a.login }).catch(() => undefined)}
                disabled={sw.isPending}
                className={cn(outlineButton, "py-1 text-xs")}
              >
                Make active
              </button>
            )}
          </li>
        ))}
      </ul>
      {sw.error && <p className="text-xs text-destructive">{sw.error.message}</p>}
      <p className="text-xs text-muted-foreground">
        Switching changes gh and git over HTTPS for the whole Mac, your terminal too. The foreman itself always uses each project's own account.
      </p>
    </div>
  );
}
