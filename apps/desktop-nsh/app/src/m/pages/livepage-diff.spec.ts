import { describe, expect, test } from "bun:test";
import { DIFF_MAX_LINES, diffCounts, diffLines, diffMarkdown, fenced } from "./livepage-diff.ts";

describe("livepage-diff", () => {
  test("keeps common lines and marks what went and came", () => {
    const lines = diffLines("a\nb\nc", "a\nB\nc\nd");
    expect(lines.map((l) => `${l.op}${l.text}`)).toEqual([" a", "-b", "+B", " c", "+d"]);
    expect(diffCounts(lines)).toEqual({ removed: 1, added: 2 });
  });

  test("identical text is all context; empty sides work", () => {
    expect(diffLines("x\ny", "x\ny").every((l) => l.op === " ")).toBe(true);
    expect(diffLines("", "new").map((l) => l.op)).toEqual(["-", "+"]);
  });

  test("too long: both sides whole", () => {
    const big = Array.from({ length: DIFF_MAX_LINES + 1 }, (_, i) => `l${i}`).join("\n");
    const lines = diffLines(big, "x");
    expect(lines.filter((l) => l.op === "-")).toHaveLength(DIFF_MAX_LINES + 1);
    expect(lines.at(-1)).toEqual({ op: "+", text: "x" });
  });

  test("fences outlast backticks inside and clean the language", () => {
    expect(fenced("a ``` b", "ts")).toBe("````ts\na ``` b\n````");
    expect(fenced("x", "js; rm")).toBe("```jsrm\nx\n```");
    expect(diffMarkdown([{ op: "+", text: "y" }])).toBe("```diff\n+y\n```");
  });
});
