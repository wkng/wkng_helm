// What a person should read before the diff: the first part of each ticket in a pull request.
import { isCheckConfig } from "./spec-rules.ts";

const PART_CHARS = 2000;

/** What a summary says under a label: the rest of its line, and the paragraph or list under it. The last one counts. Null when it is missing. */
function labelled(summary: string, label: string): string | null {
  const start = [...summary.matchAll(new RegExp(`^[#*\\s]*${label}(?:[:*]+[ \\t]*(.*))?$`, "gim"))].at(-1);
  if (!start) return null;
  const found = [start[1]?.trim() ?? ""];
  for (const line of summary.slice(start.index + start[0].length).split("\n").slice(1)) {
    const inList = !line.trim() || /^(?:\s|[-*+][ \t]|\d+[.)][ \t])/.test(line);
    const isNext = /^(?:#|\**[A-Z][A-Za-z ]{2,40}:)/.test(line) || (!found.at(-1)!.trim() && found.some(l => l.trim()));
    if (!inList && isNext) break;
    found.push(line);
  }
  return found.join("\n").trim() || null;
}

function part(title: string, text: string | null) {
  if (text === null) return `**${title}:** not reported`;
  const shown = text.length > PART_CHARS ? `${text.slice(0, PART_CHARS)}\n\n(cut)` : text;
  return /^(?:[-*+]|\d+[.)])[ \t]/.test(shown) ? `**${title}:**\n\n${shown}` : `**${title}:** ${shown}`;
}

/** `paths`: every file the change touches. */
export function toKnow(summary: string, findings: string, paths: string[]): string {
  const gaps = [...findings.matchAll(/^[ \t>*-]*Known gap:\**[ \t]*(.+)$/gim)].map(m => `- ${m[1]!.trim()}`);
  const checks = paths.filter(isCheckConfig);
  return [
    part("Decisions made without you", labelled(summary, "Big decisions")),
    part("Not tested", labelled(summary, "Not tested")),
    part("Known gaps", gaps.join("\n") || "none"),
    ...(checks.length ? [part("Check settings changed", checks.map(path => `- \`${path}\``).join("\n"))] : []),
  ].join("\n\n");
}
