import type { ExperimentalThreadHeaderRowProps } from "@get-bb/plugin-sdk/app";
import { CombinedDiffPrefetch } from "./Prefetch";
import { CombinedDiffPopup } from "./CombinedDiffPopup";

/**
 * Mounted in every thread pane and takes no space: warms the thread's diff,
 * and hosts its popup so the popup sits inside the thread's context.
 */
export function CombinedDiffThreadRow({ threadId, environment }: ExperimentalThreadHeaderRowProps) {
  return (
    <>
      <CombinedDiffPrefetch environment={environment} />
      <CombinedDiffPopup threadId={threadId} />
    </>
  );
}
