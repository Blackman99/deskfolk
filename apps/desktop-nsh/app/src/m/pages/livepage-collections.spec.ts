import { describe, expect, test } from "bun:test";
import type { LivePageRow } from "@real-bot/protocol";
import {
  agendaOf,
  boardColumns,
  buildTree,
  defaultMonth,
  defaultOpenKeys,
  flattenTree,
  monthGrid,
  rowDay,
  rowsByDay,
  stepMonth,
  weekdayOf,
} from "./livepage-collections.ts";

const r = (o: LivePageRow): LivePageRow => o;

describe("boardColumns", () => {
  test("explicit order first, then appearance, empty to other", () => {
    const rows = [r({ id: "1", s: "done" }), r({ id: "2", s: "x" }), r({ id: "3", s: "" }), r({ id: "4", s: "todo" }), r({ id: "5", s: null })];
    const cols = boardColumns(rows, "s", ["todo", "doing"]);
    expect(cols.map((c) => c.name)).toEqual(["todo", "doing", "done", "x", ""]);
    expect(cols.map((c) => c.count)).toEqual([1, 0, 1, 1, 2]);
    expect(cols[4]!.other).toBe(true);
  });
  test("empty data", () => {
    expect(boardColumns([], "s")).toEqual([]);
    expect(boardColumns([], "s", ["a"]).map((c) => c.count)).toEqual([0]);
  });
});

describe("calendar", () => {
  test("rowDay", () => {
    expect(rowDay("2026-03-05")).toBe("2026-03-05");
    expect(rowDay("2026-02-30")).toBeNull();
    expect(rowDay("")).toBeNull();
    expect(rowDay("hello")).toBeNull();
    expect(rowDay(null)).toBeNull();
    const local = new Date(2026, 2, 5, 23, 30);
    expect(rowDay(local.toISOString())).toBe("2026-03-05");
    expect(rowDay("2026-03-05T10:00:00")).toBe("2026-03-05");
  });
  test("grid starts Monday, 42 cells", () => {
    const g = monthGrid("2026-03"); // 1 March 2026 is a Sunday
    expect(g.length).toBe(42);
    expect(g[0]!.iso).toBe("2026-02-23");
    expect(g[6]!.iso).toBe("2026-03-01");
    expect(g[6]!.inMonth).toBe(true);
    expect(g[5]!.inMonth).toBe(false);
    expect(g.filter((c) => c.inMonth).length).toBe(31);
  });
  test("grid when the 1st is a Monday and leap February", () => {
    const g = monthGrid("2026-06"); // Monday
    expect(g[0]!.iso).toBe("2026-06-01");
    expect(monthGrid("2028-02").filter((c) => c.inMonth).length).toBe(29);
  });
  test("stepMonth wraps years", () => {
    expect(stepMonth("2026-12", 1)).toBe("2027-01");
    expect(stepMonth("2026-01", -1)).toBe("2025-12");
    expect(stepMonth("2026-01", -13)).toBe("2024-12");
  });
  test("weekday", () => {
    expect(weekdayOf("2026-03-01")).toBe(6);
    expect(weekdayOf("2026-06-01")).toBe(0);
  });
  test("by day, default month, agenda", () => {
    const rows = [r({ d: "2026-01-10" }), r({ d: "2026-02-20" }), r({ d: "2026-02-03" }), r({ d: "bad" })];
    const by = rowsByDay(rows, "d");
    expect(by.size).toBe(3);
    expect(defaultMonth(rows, "d", "2026-02-10")).toBe("2026-02");
    expect(defaultMonth(rows, "d", "2026-12-31")).toBe("2026-02");
    expect(defaultMonth([], "d", "2026-12-31")).toBe("2026-12");
    expect(agendaOf(by, "2026-02").map((a) => a.iso)).toEqual(["2026-02-03", "2026-02-20"]);
  });
});

describe("tree", () => {
  const flat = (rows: LivePageRow[], open: string[]) =>
    flattenTree(buildTree(rows, "p"), new Set(open)).map((x) => `${x.depth}:${x.key}`);
  test("builds, orphans to top, row order", () => {
    const rows = [r({ id: "a", p: null }), r({ id: "c", p: "a" }), r({ id: "b", p: "a" }), r({ id: "o", p: "missing" })];
    const forest = buildTree(rows, "p");
    expect(forest.map((n) => n.key)).toEqual(["a", "o"]);
    expect(forest[0]!.children.map((n) => n.key)).toEqual(["c", "b"]);
    expect(defaultOpenKeys(forest)).toEqual(["a"]);
    expect(flat(rows, [])).toEqual(["0:a", "0:o"]);
    expect(flat(rows, ["a"])).toEqual(["0:a", "1:c", "1:b", "0:o"]);
  });
  test("cycles and self parent are broken", () => {
    const rows = [r({ id: "a", p: "b" }), r({ id: "b", p: "a" }), r({ id: "s", p: "s" }), r({ id: "c", p: "b" })];
    const forest = buildTree(rows, "p");
    const all = flattenTree(forest, new Set(["a", "b", "s", "c"]));
    expect(all.map((x) => x.key).sort()).toEqual(["a", "b", "c", "s"]);
    expect(forest.length).toBeGreaterThan(0);
  });
  test("empty and duplicates", () => {
    expect(buildTree([], "p")).toEqual([]);
    expect(buildTree([r({ id: "a", p: "" }), r({ id: "a", p: "" })], "p").length).toBe(1);
  });
});
