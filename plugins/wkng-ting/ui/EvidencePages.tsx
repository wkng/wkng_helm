// The evidence of a ticket, and of all tickets of a spec. Follows boards 5 and 7 of the Paper page "Ting board · all states".
import { experimental_useRpcMutation, experimental_useRpcQuery, UrlLink, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { rpcContract } from "../rpc";
import { publishConfirmed } from "./approve";
import { Delayed } from "./Loading";
import { focus, focusInside, Glyph, secondary } from "./Overview";
import { chosenEvidence, chosenGoesTo, evidenceAsked, evidenceFooter, evidenceGoesTo, evidenceHeading, evidenceMissing, evidenceRows, specEvidenceHeading, type Evidence, type EvidenceRow, type Spec, type Ticket } from "./page";
import { Back, buttonLook, chevronRight, PageFrame, toneText } from "./PageParts";
import { PANEL_PATH } from "./route";
import { sharedPath } from "./shared";

type Key = { project: string; spec: string; ticket: string };
type Preview = NonNullable<Evidence["preview"]>;
type File = Preview["files"][number];
const bodyText = "text-[var(--ting-text-body,var(--foreground))]";
const gap = "@min-[1000px]:gap-8";
const imageOf = (file: File) => `data:image/png;base64,${file.content}`;
const reasonOf = (e: unknown) => e instanceof Error ? e.message : String(e);

/** A capture runs in its own thread, which does not tell this page when it is done. */
function usePolling(capturing: boolean, refetch: () => Promise<void>) {
  useEffect(() => {
    if (!capturing) return;
    const timer = setInterval(() => void refetch(), 5000);
    return () => clearInterval(timer);
  }, [capturing, refetch]);
}

function Problem({ children }: { children: ReactNode }) {
  return <p role="alert" className="text-[14px] leading-5 text-destructive wrap-anywhere">{children}</p>;
}

function Message({ title, text }: { title: string; text: string }) {
  return (
    <section className="flex max-w-120 flex-col gap-2 pt-3">
      <h2 className="text-[16px] leading-6 font-semibold">{title}</h2>
      <p className={cn("text-[14px] leading-5.5 wrap-anywhere", secondary)}>{text}</p>
    </section>
  );
}

const Loading = () => <Delayed><p role="status" className={cn("text-[14px] leading-5.5", secondary)}>Checking evidence…</p></Delayed>;

export function TicketEvidence({ t, input, alert, toTicket }: { t: Ticket; input: Key; alert: ReactNode; toTicket(): void }) {
  const navigate = useBbNavigate();
  const { data, error, refetch } = experimental_useRpcQuery({ contract: rpcContract, method: "evidence", input });
  const capture = experimental_useRpcMutation({ contract: rpcContract, method: "captureEvidence" });
  /** The evidence that the user is asked about. Newer evidence needs a new look. */
  const [asked, setAsked] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  usePolling(data?.status === "capturing", refetch);

  const preview = data?.preview;
  const missing = data && evidenceMissing(data);
  const asking = data?.status === "ready" && !!preview && asked === preview.digest;
  const busy = publishing || capture.isPending;
  const thread = data?.thread ?? t.run?.thread;
  const canCapture = !!data?.pr && ["ready", "stale", "empty", "error"].includes(data.status);

  async function publish(digest: string) {
    setFailed(null);
    setPublishing(true);
    try {
      const result = await publishConfirmed([{ ...input, digest }]);
      setFailed(result.failed[0]?.reason ?? null);
    } catch (e) {
      setFailed(reasonOf(e));
    }
    await refetch();
    setAsked(null);
    setPublishing(false);
  }
  function startCapture() {
    setFailed(null);
    // The mutation keeps its own error, which shows above.
    capture.mutate(input).then(refetch, () => undefined);
  }

  const problem = failed ?? capture.error?.message ?? error?.message;
  return (
    <PageFrame gap={asking ? "@min-[1000px]:gap-6" : gap} title="Evidence" heading={data && evidenceHeading(t, data)} back={<Back label={t.title} onClick={toTicket} />}
      alert={<>{alert}{problem ? <Problem>{problem}</Problem> : null}</>}
      actions={data && (asking ? <>
        <button type="button" disabled={busy} onClick={() => setAsked(null)} className={buttonLook()}>Cancel</button>
        <button type="button" disabled={busy} onClick={() => void publish(preview.digest)} className={buttonLook(true)}>{publishing ? "Publishing…" : "Yes, publish"}</button>
      </> : <>
        {thread ? <button type="button" onClick={() => navigate.toThread(thread)} className={buttonLook()}>Open thread</button> : null}
        {data.status === "published" && data.demo ? <UrlLink href={data.demo} className={buttonLook()}>Open demo</UrlLink> : null}
        {data.status === "published" && data.url ? <UrlLink href={data.url} className={buttonLook()}>View on GitHub</UrlLink> : null}
        {canCapture ? <button type="button" disabled={busy} onClick={startCapture} className={buttonLook(data.status === "ready" ? undefined : true)}>
          {capture.isPending ? "Starting…" : data.status === "empty" ? "Capture" : "Capture again"}
        </button> : null}
        {data.status === "ready" && preview ? <button type="button" disabled={busy} onClick={() => setAsked(preview.digest)} className={buttonLook(true)}>Publish to PR #{data.pr}</button> : null}
      </>)}>
      {asking ? <LastLook text={evidenceGoesTo({ ...data, preview })} /> : null}
      {!data ? !error && <Loading /> : missing ? <Message {...missing} /> : preview && <Report preview={preview} />}
    </PageFrame>
  );
}

/** It takes focus, since it is what the user has to read before "Yes, publish". */
function LastLook({ text }: { text: string }) {
  const box = useRef<HTMLElement>(null);
  useEffect(() => box.current?.focus(), []);
  return (
    <section ref={box} tabIndex={-1} role="group" aria-label="Before you publish" className="flex flex-col gap-1 rounded-lg bg-popover px-5 py-4 outline-none">
      <p className="text-[14px] leading-5 font-semibold">Is everything here made-up data?</p>
      <p className={cn("text-[14px] leading-5.5 wrap-anywhere", secondary)}>{text}</p>
    </section>
  );
}

function Report({ preview: { report, files } }: { preview: Preview }) {
  /** Whole pictures, below each other: the user has to be able to look for private data. */
  const [whole, setWhole] = useState(false);
  const columns = cn("grid gap-6", !whole && "@min-[760px]:grid-cols-2");
  const demo = files.find(f => f.name === "demo.html");
  return (
    <div className="flex flex-col gap-7">
      <p className="text-[16px] leading-6 font-medium wrap-anywhere">{report.summary}</p>
      <div className={columns}>
        {(["before", "after"] as const).map(side => {
          const image = files.find(f => f.name === `${side}.png`);
          const video = files.find(f => f.name === `${side}.mp4`);
          const output = side === "before" ? report.beforeOutput : report.afterOutput;
          return (
            <section key={side} className="flex min-w-0 flex-col gap-3">
              <h2 className="text-[14px] leading-5 font-semibold">{side === "before" ? "Before" : "After"}</h2>
              {image ? (
                <button type="button" aria-pressed={whole} aria-label={`Show whole pictures, ${side} the change`} onClick={() => setWhole(!whole)}
                  className={cn("overflow-hidden rounded-lg border border-border bg-card", whole ? "cursor-zoom-out" : "h-75 cursor-zoom-in", focus)}>
                  <img src={imageOf(image)} alt={`The screen ${side} the change`} className={cn("w-full", !whole && "h-full object-cover object-top")} />
                </button>
              ) : null}
              {video ? <video controls aria-label={`Video ${side} the change`} className="w-full rounded-lg border border-border bg-card" src={`data:video/mp4;base64,${video.content}`} /> : null}
              {output ? <pre tabIndex={0} aria-label={`Output ${side} the change`}
                className={cn("min-h-45 overflow-x-auto rounded-lg border border-border bg-card px-5 py-4 font-mono text-[12px] leading-6", bodyText, focus)}>{output}</pre> : null}
              <p className={cn("text-[14px] leading-5.5 whitespace-pre-wrap wrap-anywhere", bodyText)}>{report[side]}</p>
            </section>
          );
        })}
      </div>
      {demo ? <details className="text-[14px] leading-5.5">
        <summary className={cn("cursor-pointer rounded-sm", focus)}>Source of the demo</summary>
        <pre className={cn("mt-3 max-h-75 overflow-auto rounded-lg border border-border bg-card px-5 py-4 font-mono text-[12px] leading-5 whitespace-pre-wrap", bodyText)}>
          {new TextDecoder().decode(Uint8Array.from(atob(demo.content), c => c.charCodeAt(0)))}
        </pre>
      </details> : null}
      <div className={cn(columns, "border-t border-border-hairline pt-6")}>
        <Checked title="Checked" tone="text-success" text={report.verified} />
        <Checked title="Not checked" tone="text-warning" text={report.unverified} />
      </div>
    </div>
  );
}

function Checked({ title, tone, text }: { title: string; tone: string; text: string }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h2 className={cn("text-[14px] leading-5 font-semibold", tone)}>{title}</h2>
      <p className={cn("text-[14px] leading-5.5 whitespace-pre-wrap wrap-anywhere", bodyText)}>{text}</p>
    </section>
  );
}

export function SpecEvidence({ spec, project, alert }: { spec: Spec; project: string; alert: ReactNode }) {
  const navigate = useBbNavigate();
  const path = sharedPath(project, String(spec.id));
  const { data, error, refetch } = experimental_useRpcQuery({ contract: rpcContract, method: "specEvidence", input: { id: spec.id } });
  const [asked, setAsked] = useState<string | null>(null);
  const [leftOut, setLeftOut] = useState<ReadonlySet<number>>(new Set());
  const [failed, setFailed] = useState<ReadonlyMap<number, string>>(new Map());
  const [problem, setProblem] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  usePolling(!!data?.tickets.some(t => t.status === "capturing"), refetch);

  const rows = data ? evidenceRows(spec, data, failed) : [];
  const chosen = chosenEvidence(rows, leftOut);
  const asking = chosen.length > 0 && asked === evidenceAsked(chosen);
  const pulls = [...new Set(rows.flatMap(r => r.pr && r.repo ? [`https://github.com/${r.repo}/pull/${r.pr}`] : []))];

  async function publish() {
    setProblem(null);
    setPublishing(true);
    try {
      const result = await publishConfirmed(chosen.map(r => ({ project: r.project, spec: `S-${spec.id}`, ticket: `T-${r.ticket}`, digest: r.digest! })));
      setFailed(new Map(result.failed.map(f => [Number(f.ticket.slice(2)), f.reason])));
    } catch (e) {
      setProblem(reasonOf(e));
    }
    await refetch();
    setAsked(null);
    setPublishing(false);
  }
  function toggle(ticket: number) {
    setAsked(null);
    setLeftOut(now => {
      const next = new Set(now);
      if (!next.delete(ticket)) next.add(ticket);
      return next;
    });
  }

  return (
    <PageFrame gap="@min-[1000px]:gap-7" title="Evidence" heading={data && specEvidenceHeading(rows, chosen.length)}
      back={<Back label={spec.title} onClick={() => navigate.toPluginPanel(PANEL_PATH, { subPath: path })} />}
      alert={<>{alert}{(problem ?? error?.message) ? <Problem>{problem ?? error?.message}</Problem> : null}</>}
      actions={asking ? <>
        <button type="button" disabled={publishing} onClick={() => setAsked(null)} className={buttonLook()}>Cancel</button>
        <button type="button" disabled={publishing} onClick={() => void publish()} className={buttonLook(true)}>{publishing ? "Publishing…" : "Yes, publish"}</button>
      </> : rows.length > 0 && <>
        {pulls.map(url => <UrlLink key={url} href={url} className={buttonLook()}>Open PR #{url.split("/").pop()}</UrlLink>)}
        {rows.some(r => r.ready) ? <button type="button" disabled={!chosen.length} onClick={() => setAsked(evidenceAsked(chosen))} className={buttonLook(true)}>
          Publish {chosen.length}
        </button> : null}
      </>}>
      {asking ? <LastLook text={chosenGoesTo(chosen)} /> : null}
      {!data ? !error && <Loading /> : <>
        {rows.length > 0 && <ul aria-label="Evidence by ticket" className="flex flex-col">
          {rows.map(row => <Row key={row.ticket} row={row} input={{ project: row.project, spec: `S-${spec.id}`, ticket: `T-${row.ticket}` }} chosen={chosen.includes(row)} busy={publishing}
            toggle={() => toggle(row.ticket)} open={() => navigate.toPluginPanel(PANEL_PATH, { subPath: `${path}/T-${row.ticket}/evidence` })} />)}
        </ul>}
        <p className={cn("text-[14px] leading-5", secondary)}>{evidenceFooter(data.nothing, rows.length)}</p>
      </>}
    </PageFrame>
  );
}

function Row({ row, input, chosen, busy, toggle, open }: { row: EvidenceRow; input: Key; chosen: boolean; busy: boolean; toggle(): void; open(): void }) {
  return (
    <li className="flex min-h-18 items-stretch border-t border-border-hairline">
      <label className={cn("flex shrink-0 items-center rounded-sm pr-4 has-focus-visible:ring-2 has-focus-visible:ring-ring", row.ready && !busy && "cursor-pointer")}>
        <input type="checkbox" checked={chosen} disabled={!row.ready || busy} onChange={toggle} aria-label={`Publish ${row.title}`} className="sr-only" />
        <span aria-hidden className={cn("flex size-4 items-center justify-center rounded-[5px] border-[1.4px]", chosen ? "border-primary bg-primary text-primary-foreground" : "border-subtle-foreground")}>
          {chosen ? <svg width="12" height="12" viewBox="0 0 12 12" className="shrink-0"><path d="M2.5 6.2l2.3 2.3 4.7-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg> : null}
        </span>
      </label>
      <button type="button" onClick={open} className={cn("flex min-w-0 flex-1 items-center gap-4 py-3 text-left hover:bg-accent/50", focusInside)}>
        <Thumbs input={input} has={row.digest !== null} />
        <span className="flex min-w-0 flex-1 flex-col gap-1 @min-[760px]:flex-row @min-[760px]:items-center @min-[760px]:gap-4">
          <span className="min-w-0 text-[14px] leading-5 font-medium wrap-anywhere @min-[760px]:flex-1">{row.title}</span>
          <span className={cn("text-[13px] leading-4 wrap-anywhere @min-[760px]:max-w-1/2", toneText[row.tone])}>{row.note}</span>
        </span>
        <Glyph d={chevronRight} />
      </button>
    </li>
  );
}

const lines = { before: ["w-11", "w-12.5", "w-6"], after: ["w-7.5", "w-12.5", "w-11.5"] };

/** Small pictures of before and after, or drawn lines for evidence without screenshots. */
function Thumbs({ input, has }: { input: Key; has: boolean }) {
  const { data } = experimental_useRpcQuery({ contract: rpcContract, method: "evidence", input, enabled: has });
  return (
    <span aria-hidden className="hidden w-37.5 shrink-0 gap-1.5 @min-[760px]:flex">
      {(["before", "after"] as const).map(side => {
        const image = data?.preview?.files.find(f => f.name === `${side}.png`);
        const box = "h-11.5 w-17.5 shrink-0 rounded-[6px] border border-input bg-popover";
        if (image) return <img key={side} src={imageOf(image)} alt="" className={cn(box, "object-cover object-top")} />;
        return (
          <span key={side} className={cn(box, "flex flex-col gap-[5px] p-2")}>
            {lines[side].map((width, i) => <span key={i} className={cn("h-1 shrink-0 rounded-xs", width,
              i === 0 ? "bg-subtle-foreground" : side === "after" && i === 2 ? "bg-[var(--ting-accent,var(--foreground))]" : "bg-foreground/20")} />)}
          </span>
        );
      })}
    </span>
  );
}
