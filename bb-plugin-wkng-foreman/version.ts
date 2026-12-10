import pkg from "./package.json" with { type: "json" };

export function versionLine(): string {
  return `wkng-foreman ${pkg.version}`;
}
