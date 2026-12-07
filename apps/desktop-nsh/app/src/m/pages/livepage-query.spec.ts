import { describe, expect, test } from "bun:test";
import {
  buildVirtualListItems,
  distinctFilterOptions,
  filterAndSortRows,
  formatLivePageCell,
} from "./livepage-query.ts";

const ROWS = [
  { id: "f1", title: "新结算流程", module: "billing", risk: "high", age_days: 12 },
  { id: "f2", title: "深色模式优化", module: "ui", risk: "low", age_days: 2 },
  { id: "f3", title: "发票导出重试", module: "billing", risk: "medium", age_days: 5 },
  { id: "f4", title: "移动端手势", module: "", risk: "low", age_days: 8 },
];

describe("livepage-query", () => {
  test("extracts sorted distinct non-empty filter options", () => {
    expect(distinctFilterOptions(ROWS, "module")).toEqual(["billing", "ui"]);
    expect(distinctFilterOptions(ROWS, "risk")).toEqual(["high", "low", "medium"]);
  });

  test("filters by search query and facets, and sorts numerically", () => {
    const out = filterAndSortRows({
      rows: ROWS,
      searchFields: ["title", "module"],
      query: "billing",
      filterSpecs: [{ field: "risk", label: "风险", multi: true }],
      activeFilters: { risk: ["high", "medium"] },
      sort: { field: "age_days", dir: "asc" },
    });
    expect(out.map((r) => r.id)).toEqual(["f3", "f1"]);
  });

  test("builds flattened grouped virtual list items preserving group counts", () => {
    const items = buildVirtualListItems({
      rows: ROWS,
      keyField: "id",
      groupBy: "module",
      ungroupedLabel: "未分组",
    });
    expect(items.map((item) => (item.kind === "group" ? `[${item.label}:${item.count}]` : item.row.id))).toEqual([
      "[billing:2]",
      "f1",
      "f3",
      "[ui:1]",
      "f2",
      "[未分组:1]",
      "f4",
    ]);
  });

  test("formats cells including numbers, booleans, nulls, and durations", () => {
    expect(formatLivePageCell(null)).toBe("—");
    expect(formatLivePageCell(true)).toBe("✓");
    expect(formatLivePageCell(125, "duration")).toBe("2m 5s");
    expect(formatLivePageCell(3660, "duration")).toBe("1h 1m");
  });

  test("dates and times read as dates and times, not raw ISO text (ADR 0120 addendum 2)", () => {
    expect(formatLivePageCell("2026-12-01T03:15:00", "datetime")).toBe("2026-12-01 03:15");
    expect(formatLivePageCell("2026-12-01T03:15:00Z", "datetime")).toMatch(/^2026-12-0[12] \d{2}:\d{2}$/);
    expect(formatLivePageCell("2026-12-01T03:15:00", "date")).toBe("2026-12-01");
    expect(formatLivePageCell("2026-12-21", "date")).toBe("2026-12-21");
    expect(formatLivePageCell("2026-12-21", "datetime")).toBe("2026-12-21");
    expect(formatLivePageCell(new Date(2026, 11, 1, 9, 5).getTime(), "datetime")).toBe("2026-12-01 09:05");
    expect(formatLivePageCell("下周三", "date")).toBe("下周三");
    expect(formatLivePageCell("", "datetime")).toBe("");
  });
});

describe("livepage-query ranges and toggles", () => {
  const rows = [
    { id: "a", n: 1, d: "2026-01-05", done: true },
    { id: "b", n: "5", d: "2026-02-10T08:00:00", done: "是" },
    { id: "c", n: 9, d: "2026-03-01", done: false },
    { id: "d", n: null, d: "", done: "no" },
  ];
  test("numeric range is inclusive and drops rows without a number", () => {
    const out = filterAndSortRows({ rows, ranges: { n: { from: 5, to: 9 } } });
    expect(out.map((r) => r.id)).toEqual(["b", "c"]);
    expect(filterAndSortRows({ rows, ranges: { n: { to: 1 } } }).map((r) => r.id)).toEqual(["a"]);
  });
  test("date range compares days, inclusive", () => {
    const out = filterAndSortRows({ rows, ranges: { d: { from: "2026-01-06", to: "2026-03-01" } } });
    expect(out.map((r) => r.id)).toEqual(["b", "c"]);
  });
  test("empty range bounds filter nothing", () => {
    expect(filterAndSortRows({ rows, ranges: { n: {} } })).toHaveLength(4);
  });
  test("toggle filter keeps only truthy rows", () => {
    const out = filterAndSortRows({
      rows,
      filterSpecs: [{ field: "done", label: "完成", as: "toggle" }],
      activeFilters: { done: ["__on"] },
    });
    expect(out.map((r) => r.id)).toEqual(["a", "b"]);
    const off = filterAndSortRows({
      rows,
      filterSpecs: [{ field: "done", label: "完成", as: "toggle" }],
      activeFilters: { done: [] },
    });
    expect(off).toHaveLength(4);
  });
});
