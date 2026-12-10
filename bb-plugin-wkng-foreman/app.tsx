// Foreman page: specs in the sidebar, a spec's tickets in the page, one ticket's details beside them.
import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";
import { PANEL_PATH } from "./ui/route";

const SpecPage = experimental_lazy(() => import("./ui/SpecPage").then((m) => ({ default: m.SpecPage })));
const SpecSidebar = experimental_lazy(() => import("./ui/SpecSidebar").then((m) => ({ default: m.SpecSidebar })));

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "foreman",
    title: "Foreman",
    icon: "HardHat",
    path: PANEL_PATH,
    component: SpecPage,
    experimental_sidebar: SpecSidebar,
  });
});
