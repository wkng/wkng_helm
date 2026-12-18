import { experimental_BbHttpError, experimental_joinHostPath, type BbPluginApi } from "@get-bb/plugin-sdk";
import { ticketNumber } from "./local-board.ts";

// Read the default checkout directly so ignored and uncommitted plans are visible.
export async function scratchSource(bb: BbPluginApi, projectId: string, signal?: AbortSignal) {
  const source = (await bb.sdk.projects.get({ projectId, signal })).sources.find(s => s.isDefault);
  if (!source) throw new Error("No default project checkout.");
  const { hostId, path: rootPath } = source;
  function path(relativePath: string) {
    const absolute = experimental_joinHostPath({ rootPath, relativePath });
    if (!absolute) throw new Error(`Invalid project path: ${relativePath}`);
    return absolute;
  }
  async function entries(dir: string) {
    const listing = await bb.sdk.hosts.directory({ hostId, path: path(dir), signal });
    return listing.entries.filter(e => !/[\\/]/.test(e.name) && e.name !== "." && e.name !== "..");
  }
  async function read(relative: string) {
    const file = await bb.sdk.files.read({ hostId, rootPath, path: path(relative), signal });
    if (file.contentEncoding !== "utf8") throw new Error(`Expected UTF-8 in ${relative}`);
    return file.content;
  }

  const files: Record<string, string> = {};
  const skipped: string[] = [];
  const root = path(".scratch");
  const { existence } = await bb.sdk.hosts.pathsExist({ hostId, paths: [root], signal });
  if (!existence[root]) return { files, skipped, labels: "" };
  for (const folder of await entries(".scratch")) {
    if (folder.kind !== "directory") { skipped.push(folder.name); continue; }
    const slug = folder.name;
    for (const item of await entries(`.scratch/${slug}`)) {
      const file = `${slug}/${item.name}`;
      if (item.kind === "file" && ["spec.md", "map.md"].includes(item.name)) {
        files[file] = await read(`.scratch/${file}`);
      } else if (item.kind === "directory" && item.name === "issues") {
        for (const issue of await entries(`.scratch/${file}`)) {
          const key = `${file}/${issue.name}`;
          if (issue.kind !== "file" || ticketNumber(`issues/${issue.name}`) === null) skipped.push(key);
          else files[key] = await read(`.scratch/${key}`);
        }
      } else skipped.push(file);
    }
  }
  const labels = await read("docs/agents/triage-labels.md").catch(error => {
    if (error instanceof experimental_BbHttpError && error.status === 404) return "";
    throw error;
  });
  return { files, skipped, labels };
}
