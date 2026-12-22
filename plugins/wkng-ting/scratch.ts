import { createHash } from "node:crypto";
import { createBacklog, type Database } from "./backlog.ts";
import { parseDoc, parseTriageLabels, ticketNumber } from "./local-board.ts";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function importScratch(db: Database & { exec(sql: string): unknown }, project: string,
  files: Record<string, string>, apply?: string, labels = "") {
  const store = createBacklog(db);
  const roles = parseTriageLabels(labels);
  const entries = Object.entries(files).sort(([a], [b]) => a.localeCompare(b));
  const digest = hash([project, entries, labels]);
  if (apply !== undefined && apply !== digest) throw new Error("Preview changed. Run import-scratch again before applying.");
  const lines: string[] = [];
  const slugs = new Set(entries.map(([path]) => path.split("/")[0]));
  if (apply) db.exec("BEGIN IMMEDIATE");
  try {
    for (const slug of slugs) {
      const group = entries.filter(([path]) => path.startsWith(slug + "/"));
      const fingerprint = hash(group);
      const previous = db.prepare("SELECT spec,fingerprint FROM scratch_imports WHERE project=? AND slug=?").get(project, slug) as
        { spec: number; fingerprint: string } | undefined;
      if (previous) {
        lines.push(`Skip ${slug} → S-${previous.spec}${previous.fingerprint === fingerprint ? "" : " (source changed, compare manually)"}`);
        continue;
      }
      const body = files[slug + "/spec.md"] ?? files[slug + "/map.md"] ?? "";
      const title = parseDoc(body).title || slug;
      const tickets = group.flatMap(([path, text]) => {
        const n = ticketNumber(path.slice(slug.length + 1));
        if (n === null) return [];
        const doc = parseDoc(text);
        const role = roles.get(doc.status ?? "") ?? doc.status;
        const status = role === "resolved" || role === "wontfix" || role === "done" ? "done"
          : role === "ready-for-agent" ? "ready" : "todo";
        return [{ n, title: doc.title || path.split("/").pop()!, body: text, status, blockers: doc.blockedBy } as const];
      });
      const numbers = new Set(tickets.map(t => t.n));
      if (numbers.size !== tickets.length) throw new Error(`Duplicate ticket number in ${slug}. Resolve it before import.`);
      lines.push(`${slug} · ${title} · ${tickets.length} tickets`);
      const spec = apply && store.saveSpec({ title, body, planningProject: project });
      const ids = new Map<number, number>();
      for (const t of tickets) {
        const manual = t.blockers.length > 1 || t.blockers.some(n => !numbers.has(n));
        const status = manual && t.status !== "done" ? "todo" : t.status;
        lines.push(`  ${t.n} · ${t.title} · ${status}${manual ? " (review blockers manually)" : ""}`);
        if (spec) {
          const saved = store.saveTicket({ spec: spec.id, title: t.title, body: t.body, project, status });
          ids.set(t.n, saved.id);
        }
      }
      if (spec) {
        for (const t of tickets) {
          const after = ids.get(t.blockers[0]);
          if (t.blockers.length === 1 && after) store.saveTicket({ ...store.ticket(ids.get(t.n)!), after });
        }
        db.prepare("INSERT INTO scratch_imports(project,slug,fingerprint,spec) VALUES(?,?,?,?) RETURNING spec")
          .get(project, slug, fingerprint, spec.id);
        lines.push(`Imported S-${spec.id} · ${[...ids].map(([n, id]) => `${n} → T-${id}`).join(", ")}`);
      }
    }
    if (apply) db.exec("COMMIT");
  } catch (error) {
    if (apply) db.exec("ROLLBACK");
    throw error;
  }
  return { digest, summary: lines.join("\n") || "No scratch specs or tickets found." };
}
