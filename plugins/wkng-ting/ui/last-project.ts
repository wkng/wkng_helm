// The bb project the user last had open, so the Ting page can start there.
// sessionStorage: per window, and it survives a reload of the app.
const KEY = "wkng-ting:last-project";

export function rememberProject(project: string): void {
  sessionStorage.setItem(KEY, project);
}

export function lastProject(): string | null {
  return sessionStorage.getItem(KEY);
}
