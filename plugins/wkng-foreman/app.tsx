// Ting page: specs in the sidebar, a spec's tickets in the page, one ticket's details beside them.
import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";
import { ProjectTracker } from "./ui/ProjectTracker";
import { PANEL_PATH } from "./ui/route";
import { TingIcon } from "./ui/TingIcon";

const SpecPage = experimental_lazy(() => import("./ui/SpecPage").then((m) => ({ default: m.SpecPage })));
const GithubAccounts = experimental_lazy(() => import("./ui/GithubAccounts").then((m) => ({ default: m.GithubAccounts })));
const DraftRow = experimental_lazy(() => import("./ui/DraftRow").then((m) => ({ default: m.DraftRow })));
const SpecSidebar = experimental_lazy(() => import("./ui/SpecSidebar").then((m) => ({ default: m.SpecSidebar })));

export default definePluginApp((app) => {
  app.experimental_icons.register({ name: "wkng-ting:shield", component: TingIcon });
  app.slots.experimental_appOverlay({ id: "project-tracker", component: ProjectTracker });
  app.slots.experimental_threadHeaderRow({ id: "draft-stage", component: DraftRow });
  app.slots.settingsSection({
    id: "github-accounts",
    title: "GitHub accounts",
    description: "The gh account that gh and git over HTTPS use on this Mac.",
    component: GithubAccounts,
  });
  app.slots.navPanel({
    id: "foreman",
    title: "Ting",
    icon: "wkng-ting:shield",
    path: PANEL_PATH,
    component: SpecPage,
    experimental_sidebar: SpecSidebar,
  });
});
