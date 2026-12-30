const CONTEXT = 3;

/** What changed between two texts, as the hunks of a unified diff by line. Empty when nothing did. */
export function textPatch(before: string, after: string) {
  const a = before.split("\n"), b = after.split("\n");
  // Longest common subsequence: `common[i][j]` counts the lines a[i..] and b[j..] share in order.
  const common = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      common[i]![j] = a[i] === b[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
  /** `a`, `b`: the line numbers this row starts from on each side. */
  const rows: { text: string; a: number; b: number }[] = [];
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    const at = { a: i, b: j };
    if (i < a.length && j < b.length && a[i] === b[j]) { rows.push({ text: ` ${a[i++]}`, ...at }); j++; }
    else if (i < a.length && (j === b.length || common[i + 1]![j]! >= common[i]![j + 1]!)) rows.push({ text: `-${a[i++]}`, ...at });
    else rows.push({ text: `+${b[j++]}`, ...at });
  }
  const near = rows.map((_, n) => rows.slice(Math.max(0, n - CONTEXT), n + CONTEXT + 1).some(r => r.text[0] !== " "));
  let patch = "";
  for (let start = 0; start < rows.length; start++) {
    if (!near[start]) continue;
    let end = start;
    while (end < rows.length && near[end]) end++;
    const hunk = rows.slice(start, end);
    const size = (other: string) => hunk.filter(r => r.text[0] !== other).length;
    patch += `@@ -${hunk[0]!.a + 1},${size("+")} +${hunk[0]!.b + 1},${size("-")} @@\n${hunk.map(r => `${r.text}\n`).join("")}`;
    start = end;
  }
  return patch;
}
