import { memo, useEffect, useState } from "react";
import type { ReactNode } from "react";
import {
  experimental_Diff as Diff,
  experimental_copyToClipboard,
  experimental_useCanOpenFileExternally,
  experimental_useRpcKeyedQuery,
  useBbNavigate,
  type DiffViewMode,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { GIT_PLUGIN_ID, gitContract, type ChangedFile } from "./git-contract";
import { LineCounts } from "./FileTree";
import { statusColor, statusLabel } from "./status";

const LINE_PX = 20;
/** Rendered height of a section header, including its bottom border. */
const HEADER_PX = 35;
const HUNK_OVERHEAD_LINES = 8;
const MAX_ESTIMATE_LINES = 400;

/** Placeholder height before the patch loads, so scrolling stays stable. */
function estimateHeight(file: ChangedFile): number {
  const lines = Math.min(MAX_ESTIMATE_LINES, file.additions + file.deletions + HUNK_OVERHEAD_LINES);
  return lines * LINE_PX;
}

type Props = {
  file: ChangedFile;
  patchKey: string;
  /** Patch the `files` read already returned for small files. */
  initialPatch: { patch: string; truncated: boolean } | undefined;
  /** The section is in or near the viewport, so its patch may load. */
  near: boolean;
  collapsed: boolean;
  viewed: boolean;
  active: boolean;
  onToggleCollapsed: (path: string) => void;
  onToggleViewed: (file: ChangedFile, viewed: boolean) => void;
  /** The body stopped waiting: its patch, a notice or an error is showing. */
  onBodySettled: (path: string) => void;
  view: DiffViewMode;
  environmentId: string;
};

export const DiffSection = memo(function DiffSection({
  file,
  patchKey,
  initialPatch,
  near,
  collapsed,
  viewed,
  active,
  onToggleCollapsed,
  onToggleViewed,
  onBodySettled,
  view,
  environmentId,
}: Props) {
  if (!near) {
    // Far sections are a bare box of the same height: rendering 500 full
    // headers and bodies up front was most of the first paint. The section
    // keeps its data-path so jumps, scroll sync and the lazy observer work.
    return (
      <section
        data-path={file.path}
        data-testid="combined-diff-section"
        data-collapsed={collapsed}
        className="border-b border-border"
        aria-label={file.path}
        style={{ height: HEADER_PX + (collapsed ? 0 : estimateHeight(file)) }}
      />
    );
  }
  return (
    <section
      data-path={file.path}
      data-testid="combined-diff-section"
      data-collapsed={collapsed}
      className="border-b border-border"
      aria-label={file.path}
    >
      <header
        className={cn(
          "sticky top-0 z-10 flex items-center gap-2 border-b border-l-2 border-b-border border-l-transparent bg-background py-1.5 pl-2.5 pr-3 text-xs",
          active && "border-l-[color:var(--primary)]",
        )}
      >
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-label={collapsed ? `Expand ${file.path}` : `Collapse ${file.path}`}
          onClick={() => onToggleCollapsed(file.path)}
          data-section-toggle=""
          className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <Icon name="ChevronDown" aria-hidden className={cn("size-3.5 transition-transform motion-reduce:transition-none", collapsed && "-rotate-90")} />
        </button>
        <span className="w-3 shrink-0 text-center text-[11px] font-bold" style={{ color: statusColor(file) }}>
          {statusLabel(file)}
        </span>
        <span
          className={cn("min-w-0 flex-1 truncate font-mono", viewed && "opacity-60")}
          title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}
        >
          {file.previousPath && (
            <span className="text-muted-foreground">{file.previousPath}</span>
          )}
          {file.previousPath && <span className="text-muted-foreground"> → </span>}
          <SplitPath path={file.path} />
        </span>
        <FileActions environmentId={environmentId} file={file} />
        <LineCounts file={file} />
        <label
          className={cn(
            "flex shrink-0 cursor-pointer select-none items-center gap-1.5 rounded-md border px-1.5 py-0.5 hover:text-foreground",
            viewed ? "border-transparent bg-accent text-foreground" : "border-border text-muted-foreground",
          )}
        >
          <input
            type="checkbox"
            checked={viewed}
            onChange={(event) => onToggleViewed(file, event.target.checked)}
            className="size-3 accent-[var(--primary)]"
            data-testid="combined-diff-viewed"
          />
          Viewed
        </label>
      </header>
      {collapsed ? null : <SectionBody file={file} patchKey={patchKey} initialPatch={initialPatch} onSettled={onBodySettled} view={view} />}
    </section>
  );
});

