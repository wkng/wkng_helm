// What a thread cost, read from Claude's own session logs. Those logs hold whole conversations, so only the ID, time,
// model and usage of each message leave this file, and no error from here repeats what a line says.
import { createReadStream } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";

const count = z.number().int().nonnegative();
// The patterns keep any other text out of what Ting stores.
const name = z.string().regex(/^[\w.:@/[\]-]{1,200}$/);
const answer = z.object({
  timestamp: z.iso.datetime(),
  message: z.object({
    id: name, model: name,
    usage: z.object({ input_tokens: count, cache_creation_input_tokens: count.nullish(), cache_read_input_tokens: count.nullish(), output_tokens: count }),
  }),
});
/** Claude Code writes these itself, for example for an API error. No model was called. */
const synthetic = z.object({ message: z.object({ model: z.literal("<synthetic>") }) });

export type Usage = { input: number; cacheWrite: number; cacheRead: number; output: number };
export type Message = Usage & { id: string; at: string; model: string };

/** A log that is missing, cut off or in a format Ting does not know. */
export class UnreadableLog extends Error {}

const missing = (error: unknown) => (error as { code?: unknown }).code === "ENOENT";

async function subagentLogs(session: string) {
  try {
    const files = await readdir(join(session, "subagents"), { recursive: true });
    return files.filter(f => f.endsWith(".jsonl")).map(f => join(session, "subagents", f));
  } catch (error) {
    if (missing(error)) return [];
    throw error;
  }
}

/** The session's own log and those of its sub-agents. A session that went on in another folder has a log in both. */
async function sessionFiles(root: string, session: string) {
  if (!/^[\w-]+$/.test(session)) throw new UnreadableLog("Unexpected session ID.");
  const found: string[] = [];
  for (const folder of await readdir(root, { withFileTypes: true })) {
    if (!folder.isDirectory()) continue;
    const path = join(root, folder.name);
    if ((await readdir(path)).includes(`${session}.jsonl`)) found.push(join(path, `${session}.jsonl`), ...await subagentLogs(join(path, session)));
  }
  return found;
}

async function readFile(path: string, messages: Map<string, Message>) {
  for await (const line of createInterface({ input: createReadStream(path), crlfDelay: Infinity })) {
    if (!line) continue;
    let row: { type?: unknown };
    try {
      row = JSON.parse(line);
    } catch {
      throw new UnreadableLog("A session log has a line that is cut off.");
    }
    if (row.type !== "assistant" || synthetic.safeParse(row).success) continue;
    const found = answer.safeParse(row);
    if (!found.success) throw new UnreadableLog("A session log has a format Ting does not know.");
    const { timestamp: at, message: { id, model, usage } } = found.data;
    // One message is logged once per block, and only its last entry has the final numbers.
    messages.set(id, { id, at, model, input: usage.input_tokens, cacheWrite: usage.cache_creation_input_tokens ?? 0, cacheRead: usage.cache_read_input_tokens ?? 0, output: usage.output_tokens });
  }
}

/** Every message of these sessions, each once. `root`: Claude's `projects` folder. Throws when any part can't be read. */
export async function readUsage(root: string, sessions: string[]): Promise<Message[]> {
  const messages = new Map<string, Message>();
  try {
    for (const session of sessions) {
      const files = await sessionFiles(root, session);
      if (!files.length) throw new UnreadableLog("A session log is missing.");
      for (const file of files) await readFile(file, messages);
    }
  } catch (error) {
    if (error instanceof UnreadableLog) throw error;
    throw new UnreadableLog(`A session log can't be opened (${String((error as { code?: unknown }).code ?? "unknown error")}).`);
  }
  return [...messages.values()];
}
