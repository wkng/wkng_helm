import { useEffect, useState } from "react";
import {
  definePluginApp, experimental_useEnvironment, experimental_useThread, useComposer, useSdk,
} from "@get-bb/plugin-sdk/app";
import { setMode, toggleThread } from "./visibility";
import { Strip } from "./Strip";
import type { Context, Limits, Tokens } from "./readings";

// Serialize reads and cancel outstanding requests when a pane switches threads.
function useReading<T>(read: (signal: AbortSignal) => Promise<T>, delay: number, dependencies: unknown[]) {
  const [value, setValue] = useState<T>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (!document.hidden) {
        const next = await read(signal).catch(() => undefined);
        if (!signal.aborted) setValue(next);
      }
      if (!signal.aborted) timer = setTimeout(refresh, delay);
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [delay, ...dependencies]);
  return value;
}

function LiveStrip({ threadId, providerId, hostId }: {
  threadId: string; providerId: string; hostId?: string;
}) {
  const sdk = useSdk();
  const { isRunning, selection } = useComposer();
  const interval = isRunning ? 4000 : 60000;
  const context = useReading<Context | null>(async signal =>
    (await sdk.threads.context({ threadId, signal })).usage, interval, [sdk]);
  const tokens = useReading<Tokens | undefined>(async signal => {
    const [event] = await sdk.threads.events.list({
      threadId, signal, types: ["thread/tokenUsage/updated"], order: "desc", limit: 1,
    });
    return event?.type === "thread/tokenUsage/updated" ? event.data.tokenUsage.total : undefined;
  }, interval, [sdk]);
  const limits = useReading<Limits | undefined>(async signal => {
    const result = await sdk.system.usageLimits({ hostId, providerId, signal });
    const usage = result[providerId];
    if (usage?.status === "ok") return { ...usage, checkedAt: Date.now() };
  }, 60000, [sdk]);

  return <Strip threadId={threadId} context={context} tokens={tokens} limits={limits} running={isRunning}
    providerId={providerId}
    model={selection?.model} />;
}

function EnvironmentStrip(props: { threadId: string; providerId: string; environmentId: string }) {
  const { environment } = experimental_useEnvironment(props.environmentId);
  return environment?.host ? <LiveStrip key={environment.host.id} {...props} hostId={environment.host.id} /> : null;
}

function ThreadStrip({ threadId }: { threadId: string }) {
  const { thread } = experimental_useThread(threadId);
  if (!thread) return null;
  const { environmentId, providerId } = thread;
  return environmentId
    ? <EnvironmentStrip key={providerId} threadId={threadId} providerId={providerId} environmentId={environmentId} />
    : <LiveStrip key={providerId} threadId={threadId} providerId={providerId} />;
}

function Banner() {
  const { scope } = useComposer();
  return scope.kind === "thread" ? <ThreadStrip key={scope.threadId} threadId={scope.threadId} /> : null;
}

export default definePluginApp(app => {
  app.commands.register({
    id: "toggle", title: "Pulse: Toggle visibility",
    defaultShortcut: { mod: true, shift: true, key: "u" },
    isAvailable: ({ threadId }) => !!threadId,
    run: ({ threadId }) => toggleThread(threadId),
  });
  app.commands.register({
    id: "auto", title: "Pulse: Auto-show while working or above 70%",
    run: () => setMode("auto"),
  });
  app.composer.customize({
    id: "pulse", scopes: ["thread"],
    banners: [{ id: "usage", chrome: "bare", component: Banner }],
  });
});
