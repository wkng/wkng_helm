import type { ExperimentalThreadRowMetadataProps } from "@get-bb/plugin-sdk/app";

type Thread = Pick<ExperimentalThreadRowMetadataProps["thread"], "indicator" | "runtimeStatus" | "isArchived">;

// Follow bb's precedence. In particular, idle isn't proof that a turn finished.
export function rowLabel(thread: Thread, display: string) {
  if (display !== "labels" || thread.isArchived) return null;
  switch (thread.indicator) {
    case "waiting-for-input": return { tone: "input", label: "Needs input" };
    case "unread-success": return { tone: "done", label: "Done" };
    case "unread-error": return { tone: "error", label: "Failed" };
    case "queued-failed": return { tone: "error", label: "Send failed" };
    case "queued-waiting": return { tone: "queued", label: "Queued" };
    case "runtime":
      if (thread.runtimeStatus === "stopping") return { tone: "running", label: "Stopping" };
      if (thread.runtimeStatus === "starting" || thread.runtimeStatus === "provisioning")
        return { tone: "running", label: "Starting" };
      return { tone: "running", label: "Running" };
    case "workflow":
    case "background-agent":
    case "background-command":
    case "working-draft": return { tone: "running", label: "Running" };
    default: return null;
  }
}
