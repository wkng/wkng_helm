import { experimental_useRpcMutation, experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { rpcContract } from "../rpc";
import { Button } from "./ui";

/** A markdown tracker's base branch against GitHub; undefined while it loads, null when the tracker has none. */
export function useBranchSync(project: string) {
  return experimental_useRpcQuery({ contract: rpcContract, method: "branchSync", input: { project } });
}

/** Why Implement is off for this project now, or null. */
export function useImplementBlock(project: string): string | null {
  const reasons = useBranchSync(project).data?.reasons ?? [];
  return reasons.length ? reasons.join(" ") : null;
}

/** What the checkout has on the base branch and GitHub lacks, with Push when pushing brings GitHub up to date. */
export function BranchNotice({ project }: { project: string }) {
  const { data, error } = useBranchSync(project);
  const push = experimental_useRpcMutation({ contract: rpcContract, method: "pushBase" });
  if (error) {
    return (
      <p role="alert" className="text-xs text-destructive">
        Could not compare this checkout with GitHub: {error.message}
      </p>
    );
  }
  if (!data || !data.reasons.length) return null;
  return (
    <div role="status" className="flex items-start gap-3 rounded-xl border border-warning/25 bg-warning/[0.07] px-3.5 py-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[12.5px] leading-4 font-medium text-warning">Implement is off until GitHub has {data.branch}</span>
        {data.pushable && data.tip && <span className="font-mono text-[11px] leading-4 text-warning/70">Push sends {data.branch} at {data.tip.slice(0, 12)}</span>}
        {data.reasons.map((r) => (
          <span key={r} className="text-xs leading-4.25 text-warning/70">
            {r}
          </span>
        ))}
        {data.pushable && data.pushRefusal && <span className="text-xs leading-4.25 text-warning/70">{data.pushRefusal}</span>}
        {push.error && <span className="text-xs leading-4.25 text-destructive">{push.error.message}</span>}
      </div>
      {data.pushable && (
        <Button
          variant="secondary"
          size="sm"
          className="shrink-0"
          disabled={push.isPending || data.pushRefusal !== null || data.tip === null}
          title={data.pushRefusal ?? `Push this checkout's ${data.branch} to GitHub`}
          onClick={() => data.tip && push.mutate({ project, tip: data.tip }).catch(() => undefined)}
        >
          {push.isPending ? "Pushing…" : `Push ${data.branch}`}
        </Button>
      )}
    </div>
  );
}
