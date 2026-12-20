// A Claude Code thread started on one skill command, in the project's own checkout.
// Skills that change no code (grilling, writing specs and tickets) need no worktree.
import { z } from "zod";

// grill-me is the repo's own skill; grill-with-docs comes from the mattpocock-skills plugin
// and also writes the glossary and ADRs as decisions land. to-tickets (the repo's own) splits a ticket.
export const COMMAND = {
  "grill-me": "/grill-me",
  "grill-with-docs": "/mattpocock-skills:grill-with-docs",
  "to-tickets": "/to-tickets",
} as const;

export const skill = z.enum(Object.keys(COMMAND) as [keyof typeof COMMAND, ...(keyof typeof COMMAND)[]]);
export type Skill = z.infer<typeof skill>;

export type GrillSkill = Exclude<Skill, "to-tickets">;
export const DEFAULT_GRILL: GrillSkill = "grill-with-docs";

export function planningGrill(skill: GrillSkill = DEFAULT_GRILL) {
  const docs = skill === "grill-with-docs"
    ? "You may update the glossary and ADRs in this planning worktree as decisions are agreed. Report any changed paths. Do not edit other files."
    : "Do not write files.";
  return `${COMMAND[skill]} Help me refine this shared Ting spec and split it into tickets. Ask questions first. ${docs}`;
}

export const PROVIDER = "claude-code";

/** What to spawn for a thread that runs `skill` on `argument` in the checkout at `source`. */
export function skillThread(p: { project: string; source: { hostId: string; path: string }; skill: Skill; argument: string; title: string }) {
  return {
    projectId: p.project,
    providerId: PROVIDER,
    permissionMode: "auto" as const,
    title: p.title,
    prompt: `${COMMAND[p.skill]} ${p.argument}`,
    environment: { type: "host" as const, hostId: p.source.hostId, workspace: { type: "unmanaged" as const, path: p.source.path } },
  };
}
