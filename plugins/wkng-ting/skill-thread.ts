import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

export const skill = z.enum(["grill-me", "grill-with-docs", "to-tickets"]);
export type Skill = z.infer<typeof skill>;
/** What the thread of a spec runs. */
export type PlanningSkill = Skill | "to-spec" | "triage";
/** With the plugin, because Claude Code can have unrelated commands under the short name. Without the plugin it is the short name, see installedName. */
export function command(name: PlanningSkill | "setup-matt-pocock-skills") {
  return `/mattpocock-skills:${name}`;
}

export const shellGuidance = "Use literal commands for all shell work, including searches. Run rg or grep directly, e.g. rg -n -g '*.ts' -- 'pattern' src. Split long commands into separate calls. Never run generated shell scripts with bash, sh, zsh, source, dot or direct execution, including files in $TMPDIR. Pass this guidance to delegated workers. Respect Safety Net approvals.";

export type GrillSkill = Exclude<Skill, "to-tickets">;
export const DEFAULT_GRILL: GrillSkill = "grill-with-docs";

/** For a provider that does not put the skill in the conversation itself. */
const loaded = "If this skill's instructions are not in this conversation yet, load it first, with your skill tool or by reading its SKILL.md. If you cannot load it, say so and do nothing else.";

/** `invoke`: the skill's command as the thread's provider knows it. */
export function planningGrill(skill: GrillSkill = DEFAULT_GRILL, invoke = command(skill)) {
  const docs = skill === "grill-with-docs"
    ? "You may update the glossary and ADRs in this planning worktree as decisions are agreed. Report any changed paths. Do not edit other files."
    : "Do not write files.";
  return `${invoke} ${loaded} Refine the idea below. Wait for me to request spec or ticket publication. ${docs} ${shellGuidance}`;
}

/** For a thread that takes a spec over from another one. */
export function takeOverPrompt(id: number) {
  return `You lead Ting S-${id} from now on. Another thread led it until now, and its conversation did not come along. You lead the spec and do not build it: Ting starts the builders and reviewers.

First read bb wkng-ting show-plan: the spec, its tickets and what has happened so far. If it says that this is not a planning thread, wait ten seconds and run it again. Then tell me in a few sentences where the spec stands, and wait for me. Do not start, pause or change anything before I ask. Running tickets go on by themselves, and Ting reports their results here.

This worktree is new. Glossary or ADR changes that were agreed before and are not published yet are only in the old thread's worktree. Mention that if the spec refers to them and show-plan has no docsPr. Keep specs and tickets in Ting even if this repository uses another tracker. Never push or create issues directly. ${shellGuidance}`;
}

/** Only tracker bindings belong here. The selected skill owns the conversation and approval steps. */
export function planningStep(step: "to-spec" | "to-tickets", id: number, invoke = command(step)) {
  const operation = step === "to-spec"
    ? "Save the approved spec with bb wkng-ting save-plan --revision N --title 'concise approved title' --body 'full text'. Use the revision from show-plan for N. If stale, review intervening edits with the user before saving again. If this planning worktree has agreed glossary or ADR changes and no spec PR yet, show their diff and include draft PR publication in the approval. Once approved, commit only those docs in one clean commit, then append --docs-commit FULL_SHA to save-plan. Ting pushes it and opens the draft. Report the PR link. Without doc changes omit the flag. Never push directly. Ting specs have no issue labels."
    : "If approved glossary or ADR changes still need publication and show-plan has no docsPr, first confirm their diff and draft publication with the user, commit only those docs together and run bb wkng-ting publish-docs --revision N --docs-commit FULL_SHA using the reviewed spec revision. Never push directly. After approval use bb wkng-ting add-ticket --title 'title' --body 'full text' --status ready|todo [--after N] in prerequisite order. Put security fixes and tickets that block the release first, as far as prerequisites allow. Make each ticket one behaviour that works from end to end, and split one that would change more than about 600 lines. In its acceptance criteria name the cases that must work besides the normal one, where they apply: nothing there yet, no access, a step that fails, data from before the change. Choose ready for ready-for-agent work with clear acceptance criteria and at most one tracked prerequisite. Choose todo for human decisions, missing inputs, external, unclear or multiple blockers. Record the role and blockers in the body. show-plan gives guidance on specialists by project ID. If the ticket's project is listed, follow that guidance before you show the ticket breakdown, and add --specialists name,name to add-ticket only when it allows. show-plan also gives guidance on effort. Follow it the same way, and add --effort level only for a choice the user approved. Tickets default to the planning project. Confirm cross-project assignments in Ting. After publishing, ask the human to open the spec in Ting, read it with its tickets and choose Approve. Only that click approves the plan, and nothing can start before it. They can start the work there too. If they want you to start it, ask once: Ask before each ticket (default), or run these tickets until blocked or finished? Wait for an explicit answer. Once show-plan says the spec and the tickets are approved, use its revisions and bb wkng-ting spec-workflow --mode next --revision N --tickets ID:REV for one unblocked ticket, or --mode auto with comma-separated ID:REV pairs for the approved selection only. Run one at a time unless parallel work is explicitly requested. Never approve PRs. Merge a ticket PR into the spec PR only if the user has told you to merge ticket PRs.";
  return `${invoke} ${loaded} Use this conversation and Ting S-${id}. Check bb wkng-ting show-plan first. ${operation} Keep the skill's approval steps. Do not write tracker files, create GitHub issues or start implementation without explicit human approval. ${shellGuidance}`;
}

export const PROVIDER = "claude-code";
/** PROVIDER, as its skills are looked up and as messages call it. */
export const CLAUDE = { id: PROVIDER, name: "Claude Code" };

/** What to spawn for a thread that runs the skill command `invoke` on `argument` in the checkout at `source`. */
export function skillThread(p: { project: string; source: { hostId: string; path: string }; invoke: string; argument: string; title: string }) {
  return {
    projectId: p.project,
    providerId: PROVIDER,
    permissionMode: "auto" as const,
    title: p.title,
    prompt: `${p.invoke} ${p.argument}\n\n${shellGuidance}`,
    environment: { type: "host" as const, hostId: p.source.hostId, workspace: { type: "unmanaged" as const, path: p.source.path } },
  };
}

/** The thread a worker goes under. An archived or deleted one takes none. */
export async function liveParent(bb: BbPluginApi, thread: string | null) {
  return thread && await bb.sdk.threads.get({ threadId: thread }).then(t => t.archivedAt == null, () => false) ? thread : undefined;
}

// Parentage groups workers in bb. Ting controls when findings go back to the implementer.
export function workerParent(parentThreadId?: string) {
  return parentThreadId
    ? { parentThreadId, parentNotifications: "off" as const, visibility: "visible" as const }
    : {};
}
