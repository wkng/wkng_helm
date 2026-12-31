// What a thread cost, read from the session logs that Claude Code and Codex keep. bb has nothing general for this: what it
// reports for a thread can leave out sub-agents. Those logs hold whole conversations, so only the ID, time,
// model and usage of each message leave this file, and no error from here repeats what a line says.
import { createReadStream } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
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

/** `readline` also splits at U+2028 and U+2029, which JSON allows inside a text. */
async function* linesOf(path: string) {
  let rest = "";
  for await (const chunk of createReadStream(path, "utf8")) {
    const lines = (chunk as string).split("\n");
    lines[0] = rest + lines[0];
    rest = lines.pop()!;
    yield* lines;
  }
  yield rest;
}

async function readFile(path: string, messages: Map<string, Message>) {
  for await (const line of linesOf(path)) {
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

async function readClaude(root: string, sessions: string[]) {
  const messages = new Map<string, Message>();
  for (const session of sessions) {
    const files = await sessionFiles(root, session);
    if (!files.length) throw new UnreadableLog("A session log is missing.");
    for (const file of files) await readFile(file, messages);
  }
  return messages;
}

const codexLine = z.discriminatedUnion("type", [
  z.object({ type: z.literal("session_meta"), payload: z.object({ id: name, session_id: name.nullish() }) }),
  z.object({ type: z.literal("turn_context"), payload: z.object({ model: name, turn_id: z.string().nullish() }) }),
  z.object({ type: z.literal("token_usage_record"), timestamp: z.iso.datetime(), payload: z.object({ session_id: name, response_id: name,
    usage: z.object({ input_tokens: count, cached_input_tokens: count, cache_write_input_tokens: count.nullish(), output_tokens: count }) }) }),
  z.object({ type: z.literal("event_msg"), payload: z.unknown() }),
]);
const codexTypes = new Set<unknown>(["session_meta", "turn_context", "token_usage_record", "event_msg"]);
/** A turn that the usage limit ended. */
const refused = z.object({ type: z.literal("task_complete"), turn_id: z.string(), error: z.object({ codex_error_info: z.literal("usage_limit_exceeded") }) });
/** Something was used, also in versions that keep no records. */
const used = z.object({ type: z.literal("token_count"), info: z.object({}) });

async function* codexLines(path: string) {
  for await (const line of linesOf(path)) {
    if (!line) continue;
    let row: { type?: unknown };
    try {
      row = JSON.parse(line);
    } catch {
      throw new UnreadableLog("A session log has a line that is cut off.");
    }
    if (!codexTypes.has(row.type)) continue;
    const found = codexLine.safeParse(row);
    if (!found.success) throw new UnreadableLog("A session log has a format Ting does not know.");
    yield found.data;
  }
}

/** The session a log belongs to: its own, or that of the thread that started it as a sub-agent. A forked log repeats the lines of its source, after its own first one. */
async function codexSession(path: string) {
  for await (const line of codexLines(path)) return line.type === "session_meta" ? line.payload.session_id ?? line.payload.id : null;
  return null;
}

async function readCodex(root: string, sessions: string[]) {
  const listed = await Promise.all(["sessions", "archived_sessions"].map(async folder => {
    try {
      return (await readdir(join(root, folder), { recursive: true })).map(file => join(root, folder, file));
    } catch (error) {
      if (missing(error)) return [];
      throw error;
    }
  }));
  // The names start with the time, so a sub-agent's log comes after the one of its thread.
  const files = listed.flat().filter(f => /^rollout-.*\.jsonl$/.test(basename(f))).sort((a, b) => basename(a).localeCompare(basename(b)));
  const messages = new Map<string, Message>();
  for (const session of sessions) {
    const first = files.findIndex(f => f.endsWith(`-${session}.jsonl`));
    if (first < 0) throw new UnreadableLog("A session log is missing.");
    for (const file of files.slice(first)) {
      if (await codexSession(file) !== session) continue;
      let model: string | null = null, records = 0, counted = false;
      /** The turns that can have used something. */
      const turns = new Set<string>();
      for await (const line of codexLines(file)) {
        if (line.type === "turn_context") {
          model = line.payload.model;
          turns.add(line.payload.turn_id ?? "unknown");
        }
        if (line.type === "event_msg") {
          counted ||= used.safeParse(line.payload).success;
          const end = refused.safeParse(line.payload);
          if (end.success) turns.delete(end.data.turn_id);
        }
        if (line.type !== "token_usage_record") continue;
        records++;
        const { session_id, response_id: id, usage: u } = line.payload;
        if (session_id !== session) continue; // copied from the thread this one was forked from
        const cacheRead = u.cached_input_tokens, cacheWrite = u.cache_write_input_tokens ?? 0, input = u.input_tokens - cacheRead - cacheWrite;
        if (!model || input < 0) throw new UnreadableLog("A session log has a format Ting does not know.");
        messages.set(id, { id, at: line.timestamp, model, input, cacheRead, cacheWrite, output: u.output_tokens });
      }
      // A sub-agent without a turn and turns that were refused used nothing. Older versions of Codex did not write any, and then 0 would be wrong.
      if (!records && (turns.size || counted || (!model && file === files[first]))) throw new UnreadableLog("A session log has no token counts.");
    }
  }
  return messages;
}

/** `claude`: its `projects` folder. `codex`: its home folder. */
export type SessionLogs = { claude: string; codex: string };
const readers: Record<string, (logs: SessionLogs, sessions: string[]) => Promise<Map<string, Message>>> = {
  "claude-code": (logs, sessions) => readClaude(logs.claude, sessions),
  codex: (logs, sessions) => readCodex(logs.codex, sessions),
};
/** Whether there are logs that hold everything a thread used. */
export const isMeasured = (provider: string) => Object.hasOwn(readers, provider);

/** Every message of these sessions, each once, sub-agents included. Throws when any part can't be read. */
export async function readUsage(logs: SessionLogs, provider: string, sessions: string[]): Promise<Message[]> {
  let messages: Map<string, Message>;
  try {
    messages = await readers[provider]!(logs, sessions);
  } catch (error) {
    if (error instanceof UnreadableLog) throw error;
    throw new UnreadableLog(`A session log can't be opened (${String((error as { code?: unknown }).code ?? "unknown error")}).`);
  }
  return [...messages.values()];
}
