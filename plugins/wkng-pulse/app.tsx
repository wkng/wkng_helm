import { useEffect, useRef, useState } from "react";
import {
  definePluginApp, experimental_useEnvironment, experimental_useProviders, experimental_useThread, useComposer, useSdk,
} from "@get-bb/plugin-sdk/app";
import { setMode, toggleThread } from "./visibility";
import { readActivity } from "./breakdown";
import { Strip, useVisibility } from "./Strip";
import { contextReading, highest, pollReading, providerDetails, usageReading, watchReading, type Context, type Tokens } from "./readings";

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

type Sdk = ReturnType<typeof useSdk>;
const contextEvents = ["thread/contextWindowUsage/updated", "thread/compacted", "thread/context/cleared"];

// Report new events of these types, and reconnects, which may have missed some.
function threadEvents(sdk: Sdk, threadId: string, types: string[]) {
  return (changed: () => void) => {
    const events = sdk.subscribe({
      event: "thread:changed", threadId,
      callback: ({ metadata }) => { if (metadata?.eventTypes?.some(type => types.includes(type))) changed(); },
    });
    const connection = sdk.subscribe({
      event: "realtime:connection",
      callback: ({ reconnected }) => { if (reconnected) changed(); },
    });
    return () => {
      events();
      connection();
    };
  };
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
  const [context, setContext] = useState<Context>();
  useEffect(() => watchReading(document, threadEvents(sdk, threadId, contextEvents), 4000,
    async signal => (await sdk.threads.context({ threadId, signal })).usage,
    next => setContext(previous => contextReading(previous, next ?? null, running)),
  ), [sdk, threadId, running]);
  const [usage, refreshLimits] = useReading(async (signal, force) => {
    const result = await sdk.system.usageLimits({ hostId, providerId, signal, refresh: force });
    return usageReading(result[providerId], force);
  }, provider.usage ? 60000 : null, [sdk]);
  const visibility = useVisibility(threadId, running, highest(context, usage));
  const { expanded } = visibility;
  const [tokens, setTokens] = useState<Tokens>();
  // Only the open bar shows tokens. Keep the last total while it is closed.
  useEffect(() => {
    if (!expanded) return;
    return watchReading(document, threadEvents(sdk, threadId, ["thread/tokenUsage/updated"]), 4000, async signal => {
      const [event] = await sdk.threads.events.list({
        threadId, signal, types: ["thread/tokenUsage/updated"], order: "desc", limit: 1,
      });
      return event?.type === "thread/tokenUsage/updated" ? event.data.tokenUsage.total : undefined;
    }, setTokens);
  }, [sdk, threadId, expanded]);

  return <Strip visibility={visibility} hostId={hostId} context={context} tokens={tokens} usage={usage} running={running}
    onCompact={canCompact && !running ? async () => {
      return (await sdk.threads.compact({ threadId })).progress;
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
