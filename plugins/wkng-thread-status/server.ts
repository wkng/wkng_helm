import type { BbPluginApi } from "@get-bb/plugin-sdk";

export default function plugin(bb: BbPluginApi) {
  bb.settings.define({
    display: {
      type: "select",
      label: "Thread display",
      options: ["labels", "compact"],
      experimental_optionLabels: { labels: "Status labels", compact: "Compact icons" },
      default: "labels",
      description: "For labels, enable Organize → Rows → Metadata in the thread list. Compact icons keeps other plugins’ metadata visible.",
    },
  });
}
