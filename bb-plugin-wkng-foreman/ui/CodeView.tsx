import {
  UrlLink,
  experimental_Diff as Diff,
  experimental_useRpcMutation,
  experimental_useRpcQuery,
  type PluginRpcResult,
} from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { rpcContract } from "../rpc";

type Code = PluginRpcResult<(typeof rpcContract)["code"]>;
type File = Code["files"][number];
type Key = { project: string; spec: string; ticket: string };

/** The ticket's code: its changed files on the left, one file's diff on the right. */
export function CodeView({ input }: { input: Key }) {
  const { data, error, isLoading } = experimental_useRpcQuery({ contract: rpcContract, method: "code", input });
  if (isLoading) return <p className="px-5 py-3 text-sm text-muted-foreground">Loading code…</p>;
  if (error) return <p className="px-5 py-3 text-sm text-destructive">{error.message}</p>;
  if (!data) return null;
  if (!data.source) return <p className="px-5 py-3 text-sm text-muted-foreground">{data.reason}</p>;
  return <Files code={data} input={input} />;
}

function Files({ code, input }: { code: Code; input: Key }) {
  const viewed = new Set(code.viewed);
  const [selected, setSelected] = useState<string | null>(() => (code.files.find((f) => !viewed.has(f.path)) ?? code.files[0])?.path ?? null);
  const mark = experimental_useRpcMutation({ contract: rpcContract, method: "markViewed" });
  const file = code.files.find((f) => f.path === selected) ?? null;
  const toggle = (f: File) => void mark.mutate({ ...input, files: [{ path: f.path, blob: f.blob }], viewed: !viewed.has(f.path) }).catch(() => undefined); // shown from mark.error

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Source code={code} />
      {mark.error && <p role="alert" className="px-5 pb-2 text-xs text-destructive">{mark.error.message}</p>}
      <div className="flex min-h-0 flex-1 border-t border-border">
        <nav aria-label="Changed files" className="flex w-72 shrink-0 flex-col overflow-y-auto border-r border-border py-1">
          <p className="px-3 py-1.5 text-xs text-muted-foreground">
            {code.viewed.length} / {code.files.length} viewed{code.truncated ? " · first files only" : ""}
          </p>
          {code.files.map((f) => {
            const name = f.path.split("/").pop();
            const dir = f.path.slice(0, f.path.length - (name?.length ?? 0));
            return (
              <div key={f.path} className={cn("flex items-center gap-2 px-3 py-1 hover:bg-accent", selected === f.path && "bg-accent")}>
                <input
                  type="checkbox"
                  checked={viewed.has(f.path)}
                  onChange={() => toggle(f)}
                  aria-label={`Viewed ${f.path}`}
                  className="shrink-0"
                />
                <button
                  onClick={() => setSelected(f.path)}
                  aria-current={selected === f.path ? "true" : undefined}
                  title={f.path}
                  className={cn("flex min-w-0 flex-1 items-baseline gap-2 text-left", viewed.has(f.path) && "text-muted-foreground")}
                >
                  {/* The folder gives way first, so the file name stays readable. */}
                  <span className="flex min-w-0 flex-1 text-xs">
                    <span className="min-w-0 truncate text-muted-foreground">{dir}</span>
                    <span className="max-w-full shrink-0 truncate">{name}</span>
                  </span>
                  <span className="shrink-0 font-mono text-[11px]">
                    <span className="text-success">+{f.additions}</span> <span className="text-destructive">−{f.deletions}</span>
                  </span>
                </button>
              </div>
            );
          })}
        </nav>
        <div className="min-w-0 flex-1 overflow-auto">
          {file === null ? (
            <p className="p-4 text-sm text-muted-foreground">No files changed.</p>
          ) : file.patch === null ? (
            <p className="p-4 text-sm text-muted-foreground">GitHub leaves out this file's diff (binary or too large).</p>
          ) : (
            <Diff key={file.path} patch={file.patch} path={file.path} />
          )}
        </div>
      </div>
    </div>
  );
}

function Source({ code }: { code: Code }) {
  const s = code.source;
  if (!s) return null;
  const pr = s.pr;
  return (
    <div className="flex flex-col gap-1 px-5 py-3 text-sm">
      <p className="flex flex-wrap items-baseline gap-x-2">
        {s.kind === "commit" && (
          <UrlLink href={s.url} className="font-mono text-xs hover:underline">
            {s.sha.slice(0, 8)}
          </UrlLink>
        )}
        {pr && (
          <UrlLink href={pr.url} className="hover:underline">
            PR #{pr.number} · {pr.state}
          </UrlLink>
        )}
        <span className="min-w-0 truncate text-muted-foreground">{s.kind === "commit" ? s.subject : s.pr.title}</span>
      </p>
      {code.alsoResolves.length > 0 && (
        <p className="text-xs text-warning">
          This commit also resolved {code.alsoResolves.join(", ")}, so the diff covers those tickets too.
        </p>
      )}
    </div>
  );
}
