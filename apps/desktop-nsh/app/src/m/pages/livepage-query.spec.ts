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
});
