import { useEffect, useRef, useState } from "react";
import {
  definePluginApp, experimental_useEnvironment, experimental_useProviders, experimental_useThread, useComposer, useSdk,
} from "@get-bb/plugin-sdk/app";
import { setMode, toggleThread } from "./visibility";
import { readActivity } from "./breakdown";
import { Strip } from "./Strip";
import { contextReading, pollReading, providerDetails, usageReading, type Context, type Tokens } from "./readings";

// Serialize reads and cancel outstanding requests when a pane switches threads.
function useReading<T>(read: (signal: AbortSignal, force: boolean) => Promise<T>, delay: number | null, dependencies: unknown[]) {
  const [value, setValue] = useState<T>();
  const poll = useRef<ReturnType<typeof pollReading> | null>(null);
  useEffect(() => {
    if (delay === null) return setValue(undefined);
    const current = pollReading(document, delay, read, setValue);
    poll.current = current;
    return () => {
      poll.current = null;
      current.stop();
    };
  }, [delay, ...dependencies]);
  return [value, async () => poll.current?.refresh()] as const;
}

// These components are keyed by the resource ID. Keep the mounted strip during
// a reload, but discard the previous value on removal or error.
function useDuringReload<T extends string>(status: string, value: T | null) {
  const [last, setLast] = useState(value);
  if (status === "loading") return last;
  if (last !== value) setLast(value);
  return value;
}

type ThreadProps = { threadId: string; providerId: string; canCompact: boolean; active: boolean };

function LiveStrip({ threadId, providerId, hostId, canCompact, active }: ThreadProps & { hostId?: string }) {
  const sdk = useSdk();
  const { providers } = experimental_useProviders();
  const provider = providerDetails(providerId, providers.find(p => p.id === providerId));
  const { isRunning, selection } = useComposer();
  const running = isRunning || active;
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!refresh) return;
    const timeout = setTimeout(() => setRefresh(0), 30000);
    return () => clearTimeout(timeout);
  }, [refresh]);
  const interval = running ? 4000 : 60000;
  const [context, setContext] = useState<Context>();
  useEffect(() => {
    const poll = pollReading(document, refresh ? 3000 : interval,
      async signal => (await sdk.threads.context({ threadId, signal })).usage,
      next => setContext(previous => contextReading(previous, next ?? null, running)));
    return poll.stop;
  }, [sdk, threadId, refresh, interval, running]);
  const [tokens] = useReading<Tokens | undefined>(async signal => {
    const [event] = await sdk.threads.events.list({
      threadId, signal, types: ["thread/tokenUsage/updated"], order: "desc", limit: 1,
    });
    return event?.type === "thread/tokenUsage/updated" ? event.data.tokenUsage.total : undefined;
  }, interval, [sdk]);
  const [usage, refreshLimits] = useReading(async (signal, force) => {
    const result = await sdk.system.usageLimits({ hostId, providerId, signal, refresh: force });
    return usageReading(result[providerId], force);
  }, provider.usage ? 60000 : null, [sdk]);

  return <Strip hostId={hostId} threadId={threadId} context={context} tokens={tokens} usage={usage} running={running}
    onCompact={canCompact && !running ? async () => {
      const result = await sdk.threads.compact({ threadId });
      setRefresh(n => n + 1);
      return result.progress;
    } : undefined}
    onRefreshLimits={provider.usage ? refreshLimits : undefined}
    loadActivity={signal => readActivity(sdk, threadId, signal)}
    provider={provider}
    model={selection?.model} />;
}

function EnvironmentStrip(props: ThreadProps & { environmentId: string }) {
  const { status, environment } = experimental_useEnvironment(props.environmentId);
  const hostId = useDuringReload(status, environment?.host?.id ?? null);
  return hostId ? <LiveStrip key={hostId} {...props} hostId={hostId} /> : null;
}

function ThreadStrip({ threadId }: { threadId: string }) {
  const state = experimental_useThread(threadId);
  const providerId = useDuringReload(state.status, state.thread?.providerId ?? null);
  const environmentId = useDuringReload(state.status, state.thread?.environmentId ?? null);
  const status = useDuringReload(state.status, state.thread?.status ?? null);
  if (!providerId) return null;
  const props = {
    threadId, providerId,
    active: status === "active" || status === "starting" || status === "stopping",
    canCompact: state.status === "ready" && (status === "idle" || status === "error"),
  };
  return environmentId
    ? <EnvironmentStrip key={JSON.stringify([providerId, environmentId])} {...props} environmentId={environmentId} />
    : <LiveStrip key={providerId} {...props} />;
}

function Banner() {
  const { scope } = useComposer();
  return scope.kind === "thread" ? <ThreadStrip key={scope.threadId} threadId={scope.threadId} /> : null;
}

export default definePluginApp(app => {
  app.commands.register({
    id: "toggle", title: "Token Bar: Toggle visibility",
    defaultShortcut: { mod: true, shift: true, key: "u" },
    isAvailable: ({ threadId }) => !!threadId,
    run: ({ threadId }) => toggleThread(threadId),
  });
  app.commands.register({
    id: "auto", title: "Token Bar: Auto-show while working or at 70% usage",
    run: () => setMode("auto"),
  });
  app.composer.customize({
    id: "pulse", scopes: ["thread"],
    banners: [{ id: "usage", chrome: "bare", component: Banner }],
  });
});
