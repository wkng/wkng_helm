import { experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { rpcContract } from "../rpc";
import { lastProject } from "./last-project";
import { parseRoute } from "./route";

// Both slots can start reading the remembered project before the sidebar updates the URL.
export function useProject(subPath: string) {
  const route = parseRoute(subPath);
  const { data: projects, error } = experimental_useRpcQuery({ contract: rpcContract, method: "projects", input: null });
  const id = route.project ?? lastProject();
  const project = projects?.find((p) => p.id === id);
  return { route, projects, project, error };
}
