// Combined diff: one scrolling diff of every changed file with a folder tree,
// as a side-panel tab beside each thread and as a popup over it. bb's
// diff-renderer slot only ever receives one file's patch, so this is a view
// of its own rather than a replacement for bb's Diff tab.
import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";
import { togglePopup } from "./ui/popup-store";

const TAB = { id: "combined-diff", context: { kind: "thread" }, availability: "fixed" } as const;

const CombinedDiffTab = experimental_lazy(() =>
  import("./ui/CombinedDiff").then((module) => ({ default: module.CombinedDiffTab })),
);
const CombinedDiffThreadRow = experimental_lazy(() =>
  import("./ui/ThreadRow").then((module) => ({ default: module.CombinedDiffThreadRow })),
);

export default definePluginApp((app) => {
  app.slots.experimental_tab({
    ...TAB,
    title: "Combined diff",
    icon: "FileDiff",
    layout: "flush",
    useVisible: ({ environment }) => environment !== null,
    component: CombinedDiffTab,
  });
  app.commands.register({
    id: "toggle-combined-diff",
    title: "Combined diff: show or hide",
    isAvailable: ({ threadId }) => threadId !== null,
    run: ({ panel }) => {
      panel.toggleTab({ tab: TAB });
    },
  });

  app.slots.experimental_threadHeaderRow({ id: "combined-diff-thread-row", component: CombinedDiffThreadRow });
  app.slots.experimental_threadAction({
    id: "combined-diff-popup",
    title: "Combined diff",
    icon: "FileDiff",
    group: "combined-diff",
    placement: "header",
    item: ({ thread }) =>
      thread.environment
        ? {
            label: "Combined diff",
            detail: "Review every changed file in a popup",
            icon: "FileDiff",
            run: () => togglePopup(thread.id),
          }
        : null,
  });
  app.commands.register({
    id: "toggle-combined-diff-popup",
    title: "Combined diff: open as popup",
    isAvailable: ({ threadId }) => threadId !== null,
    run: ({ threadId }) => {
      if (threadId) togglePopup(threadId);
    },
  });
});
