import type { SkillRow } from "../rpc";

const shortName = (name: string) => name.split(":").at(-1)!;
const inUse = (s: SkillRow) => s.implement.on || s.review.on;

/** The skills under the names people know them by. Two with the same short name keep the full one. */
export function skillList(rows: SkillRow[]) {
  const count = new Map<string, number>();
  for (const { name } of rows) count.set(shortName(name), (count.get(shortName(name)) ?? 0) + 1);
  return rows.map(s => ({ ...s, label: count.get(shortName(s.name))! > 1 ? s.name : shortName(s.name) }));
}
export type Skill = ReturnType<typeof skillList>[number];

/** The names in the order to show them: what is in use, what is new, then the rest. */
export function skillOrder(skills: Skill[]) {
  const rank = (s: Skill) => inUse(s) ? 0 : s.note === "New" ? 1 : 2;
  return [...skills].sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label)).map(s => s.name);
}

/** Keeps the order from when the page opened, so a row stays put when its switch is flipped. What came later goes last. */
export function inOrder(skills: Skill[], order: string[]) {
  const place = (s: Skill) => order.includes(s.name) ? order.indexOf(s.name) : order.length;
  return [...skills].sort((a, b) => place(a) - place(b));
}

export const usedCount = (skills: Skill[]) => skills.filter(inUse).length;
