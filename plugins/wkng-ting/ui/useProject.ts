import { experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { rpcContract } from "../rpc";
import { parseRoute } from "./route";

export function useProject(subPath: string) {
  const route = parseRoute(subPath);
  const { data: projects, error } = experimental_useRpcQuery({ contract: rpcContract, method: "projects", input: null });
  const project = projects?.find((p) => p.id === route.project);
  return { route, projects, project, error };
}
