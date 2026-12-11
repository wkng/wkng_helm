import type { BbPluginApi } from "@get-bb/plugin-sdk";

// All reads use the current composer's SDK client.
export default function plugin(bb: BbPluginApi) {
  bb.log.info("loaded");
}
