// The bb project the user last had open, so the Foreman page can start there.
// sessionStorage: per window, and it survives a reload of the app.
const KEY = "wkng-foreman:last-project";

export function rememberProject(project: string): void {
  sessionStorage.setItem(KEY, project);
}

export function lastProject(): string | null {
  return sessionStorage.getItem(KEY);
}