function SectionBody({
  file,
  patchKey,
  initialPatch,
  onSettled,
  view,
}: Pick<Props, "file" | "patchKey" | "initialPatch" | "view"> & { onSettled: (path: string) => void }) {
  const [loadRequested, setLoadRequested] = useState(false);
  const wantsPatch =
    !initialPatch && !file.binary && (file.loadMode === "auto" || loadRequested);
  const { data, error, refetchKeys } = experimental_useRpcKeyedQuery({
    pluginId: GIT_PLUGIN_ID,
    contract: gitContract,
    method: "patches",
    keys: wantsPatch ? [patchKey] : [],
    enabled: wantsPatch,
  });
  const settled = !wantsPatch || data?.[patchKey] !== undefined || error !== null;
  useEffect(() => {
    if (settled) onSettled(file.path);
  }, [settled, onSettled, file.path]);

  if (file.binary) return <Notice>Binary file not shown.</Notice>;
  if (file.loadMode === "too_large") return <Notice>This diff is too large to show.</Notice>;
  if (file.loadMode === "on_demand" && !initialPatch && !loadRequested) {
    return (
      <Notice>
        Large diff.{" "}
        <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => setLoadRequested(true)}>
          Load diff
        </button>
      </Notice>
    );
  }

  const row = data?.[patchKey];
  const patch = initialPatch ?? (row?.outcome === "available" ? row.patch : undefined);
  if (patch) {
    return (
      <div data-rendered="" style={{ contentVisibility: "auto", containIntrinsicSize: `auto ${estimateHeight(file)}px` }}>
        <Diff patch={patch.patch} path={file.path} view={view} />
        {patch.truncated && <Notice>Patch truncated by bb's Git plugin.</Notice>}
      </div>
    );
  }
  if (row && row.outcome !== "available") {
    return <Notice>{row.outcome === "unavailable" ? row.failure.message : row.message}</Notice>;
  }
  if (error) {
    return (
      <Notice>
        Couldn't load this diff ({error.code}).{" "}
        <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => void refetchKeys([patchKey])}>
          Retry
        </button>
      </Notice>
    );
  }
  return <div aria-busy="true" className="bg-muted/20" style={{ height: estimateHeight(file) }} />;
}

function Notice({ children }: { children: ReactNode }) {
  return <div className="px-4 py-3 text-xs text-muted-foreground">{children}</div>;
}

/** Directory muted, file name in the foreground colour. */
function SplitPath({ path }: { path: string }) {
  const slash = path.lastIndexOf("/");
  return (
    <>
      {slash >= 0 && <span className="text-muted-foreground">{path.slice(0, slash + 1)}</span>}
      <span className="font-semibold text-foreground">{path.slice(slash + 1)}</span>
    </>
  );
}

/** Copy the path, and open the working copy in the user's editor, as bb's Diff tab does. */
function FileActions({ environmentId, file }: { environmentId: string; file: ChangedFile }) {
  const navigate = useBbNavigate();
  const target = { kind: "workspace", environmentId, path: file.path } as const;
  // A deleted file has no working copy to open.
  const canOpen = experimental_useCanOpenFileExternally(target) && file.changeKind !== "deleted";
  return (
    <span className="flex shrink-0 items-center">
      <HeaderIconButton
        label={`Copy path for ${file.path}`}
        icon="Copy"
        testId="combined-diff-copy-path"
        onClick={() => {
          void experimental_copyToClipboard({ text: file.path }).then((copied) =>
            copied ? toast.success("Path copied") : toast.error("Couldn't copy the path"),
          );
        }}
      />
      {canOpen && (
        <HeaderIconButton
          label={`Open ${file.path} in editor`}
          icon="ExternalLink"
          testId="combined-diff-open-in-editor"
          onClick={() => {
            if (!navigate.experimental_openFileExternally({ target, location: null })) {
              toast.error("Couldn't open the file in your editor");
            }
          }}
        />
      )}
    </span>
  );
}

function HeaderIconButton({
  label,
  icon,
  testId,
  onClick,
}: {
  label: string;
  icon: string;
  testId: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      data-testid={testId}
      onClick={onClick}
      className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      <Icon name={icon} aria-hidden className="size-3.5" />
    </button>
  );
}
