declare const projectIdBrand: unique symbol;
declare const threadIdBrand: unique symbol;

export type ProjectId = string & { readonly [projectIdBrand]: "project" };
export type ThreadId = string & { readonly [threadIdBrand]: "thread" };

export const asProjectId = (value: string) => value as ProjectId;
export const asThreadId = (value: string) => value as ThreadId;
