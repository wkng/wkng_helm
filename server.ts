// The combined diff is frontend-only: it reads the bundled Git plugin's RPC
// from the app. bb requires a server entry, so this one only logs its load.
import type { BbPluginApi } from "@get-bb/plugin-sdk";

export default async function plugin(bb: BbPluginApi) {
  bb.log.info("loaded");
}
