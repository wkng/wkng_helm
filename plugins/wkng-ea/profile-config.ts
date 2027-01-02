import { z } from "zod";

export const selectionSchema = z.object({
  providerId: z.string().min(1).max(200),
  model: z.string().min(1).max(200),
  reasoningLevel: z.string().min(1).max(100),
}).strict();
export type Selection = z.infer<typeof selectionSchema>;

export const profileIds = ["ea", "planner", "ui", "motion", "builder", "reviewer"] as const;
export const profileIdSchema = z.enum(profileIds);
export type ProfileId = z.infer<typeof profileIdSchema>;

export const profiles = [
  { id: "ea", label: "EA", description: "The project executive assistant and its conversation." },
  { id: "planner", label: "Planner", description: "Plans specs and splits work into tickets." },
  { id: "ui", label: "UI", description: "Designs and reviews interface changes." },
  { id: "motion", label: "Motion", description: "Designs and reviews motion and interaction." },
  { id: "builder", label: "Builder", description: "Implements approved work in an isolated worktree." },
  { id: "reviewer", label: "Reviewer", description: "Checks work independently before it ships." },
] as const satisfies readonly { id: ProfileId; label: string; description: string }[];

export const profileSkillsSchema = z.array(z.string().min(1).max(200)).max(50).refine(
  (names) => new Set(names).size === names.length,
  "Choose each skill once.",
);

const effortView = z.object({ id: z.string(), label: z.string(), description: z.string().nullable() }).strict();
const modelView = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string(),
  isDefault: z.boolean(),
  reasoningDiscovery: z.enum(["known", "unknown"]),
  defaultEffort: z.string(),
  efforts: z.array(effortView),
}).strict();
const providerView = z.object({
  id: z.string(),
  name: z.string(),
  available: z.boolean(),
  permissionModes: z.array(z.string()),
  modelsError: z.string().nullable(),
  models: z.array(modelView),
}).strict();
const skillView = z.object({
  name: z.string(),
  description: z.string().nullable(),
  providers: z.array(z.string()),
  userOnly: z.boolean(),
}).strict();
const skillIssueView = z.object({ skill: z.string(), reason: z.string() }).strict();
const profileView = z.object({
  id: profileIdSchema,
  label: z.string(),
  description: z.string(),
  source: z.enum(["project", "override", "none"]),
  inherited: z.boolean(),
  selection: selectionSchema.nullable(),
  skills: z.array(z.string()),
  skillIssues: z.array(skillIssueView),
}).strict();
export type ProfileView = z.infer<typeof profileView>;

const sessionView = z.object({
  threadId: z.string(),
  profile: profileIdSchema,
  selection: selectionSchema,
  skills: z.array(z.string()),
  capturedAt: z.string(),
}).strict();

export const configView = z.object({
  project: z.object({ id: z.string(), name: z.string() }).strict(),
  projectProvider: selectionSchema.nullable(),
  providers: z.array(providerView),
  skills: z.array(skillView),
  profiles: z.array(profileView),
  ea: z.object({
    threadId: z.string().nullable(),
    status: z.enum(["unbound", "starting", "bound", "missing", "archived"]),
    providerId: z.string().nullable(),
    active: sessionView.nullable(),
  }).strict(),
}).strict();
export type ConfigView = z.infer<typeof configView>;

export const configTag = (project: string) => `ea-config:${project}`;
