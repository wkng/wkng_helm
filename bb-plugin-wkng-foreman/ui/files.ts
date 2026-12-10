// How the Code tab sorts a change's files (Paper design "B4 · Code review").

export type Kind = "source" | "tests" | "generated";

const TESTS = /(^|\/)(__tests__|tests?|e2e)\/|\.(test|spec)\.[^/]+$/;
const GENERATED =
  /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|go\.sum)$|(^|\/)(dist|build|generated|__snapshots__)\/|\.(snap|min\.js|min\.css|map)$/;

export function kindOf(path: string): Kind {
  if (GENERATED.test(path)) return "generated";
  if (TESTS.test(path)) return "tests";
  return "source";
}

export const dirOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);
export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export type Folder<F> = { dir: string; files: F[] };
export type Section<F> = { kind: Kind; count: number; folders: Folder<F>[] };

/** Files split into Source, Tests and Generated, each grouped by folder, folders and files sorted. Empty sections drop out. */
export function sections<F extends { path: string }>(files: readonly F[]): Section<F>[] {
  const order: Kind[] = ["source", "tests", "generated"];
  return order
    .map((kind) => {
      const mine = files.filter((f) => kindOf(f.path) === kind);
      const byDir = new Map<string, F[]>();
      for (const f of mine) byDir.set(dirOf(f.path), [...(byDir.get(dirOf(f.path)) ?? []), f]);
      const folders = [...byDir]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([dir, fs]) => ({ dir, files: fs.sort((a, b) => a.path.localeCompare(b.path)) }));
      return { kind, count: mine.length, folders };
    })
    .filter((s) => s.count > 0);
}
