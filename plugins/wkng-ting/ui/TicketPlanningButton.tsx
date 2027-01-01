import { DocsToggle } from "./DocsToggle";
import { useGrillMode } from "./useGrillMode";
import { experimental_useRpcMutation, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { rpcContract } from "../rpc";
import { Button, RegrillGlyph } from "./ui";

const labels = {
  grillTicket: "Grill this ticket",
  triageTicket: "Triage this ticket",
  splitTicket: "Split ticket",
};

export function TicketPlanningButton({ method, input }: {
  method: keyof typeof labels;
  input: { project: string; spec: string; ticket: string };
}) {
  const navigate = useBbNavigate();
  const { withDocs, setWithDocs, skill } = useGrillMode();
  const action = experimental_useRpcMutation({ contract: rpcContract, method });
  return (
    <>
      {method === "grillTicket" && <DocsToggle withDocs={withDocs} onChange={setWithDocs} />}
      <Button
        variant={method === "triageTicket" ? "primary" : "secondary"}
        disabled={action.isPending}
        onClick={() => action.mutate(method === "grillTicket" ? { ...input, skill } : input).then(({ threadId }) => navigate.toThread(threadId)).catch(() => undefined)}
      >
        {method === "grillTicket" && <RegrillGlyph />}
        {method === "splitTicket" && (
          <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden className="shrink-0 text-muted-foreground">
            <path d="M3 3h3.5L10 8l-3.5 5H3M10 8h3.5M11.5 6l2 2-2 2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
        {labels[method]}
      </Button>
      {action.error ? <p role="alert" className="w-full text-xs text-destructive">{action.error.message}</p> : null}
    </>
  );
}
