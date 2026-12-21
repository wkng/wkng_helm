import { definePluginApp, useSettings, type ExperimentalThreadRowMetadataProps } from "@get-bb/plugin-sdk/app";
import { rowLabel } from "./status.ts";
import { mountStyles } from "./styles.ts";

function Label({ thread, data }: ExperimentalThreadRowMetadataProps<string>) {
  const status = rowLabel(thread, data ?? "compact");
  return status ? <span data-wkng-status={status.tone} title={thread.indicatorLabel ?? status.label}>{status.label}</span> : null;
}

export default definePluginApp(app => {
  app.contentScripts.register({ id: "thread-icons", mount: () => mountStyles(document) });
  app.slots.experimental_threadRowMetadata<string>({
    id: "thread-status",
    order: 0,
    useData() {
      const { values } = useSettings();
      return values?.display === "labels" ? "labels" : "compact";
    },
    component: Label,
  });
});
