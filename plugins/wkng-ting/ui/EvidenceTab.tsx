import { experimental_useRpcMutation, experimental_useRpcQuery, UrlLink, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";
import { rpcContract } from "../rpc";
import { publishConfirmed } from "./approve";
import { Button, SectionLabel } from "./ui";

type Key = { project: string; spec: string; ticket: string };

export function EvidenceTab({ input }: { input: Key }) {
  const { data, isFetching, refetch, error } = experimental_useRpcQuery({ contract: rpcContract, method: "evidence", input });
  const capture = experimental_useRpcMutation({ contract: rpcContract, method: "captureEvidence" });
  const [publishing, setPublishing] = useState(false);
  const [unpublished, setUnpublished] = useState<string>();
  const navigate = useBbNavigate();
  const [approval, setApproval] = useState<string>();
  const pending = capture.isPending || publishing;
  const preview = data?.preview;
  const report = preview?.report;
  const confirming = approval && approval === preview?.digest;
  useEffect(() => {
    if (data?.status !== "capturing") return;
    const timer = setInterval(() => void refetch(), 5000);
    return () => clearInterval(timer);
  }, [data?.status, refetch]);
  const failure = error?.message ?? capture.error?.message ?? unpublished;
  const reload = () => { setApproval(undefined); void refetch(); };
  async function publish(digest: string) {
    setApproval(undefined);
    setUnpublished(undefined);
    setPublishing(true);
    try {
      const { failed } = await publishConfirmed([{ ...input, digest }]);
      setUnpublished(failed[0]?.reason);
    } catch (e) {
      setUnpublished(e instanceof Error ? e.message : String(e));
    }
    setPublishing(false);
    void refetch();
  }
  return <>
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-6 text-[13px]">
      {failure ? <p role="alert" className="text-destructive">{failure}</p> : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span role="status" className={data?.status === "stale" || data?.status === "error" ? "text-warning" : "text-foreground"}>
          {data?.message ?? (isFetching ? "Checking evidence…" : "")}
        </span>
        {data?.pr ? <UrlLink className="font-mono text-xs text-muted-foreground hover:underline" href={`https://github.com/${data.repo}/pull/${data.pr}`}>
          PR #{data.pr}{data.head ? " · " + data.head.slice(0, 7) : null}
        </UrlLink> : null}
      </div>
      {report && preview ? <>
        <p className="font-medium break-words">{report.summary}</p>
        <div className="grid grid-cols-2 gap-3">
          {(["before", "after"] as const).map(side => <div key={side} className="flex min-w-0 flex-col gap-2">
            <SectionLabel>{side} · {(side === "before" ? data?.base : data?.head)?.slice(0, 7)}</SectionLabel>
            {preview.files.filter(f => f.name.startsWith(side)).map(f => f.name.endsWith(".png")
              ? <img key={f.name} className="w-full rounded-lg border border-border" alt={side} src={"data:image/png;base64," + f.content} />
              : <video key={f.name} controls className="w-full rounded-lg" src={"data:video/mp4;base64," + f.content} />)}
            {report[`${side}Output`] ? <pre className="rounded-lg border border-border p-3 text-xs whitespace-pre-wrap break-words">{report[`${side}Output`]}</pre> : null}
            <p className="whitespace-pre-wrap break-words text-foreground/80">{report[side]}</p>
          </div>)}
        </div>
        {preview.files.filter(f => f.name === "demo.html").map(f => <details key={f.name}>
          <summary className="cursor-pointer">Interactive demo · inspect HTML source</summary>
          <pre className="max-h-60 overflow-auto whitespace-pre-wrap text-xs">{new TextDecoder().decode(Uint8Array.from(atob(f.content), c => c.charCodeAt(0)))}</pre>
        </details>)}
        <section><span className="text-success">✓ Verified</span><p className="mt-1 whitespace-pre-wrap break-words">{report.verified}</p></section>
        <section><span className="text-warning">○ Not verified</span><p className="mt-1 whitespace-pre-wrap break-words">{report.unverified}</p></section>
      </> : null}
      {data?.demo ? <UrlLink className="underline" href={data.demo}>Open interactive demo ↗</UrlLink> : null}
      {data?.url ? <UrlLink className="underline" href={data.url}>View evidence on GitHub ↗</UrlLink> : null}
      {data?.thread ? <button className="self-start text-xs text-muted-foreground hover:underline" onClick={() => navigate.toThread(data.thread!)}>Open the thread that made this ↗</button> : null}
      {confirming ? <p role="alert" className="rounded-lg border border-warning/30 p-3 text-warning">
        Confirm this report and {preview?.files.length} files contain only mock data. Ting will upload them to {data?.repo} PR #{data?.pr} and update its Evidence section.
      </p> : null}
    </div>
    <div className="flex flex-wrap gap-2 border-t border-border px-5 py-4">
      {data?.status === "ready" && preview ? <Button variant="primary" disabled={pending || isFetching || !!error} onClick={() => {
        if (!confirming) return setApproval(preview.digest);
        void publish(preview.digest);
      }}>{publishing ? "Publishing…" : confirming ? "Confirm publication" : "Publish to PR #" + data.pr}</Button> : null}
      {confirming ? <Button variant="secondary" onClick={() => setApproval(undefined)}>Cancel</Button>
        : data?.pr && data.status !== "capturing" && <Button variant="secondary" disabled={pending} onClick={() => {
          void capture.mutate(input).then(reload).catch(() => undefined);
        }}>{capture.isPending ? "Starting…" : "Capture in a new thread"}</Button>}
      {!confirming && <Button variant="ghost" disabled={pending || isFetching} onClick={reload}>Check status</Button>}
    </div>
  </>;
}
