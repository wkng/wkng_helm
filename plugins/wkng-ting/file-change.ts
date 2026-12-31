import { z } from "zod";

/** One file of what a ticket changed. The page reads this shape too, so nothing here may need Node. */
export const fileChange = z.object({
  path: z.string(),
  previousPath: z.string().nullable(),
  changeKind: z.enum(["added", "modified", "deleted", "renamed", "copied", "type_changed"]),
  additions: z.number(),
  deletions: z.number(),
  binary: z.boolean(),
  /** Changes when the file's content does, so a Viewed mark lapses. */
  revision: z.string(),
  /** One patch per run that touched the file, oldest first; two for a run that made it a link. Null when it is too large to show. */
  patches: z.array(z.string()).nullable(),
});
export type FileChange = z.infer<typeof fileChange>;
