import { experimental_BbHttpError } from "@get-bb/plugin-sdk";

export function isMissingThread(error: unknown): boolean {
  if (error instanceof experimental_BbHttpError) {
    return error.status === 404 && (error.code === "thread_not_found" || error.code === "not_found");
  }
  if (typeof error !== "object" || error === null) return false;
  const { status, code } = error as { status?: unknown; code?: unknown };
  return status === 404 && (code === "thread_not_found" || code === "not_found");
}
