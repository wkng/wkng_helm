import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";

export const PRINCIPLES_LABEL = "Principles file";

/** The path from the setting once it proved readable, or null when the setting is empty. Reviewers read the file themselves. */
export async function principlesFile(setting: string): Promise<string | null> {
  const path = setting.trim();
  if (!path) return null;
  const stop = (why: string, cause?: unknown) => new Error(`Ting's "${PRINCIPLES_LABEL}" setting (principlesFile) ${why}. Correct or clear it in Ting's plugin settings.`, { cause });
  if (!isAbsolute(path)) throw stop("must be an absolute path");
  try {
    await readFile(path);
  } catch (error) {
    throw stop(`points to ${path}, which cannot be read (${(error as NodeJS.ErrnoException).code})`, error);
  }
  return path;
}
