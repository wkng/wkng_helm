import type { PluginBrowserBbSdk } from "@get-bb/plugin-sdk/app";

type Item = { type: "toolCall"; tool: string; server?: string; arguments?: Record<string, unknown>; result?: unknown }
  | { type: "fileRead"; path: string }
  | { type: "commandExecution"; command: string; aggregatedOutput?: string | null };

export type Source = { label: string; calls: number; tokens: number; missing: number };
export type Activity = { groups: { label: string; sources: Source[] }[]; partial: boolean };

function skillName(path: string) {
  return path.match(/(?:^|[/\\])([^/\\\s'"]+)[/\\]SKILL\.md(?:$|[\s'"])/i)?.[1];
}

// Count visible text once. Never treat a call's arguments or binary attachments
// as its result, or assign a whole turn's input to the tool that preceded it.
function resultText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(resultText).join("");
  if (!value || typeof value !== "object") return "";
  if ("content" in value) return resultText(value.content);
  if ("text" in value && typeof value.text === "string") return value.text;
  return "";
}

export function summarize(items: Item[], partial = false): Activity {
  const groups = new Map<string, Map<string, Source>>();
  function add(group: string, label: string, output?: unknown) {
    const sources = groups.get(group) ?? new Map<string, Source>();
    groups.set(group, sources);
    const source = sources.get(label) ?? { label, calls: 0, tokens: 0, missing: 0 };
    source.calls++;
    const text = resultText(output);
    if (text) source.tokens += Math.ceil(text.length / 4);
    else source.missing++;
    sources.set(label, source);
  }

  for (const item of items) {
    if (item.type === "fileRead") {
      const skill = skillName(item.path);
      if (skill) add("Skills", skill);
      else add("Other tools", "File reads");
    } else if (item.type === "commandExecution") {
      const steps = item.command.split(/[;&\n]|\|\|/);
      const skills = steps.flatMap(step => {
        if (!/(?:^|[\s'"])(cat|head|tail|sed|less|more|bat)\s/.test(step) || step.includes("<<")) return [];
        return step.split(/\s+/).map(skillName).filter((name): name is string => !!name);
      });
      // Mixed commands have one shared output. Count each read, but only
      // attribute the result to a skill when it can be isolated.
      if (!skills.length) add("Other tools", "Shell", item.aggregatedOutput);
      else if (skills.length === 1 && steps.length === 1) add("Skills", skills[0], item.aggregatedOutput);
      else {
        for (const skill of skills) add("Skills", skill);
        add("Other tools", "Mixed commands", item.aggregatedOutput);
      }
    } else {
      const { tool, server, arguments: args, result } = item;
      const fileSkill = /^read$/i.test(tool) && typeof args?.file_path === "string" && skillName(args.file_path);
      if (server || tool.startsWith("mcp__")) {
        const name = tool.replace(/^mcp__(.+?)__/, "$1 · ");
        add("MCP", server && !tool.startsWith("mcp__") ? server + " · " + tool : name, result);
      } else if (tool.toLowerCase() === "skill") {
        add("Skills", typeof args?.skill === "string" ? args.skill : "Unnamed skill", result);
      } else if (fileSkill) {
        add("Skills", fileSkill, result);
      } else add("Other tools", tool, result);
    }
  }
  return {
    partial,
    groups: ["Skills", "MCP", "Other tools"].flatMap(label => {
      const entries = groups.get(label);
      if (!entries) return [];
      const sources = [...entries.values()].sort((a, b) => b.tokens - a.tokens || b.calls - a.calls);
      return [{ label, sources }];
    }),
  };
}

export async function readActivity(sdk: PluginBrowserBbSdk, threadId: string, signal: AbortSignal) {
  const items: Item[] = [];
  let beforeSeq: number | undefined;
  // Bound history reads for long threads. Keep only the summary after closing.
  for (let page = 0; page < 3; page++) {
    const events = await sdk.threads.events.list({
      threadId, signal, beforeSeq, types: ["item/completed"], order: "desc", limit: 100,
    });
    for (const event of events) {
      if (event.type !== "item/completed") continue;
      const item = event.data.item;
      if (item.type === "toolCall" || item.type === "commandExecution" || item.type === "fileRead") {
        items.push(item);
      }
    }
    if (events.length < 100) return summarize(items);
    beforeSeq = events.at(-1)?.seq;
  }
  return summarize(items, true);
}
