// The row under a grilling thread's header: where the idea is, and its next step.
// Layout follows the Paper design "B9 · Stage row · Buildable".
import { experimental_useRpcMutation, experimental_useRpcQuery, useBbNavigate, type ExperimentalThreadHeaderRowProps } from "@get-bb/plugin-sdk/app";
import { cn } from "@/lib/utils";
import { rpcContract } from "../rpc";
import { PANEL_PATH, routePath } from "./route";
import { Button, ForemanRoot, accentText } from "./ui";

// The draft stages at which each dot is filled.
const STAGES = [
  { label: "grilling", filled: ["grilling", "writing-spec", "spec", "writing-tickets", "tickets"] },
  { label: "spec", filled: ["spec", "writing-tickets", "tickets"] },
  { label: "tickets", filled: ["tickets"] },
] as const;

export function DraftRow({ threadId }: ExperimentalThreadHeaderRowProps) {
  const navigate = useBbNavigate();
  const { data: d } = experimental_useRpcQuery({ contract: rpcContract, method: "draft", input: { threadId } });
  const advance = experimental_useRpcMutation({ contract: rpcContract, method: "advanceDraft" });
  if (!d) return null;

  const reached = (i: number) => (STAGES[i]!.filled as readonly string[]).includes(d.stage);
  const working = d.stage === "writing-spec" ? "Writing spec…" : d.stage === "writing-tickets" ? "Making tickets…" : null;
  const next = d.stage === "grilling" ? "Write spec" : d.stage === "spec" ? "Make tickets" : null;

  // The stage being written is running work.
  const active = d.stage === "writing-spec" ? 1 : d.stage === "writing-tickets" ? 2 : -1;

  return (
    <ForemanRoot className="flex items-center gap-3.5 border-b border-border bg-[var(--foreman-stage-row,color-mix(in_oklab,var(--muted)_40%,transparent))] px-4 py-2">
      {STAGES.map((s, i) => (
        <span
          key={s.label}
          className={cn("font-mono text-[11px] leading-3.5", i === active ? accentText : reached(i) ? "text-foreground" : "text-subtle-foreground")}
        >
          {reached(i) ? "●" : "○"} {s.label}
          {s.label === "spec" && d.spec !== null ? ` #${d.spec}` : ""}
          {s.label === "tickets" && d.tickets.length ? ` ${d.tickets.length}` : ""}
        </span>
      ))}
      <span className="flex-1" />
      {advance.error && <span className="truncate text-xs text-destructive">{advance.error.message}</span>}
      {d.spec !== null && (
        <button
          onClick={() => navigate.toPluginPanel(PANEL_PATH, { subPath: routePath({ project: d.project, spec: String(d.spec), ticket: null }) })}
          className="text-xs text-muted-foreground hover:text-foreground"
        >
          Open in Foreman
        </button>
      )}
      {working && <span className="text-xs text-muted-foreground">{working}</span>}
      {next && (
        <Button variant="primary" size="sm" onClick={() => advance.mutate({ threadId }).catch(() => undefined)} disabled={advance.isPending}>
          {next}
        </Button>
      )}
    </ForemanRoot>
  );
}
