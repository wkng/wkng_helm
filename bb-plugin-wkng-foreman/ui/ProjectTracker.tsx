import { useBbContext } from "@get-bb/plugin-sdk/app";
import { useEffect } from "react";
import { rememberProject } from "./last-project";

/**
 * Mounted once per window (an app overlay) and draws nothing: it notes the project of the thread
 * or project page in view. The Foreman route has no project, so the last one seen is kept.
 */
export function ProjectTracker() {
  const { projectId } = useBbContext();
  useEffect(() => {
    if (projectId) rememberProject(projectId);
  }, [projectId]);
  return null;
}
