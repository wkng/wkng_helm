// Which skills a project uses. Follows "Skills" on board 8 of the Paper page "Ting board · all states".
import { experimental_useRpcMutation, experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { rpcContract } from "../rpc";
import { goesOn } from "../states";
import { ReadStatus } from "./Loading";
import { focus, focusInside, secondary } from "./Overview";
import { Back, buttonLook, PageFrame } from "./PageParts";
import { inOrder, skillList, skillOrder, usedCount, type Skill } from "./skills";
import { Button, keepEscape } from "./ui";

const stages = [["implement", "Building", "building"], ["review", "Review", "review"]] as const;
type Stage = (typeof stages)[number][0];
type Project = { id: string; name: string };
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const column = "w-14 shrink-0 @min-[600px]:w-22.5";

export function SkillsPage({ project, onBack }: { project: Project; onBack(): void }) {
  const { data, error, refetch } = experimental_useRpcQuery({ contract: rpcContract, method: "skills", input: { project: project.id } });
  const choose = experimental_useRpcMutation({ contract: rpcContract, method: "chooseSkill" });
  // A flipped switch shows its new side until the saved list has it.
  const [flips, setFlips] = useState<Record<string, boolean>>({});
  const [said, setSaid] = useState<{ name: string; text: string } | null>(null);
  const [order, setOrder] = useState<string[] | null>(null);
  const [asking, setAsking] = useState(false);
  if (data && !order) setOrder(skillOrder(skillList(data.skills)));

  // bb does not tell when a skill is installed, so look again when the user comes back.
  const read = useRef(refetch);
  read.current = refetch;
  useEffect(() => {
    const look = () => { if (document.visibilityState === "visible") void read.current(); };
    window.addEventListener("focus", look);
    document.addEventListener("visibilitychange", look);
    return () => {
      window.removeEventListener("focus", look);
      document.removeEventListener("visibilitychange", look);
    };
  }, []);

  const saved = data ? inOrder(skillList(data.skills), order ?? []) : [];
  const skills = saved.map(s => ({ ...s,
    implement: { ...s.implement, on: flips[`implement ${s.name}`] ?? s.implement.on },
    review: { ...s.review, on: flips[`review ${s.name}`] ?? s.review.on } }));

  async function flip(skill: Skill, stage: Stage) {
    const key = `${stage} ${skill.name}`;
    const { on, locked } = skill[stage];
    if (key in flips) return;
    setSaid(locked ? { name: skill.name, text: locked } : null);
    if (locked) return;
    setFlips(all => ({ ...all, [key]: !on }));
    try {
      await choose.mutate({ project: project.id, name: skill.name, stage, on: !on });
      await refetch();
    } catch (reason) {
      setSaid({ name: skill.name, text: message(reason) });
    }
    setFlips(({ [key]: _, ...rest }) => rest);
  }

  return (
    <PageFrame back={<Back label="Settings" onClick={onBack} />} title="Skills" gap="@min-[1000px]:gap-7"
      heading={{ label: project.name, tone: "plain", details: data ? [`${usedCount(skills)} of ${skills.length} in use`] : [] }}
      alert={error && <p role="alert" className="text-[14px] leading-5 text-destructive">{error.message}</p>}
      actions={<button type="button" disabled={!data} onClick={() => setAsking(true)} className={buttonLook()}>Use in all projects</button>}>
      {!data ? !error && <ReadStatus>Reading installed skills…</ReadStatus> : (
        <div className="flex w-full max-w-245 flex-col">
          <div aria-hidden className={cn("flex items-center gap-2 pb-2.5 text-[13px] leading-4.5 @min-[600px]:gap-4", secondary)}>
            <span className="flex-1">Skill</span>
            {stages.map(([id, label]) => <span key={id} className={cn(column, "text-center")}>{label}</span>)}
          </div>
          <ul>
            {skills.map(s => <SkillItem key={s.name} skill={s} said={said?.name === s.name ? said.text : null} flip={stage => void flip(s, stage)} />)}
          </ul>
        </div>
      )}
      {data?.canAdd ? <p className={cn("text-[14px] leading-5", secondary)}>Missing one? Write “add this skill” with a GitHub link in any thread.</p> : null}
      {asking ? <UseInAll project={project} onClose={() => setAsking(false)} /> : null}
    </PageFrame>
  );
}

function SkillItem({ skill, said, flip }: { skill: Skill; said: string | null; flip(stage: Stage): void }) {
  const text = useId();
  const { note, description } = skill;
  return (
    <li className="flex min-h-16 items-stretch gap-2 border-t border-border-hairline @min-[600px]:gap-4">
      <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 py-2">
        <p className="text-[14px] leading-5 font-medium wrap-anywhere">{skill.label}</p>
        <p id={text} title={description ?? undefined} className={cn("line-clamp-3 text-[13px] leading-4.5 wrap-anywhere @min-[600px]:line-clamp-1", secondary)}>
          {note ? <span className={cn(skill.missing && "text-warning")}>{note}</span> : null}
          {note && description ? " · " : null}
          {description ? (note ? goesOn(description) : description) : null}
        </p>
        {said ? <p role="alert" className="text-[13px] leading-4.5 text-warning">{said}</p> : null}
      </div>
      {stages.map(([stage, , name]) => {
        const { on, locked } = skill[stage];
        return (
          <button key={stage} type="button" role="switch" aria-checked={on} aria-disabled={!!locked} aria-label={`Use ${skill.label} for ${name}`} aria-describedby={text}
            onClick={() => flip(stage)} className={cn(column, "flex items-center justify-center rounded-sm", focusInside, locked && "cursor-not-allowed")}>
            <span className={cn("flex h-4.5 w-8 rounded-full p-0.5 transition-colors motion-reduce:transition-none",
              on ? "bg-[var(--ting-accent,var(--foreground))]" : "bg-[var(--ting-segment,var(--input))]", locked && !on && "opacity-50")}>
              <span className={cn("size-3.5 rounded-full bg-primary-foreground transition-[translate] duration-150 motion-reduce:transition-none", on && "translate-x-3.5")} />
            </span>
          </button>
        );
      })}
    </li>
  );
}

/** Shows what changes in the other projects, and asks before it does. */
function UseInAll({ project, onClose }: { project: Project; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const { data, error, refetch } = experimental_useRpcQuery({ contract: rpcContract, method: "skillsForAll", input: { project: project.id } });
  const use = experimental_useRpcMutation({ contract: rpcContract, method: "useSkillsInAll" });
  const [failed, setFailed] = useState("");
  useEffect(() => dialog.current?.showModal(), []);

  async function confirm(digest: string) {
    setFailed("");
    try {
      await use.mutate({ project: project.id, digest });
      dialog.current?.close();
    } catch (reason) {
      setFailed(message(reason));
      await refetch();
    }
  }

  const groups = data ? [
    { heading: "Their own choices are replaced", projects: data.projects.filter(p => p.own.length) },
    { heading: "No choices of their own yet", projects: data.projects.filter(p => !p.own.length) },
  ].filter(g => g.projects.length) : [];
  const n = data?.projects.length ?? 0;
  return (
    <dialog ref={dialog} aria-labelledby={title} onClose={onClose} onKeyDown={keepEscape} onCancel={e => { if (use.isPending) e.preventDefault(); }}
      className="m-auto w-[480px] max-w-[90vw] rounded-xl border border-border bg-popover p-5 text-foreground shadow-xl backdrop:bg-black/40">
      <div className="flex flex-col gap-4 text-[13px] leading-4.5">
        <h2 id={title} className="text-[16px] leading-5 font-semibold wrap-anywhere">Use the skills from {project.name} in all projects?</h2>
        {!data && (error ? <p role="alert" className="text-destructive">{error.message}</p> : <p role="status" className={secondary}>Checking your projects…</p>)}
        {data ? <div tabIndex={0} role="group" aria-label="What changes" className={cn("flex max-h-[50vh] flex-col gap-4 overflow-y-auto rounded-sm", focus)}>
          {!n && <p className={secondary}>There is nothing to change in your other projects.</p>}
          {groups.map(g => (
            <section key={g.heading} className="flex flex-col gap-2">
              <h3 className="font-semibold">{g.heading}</h3>
              <ul className="flex flex-col gap-2">
                {g.projects.map(p => (
                  <li key={p.id} className="wrap-anywhere">
                    <span className="font-medium">{p.name}</span>
                    {p.own.length > 0 && <span className={secondary}> · {p.own.join(", ")}</span>}
                    {p.leftOut.length > 0 && <p className="text-warning">Can’t use {p.leftOut.join(", ")}, so {p.leftOut.length === 1 ? "it’s" : "they’re"} left out</p>}
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {data.unread.length > 0 && <p className="text-warning wrap-anywhere">Couldn’t read the skills in {data.unread.join(", ")}. Nothing changes there.</p>}
          {data.notSetUp.length > 0 && <p className={cn("wrap-anywhere", secondary)}>Not set up in Ting, so nothing changes: {data.notSetUp.join(", ")}</p>}
        </div> : null}
        {failed ? <p role="alert" className="text-destructive">{failed}</p> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={use.isPending} onClick={() => dialog.current?.close()}>{data && !n ? "Close" : "Cancel"}</Button>
          {data && n > 0 ? <Button variant="primary" disabled={use.isPending} onClick={() => void confirm(data.digest)}>
            {use.isPending ? "Saving…" : `Use in ${n} ${n === 1 ? "project" : "projects"}`}</Button> : null}
        </div>
      </div>
    </dialog>
  );
}
