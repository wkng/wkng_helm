import { useEffect, useRef, useState } from "react";
import {
  definePluginApp, experimental_useEnvironment, experimental_useThread, useComposer, useSdk,
} from "@get-bb/plugin-sdk/app";
import { setMode, toggleThread } from "./visibility";
import { readActivity } from "./breakdown";
import { Strip } from "./Strip";
import { pollReading, type Context, type Limits, type Tokens } from "./readings";

// Serialize reads and cancel outstanding requests when a pane switches threads.
function useReading<T>(read: (signal: AbortSignal, force: boolean) => Promise<T>, delay: number, dependencies: unknown[]) {
  const [value, setValue] = useState<T>();
  const poll = useRef<ReturnType<typeof pollReading> | null>(null);
  useEffect(() => {
    const current = pollReading(document, delay, read, setValue);
    poll.current = current;
    return () => {
      poll.current = null;
      current.stop();
    };
  }, [delay, ...dependencies]);
  return [value, async () => poll.current?.refresh()] as const;
}

type ThreadProps = { threadId: string; providerId: string; canCompact: boolean };

function LiveStrip({ threadId, providerId, hostId, canCompact }: ThreadProps & { hostId?: string }) {
  const sdk = useSdk();
  const { isRunning, selection } = useComposer();
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!refresh) return;
    const timeout = setTimeout(() => setRefresh(0), 30000);
    return () => clearTimeout(timeout);
  }, [refresh]);
  const interval = isRunning ? 4000 : 60000;
  const [context] = useReading<Context | null>(async signal =>
    (await sdk.threads.context({ threadId, signal })).usage, refresh ? 3000 : interval, [sdk, refresh]);
  const [tokens] = useReading<Tokens | undefined>(async signal => {
    const [event] = await sdk.threads.events.list({
      threadId, signal, types: ["thread/tokenUsage/updated"], order: "desc", limit: 1,
    });
    return event?.type === "thread/tokenUsage/updated" ? event.data.tokenUsage.total : undefined;
  }, interval, [sdk]);
  const [limits, refreshLimits] = useReading<Limits | undefined>(async (signal, force) => {
    const result = await sdk.system.usageLimits({ hostId, providerId, signal, refresh: force });
    const usage = result[providerId];
    if (usage?.status === "ok") return { ...usage, checkedAt: Date.now() };
  }, 60000, [sdk]);

  return <Strip hostId={hostId} threadId={threadId} context={context} tokens={tokens} limits={limits} running={isRunning}
    onCompact={canCompact && !isRunning ? async () => {
      const result = await sdk.threads.compact({ threadId });
      setRefresh(n => n + 1);
      return result.progress;
    } : undefined}
    onRefreshLimits={providerId === "codex" ? refreshLimits : undefined}
    loadActivity={signal => readActivity(sdk, threadId, signal)}
    providerId={providerId}
    model={selection?.model} />;
}

function EnvironmentStrip(props: ThreadProps & { environmentId: string }) {
  const { environment } = experimental_useEnvironment(props.environmentId);
  return environment?.host ? <LiveStrip key={environment.host.id} {...props} hostId={environment.host.id} /> : null;
}

function ThreadStrip({ threadId }: { threadId: string }) {
  const { thread } = experimental_useThread(threadId);
  if (!thread) return null;
  const { environmentId, providerId } = thread;
  const props = { threadId, providerId, canCompact: thread.status === "idle" || thread.status === "error" };
  return environmentId
    ? <EnvironmentStrip key={providerId} {...props} environmentId={environmentId} />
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
