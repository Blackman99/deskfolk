/**
 * A `diff` block's lines (ADR 0120, addendum 2): before and after compared line by line (longest
 * common subsequence), written as a unified diff the code colours already know how to draw. Long
 * inputs skip the comparison and show all of before, then all of after.
 */

export type DiffLine = { op: " " | "-" | "+"; text: string };

/** Past this many lines on either side the table would be too big; both sides show whole. */
export const DIFF_MAX_LINES = 600;

export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.replace(/\r\n/g, "\n").split("\n");
  const b = after.replace(/\r\n/g, "\n").split("\n");
  if (a.length > DIFF_MAX_LINES || b.length > DIFF_MAX_LINES) {
    return [...a.map((text) => ({ op: "-" as const, text })), ...b.map((text) => ({ op: "+" as const, text }))];
  }
  // lcs[i][j]: the longest common run of a[i..] and b[j..].
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ op: " ", text: a[i]! });
      i += 1;
      j += 1;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
      out.push({ op: "-", text: a[i]! });
      i += 1;
    } else {
      out.push({ op: "+", text: b[j]! });
      j += 1;
    }
  }
  while (i < a.length) out.push({ op: "-", text: a[i++]! });
  while (j < b.length) out.push({ op: "+", text: b[j++]! });
  return out;
}

/** The lines as a fenced `diff` block for the Markdown renderer (its fence longer than any run of backticks inside). */
export function diffMarkdown(lines: readonly DiffLine[]): string {
  const body = lines.map((l) => `${l.op}${l.text}`).join("\n");
  return fenced(body, "diff");
}

/** `code` in a fence the Markdown renderer colours as `lang`. */
export function fenced(code: string, lang = ""): string {
  const longest = Math.max(2, ...[...code.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${lang.replace(/[^\w+#.-]/g, "")}\n${code}\n${fence}`;
}

/** How many lines went and came. */
export function diffCounts(lines: readonly DiffLine[]): { removed: number; added: number } {
  let removed = 0;
  let added = 0;
  for (const l of lines) {
    if (l.op === "-") removed += 1;
    else if (l.op === "+") added += 1;
  }
  return { removed, added };
}
