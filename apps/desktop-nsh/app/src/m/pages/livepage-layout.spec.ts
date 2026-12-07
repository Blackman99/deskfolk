import { describe, expect, test } from "bun:test";
import type { LivePageNode, LivePageTableColumn } from "@real-bot/protocol";
import {
  balancedPerLine,
  blockStateKeys,
  chunk,
  columnMinWidth,
  GRID_CELL_MIN,
  gridColumns,
  linkedHeight,
  LIST_MIN_HEIGHT,
  LP_SPACE,
  pageArrangement,
  pageBlockWidth,
  planTableColumns,
  rowPerLine,
  sectionInnerWidth,
  shareWidth,
  SPLIT_DETAIL_MIN,
  splitWidths,
} from "./livepage-layout.ts";

/** Every width a pane can have, 240 to 2000 in steps of 20. */
const WIDTHS = Array.from({ length: (2000 - 240) / 20 + 1 }, (_, i) => 240 + i * 20);

const col = (field: string, as?: LivePageTableColumn["as"], priority?: "low"): LivePageTableColumn => ({
  field,
  title: field,
  ...(as ? { as } : {}),
  ...(priority ? { priority } : {}),
});

/** Twelve columns like an inspection ledger's. */
const LEDGER: LivePageTableColumn[] = [
  col("name"),
  col("site"),
  col("status", "badge"),
  col("owner"),
  col("score", "number"),
  col("due", "date"),
  col("checked_at", "datetime"),
  col("duration", "duration"),
  col("doc", "path"),
  col("link", "url"),
  col("ref", "code"),
  col("note", "text", "low"),
];

describe("table columns at every width", () => {
  for (const [name, columns] of [
    ["ledger (12)", LEDGER],
    ["feature audit (4)", [col("title"), col("risk", "badge"), col("status", "badge"), col("age", "number")]],
    ["two columns", [col("key"), col("value")]],
    ["one column", [col("only")]],
  ] as const) {
    test(`${name}: what is shown fits, the first column stays, nothing is lost`, () => {
      for (const width of WIDTHS) {
        for (const selectMany of [false, true]) {
          const plan = planTableColumns(width, columns, { selectMany });
          const room = width - 2 * LP_SPACE.rowPad - (selectMany ? LP_SPACE.checkbox : 0);
          expect(plan.visible[0]).toBe(0);
          expect([...plan.visible, ...plan.folded].sort((a, b) => a - b)).toEqual(columns.map((_, i) => i));
          if (plan.mode === "table" && plan.visible.length > 1) {
            const need =
              plan.visible.reduce((s, i) => s + columnMinWidth(columns[i]!, i), 0) + LP_SPACE.cellGap * (plan.visible.length - 1);
            expect(need).toBeLessThanOrEqual(room);
          }
          if (plan.mode === "table") expect(plan.visible.length).toBeGreaterThanOrEqual(Math.min(3, columns.length));
        }
      }
    });
  }

  test("a wider table never shows fewer columns", () => {
    let last = 0;
    for (const width of WIDTHS) {
      const shown = planTableColumns(width, LEDGER).visible.length;
      expect(shown).toBeGreaterThanOrEqual(last);
      last = shown;
    }
  });

  test("low priority columns fold first; then the last declared", () => {
    // Room for exactly the first three columns plus a little.
    const width = 2 * LP_SPACE.rowPad + columnMinWidth(LEDGER[0]!, 0) + 120 + 84 + 2 * LP_SPACE.cellGap + 10;
    const plan = planTableColumns(width, LEDGER);
    expect(plan.visible).toEqual([0, 1, 2]);
    expect(plan.folded).toContain(11);
    const wide = planTableColumns(2000, LEDGER);
    expect(wide.folded).toEqual([]);
    const almost = planTableColumns(wide.visible.reduce((s, i) => s + columnMinWidth(LEDGER[i]!, i), 0) + 11 * 8 + 24 - 1, LEDGER);
    expect(almost.folded).toEqual([11]);
  });

  test("a 12-column table at 700 keeps a readable table rather than cards", () => {
    const plan = planTableColumns(700 - 2 * LP_SPACE.pagePad, LEDGER);
    expect(plan.mode).toBe("table");
    expect(plan.visible.length).toBeGreaterThanOrEqual(3);
    expect(plan.folded.length).toBeGreaterThan(0);
  });

  test("narrow phones get cards", () => {
    expect(planTableColumns(360 - 2 * LP_SPACE.pagePad, LEDGER).mode).toBe("cards");
    expect(planTableColumns(200, [col("key"), col("value")]).mode).toBe("cards");
    expect(planTableColumns(200, [col("only")]).mode).toBe("table");
  });
});

describe("grids and rows", () => {
  test("a grid never exceeds its declared columns and keeps cells at least the minimum wide", () => {
    for (const width of WIDTHS) {
      for (const declared of [2, 3, 4]) {
        const cols = gridColumns(width, declared);
        expect(cols).toBeGreaterThanOrEqual(1);
        expect(cols).toBeLessThanOrEqual(declared);
        if (cols > 1) expect(shareWidth(width, cols)).toBeGreaterThanOrEqual(GRID_CELL_MIN);
      }
    }
  });

  test("a row's lines are balanced: no line differs from another by more than one", () => {
    const metrics: LivePageNode[] = Array.from({ length: 6 }, (_, i) => ({ type: "metric", label: `m${i}`, value: i }));
    for (const width of WIDTHS) {
      const per = rowPerLine(width, metrics);
      const lines = chunk(metrics, per).map((l) => l.length);
      expect(Math.max(...lines) - Math.min(...lines)).toBeLessThanOrEqual(1);
      if (per > 1) expect(shareWidth(width, per)).toBeGreaterThanOrEqual(150);
    }
    expect(balancedPerLine(6, 5)).toBe(3);
    expect(balancedPerLine(7, 4)).toBe(4);
    expect(balancedPerLine(3, 10)).toBe(3);
  });

  test("six metrics in a row: one line when wide, two even lines at 900, one per line on a phone", () => {
    const metrics: LivePageNode[] = Array.from({ length: 6 }, (_, i) => ({ type: "metric", label: `m${i}`, value: i }));
    expect(rowPerLine(1100, metrics)).toBe(6);
    expect(rowPerLine(868, metrics)).toBe(3);
    expect(rowPerLine(328, metrics)).toBe(2);
    expect(rowPerLine(200, metrics)).toBe(1);
  });

  test("a dragged detail stays between its minimum and 560, and the list keeps 320", () => {
    expect(splitWidths(1200, 1000).detail).toBe(560);
    expect(splitWidths(1200, 100).detail).toBe(SPLIT_DETAIL_MIN);
    for (const width of WIDTHS) {
      for (const wanted of [null, 0, 300, 2000]) {
        const s = splitWidths(width, wanted);
        if (s.sideBySide) {
          expect(s.list).toBeGreaterThanOrEqual(320);
          expect(s.detail).toBeLessThanOrEqual(560);
          expect(s.detail).toBeGreaterThanOrEqual(SPLIT_DETAIL_MIN);
        }
      }
    }
  });

  test("a section drops its frame below 320; a split goes side by side only with room for its detail", () => {
    expect(sectionInnerWidth(300)).toBe(300);
    expect(sectionInnerWidth(600)).toBe(600 - 26);
    for (const width of WIDTHS) {
      const s = splitWidths(width);
      if (s.sideBySide) expect(s.detail).toBeGreaterThanOrEqual(SPLIT_DETAIL_MIN);
      else expect(s.list).toBe(width);
    }
  });
});

describe("page arrangement and heights", () => {
  const table = { type: "table", id: "t", data: "d", columns: [col("a")] } as const;
  test("fill when the body is one table, list or split under light blocks", () => {
    expect(pageArrangement(table)).toEqual({ mode: "fill", main: -1, wide: true });
    expect(
      pageArrangement({
        type: "stack",
        children: [
          { type: "text", markdown: "x" },
          { type: "row", children: [{ type: "metric", label: "a", value: 1 }] },
          table,
        ],
      }),
    ).toEqual({ mode: "fill", main: 2, wide: true });
    const list = { type: "list", id: "l", data: "d", title: "t" } as const;
    expect(pageArrangement({ type: "split", list, detail: { type: "text", markdown: "" } })).toEqual({ mode: "fill", main: -1, wide: false });
  });

  test("document when there is more than one heavy block or the table is not last", () => {
    expect(pageArrangement({ type: "stack", children: [table, { type: "text", markdown: "x" }] }).mode).toBe("document");
    expect(
      pageArrangement({ type: "stack", children: [{ type: "section", title: "s", children: [] }, table] }).mode,
    ).toBe("document");
  });

  test("short lists grow naturally; long ones fill the room or follow the window", () => {
    expect(linkedHeight({ items: 20, viewport: 900, fillRoom: 700 })).toBeNull();
    expect(linkedHeight({ items: 200, viewport: 900, fillRoom: 700 })).toBe(700);
    expect(linkedHeight({ items: 200, viewport: 900, fillRoom: 100 })).toBe(LIST_MIN_HEIGHT);
    expect(linkedHeight({ items: 200, viewport: 900, fillRoom: null })).toBe(804);
  });

  test("a document page caps its blocks at 1120; only a fill page with a table uses the whole width", () => {
    expect(pageBlockWidth(2000, { mode: "document", wide: false })).toBe(1120);
    expect(pageBlockWidth(2000, { mode: "fill", wide: true })).toBe(2000 - 32);
    expect(pageBlockWidth(2000, { mode: "fill", wide: false })).toBe(1120);
    expect(pageBlockWidth(360, { mode: "document", wide: false })).toBe(328);
  });
});

describe("block state keys", () => {
  test("a section keeps its key when moved; same titles count up; ids win", () => {
    const a: LivePageNode = { type: "section", title: "配置", children: [] };
    const b: LivePageNode = { type: "section", title: "提交", children: [] };
    const before = blockStateKeys({ type: "stack", children: [a, b] });
    const a2: LivePageNode = { type: "section", title: "配置", children: [] };
    const b2: LivePageNode = { type: "section", title: "提交", children: [] };
    const after = blockStateKeys({ type: "stack", children: [b2, { type: "text", markdown: "new" }, a2] });
    expect(after.get(a2)).toBe(before.get(a));
    expect(after.get(b2)).toBe(before.get(b));

    const twins: LivePageNode[] = [
      { type: "section", title: "同名", children: [] },
      { type: "section", title: "同名", children: [] },
      { type: "section", id: "mine", title: "同名", children: [] },
    ];
    const keys = blockStateKeys({ type: "stack", children: twins });
    expect(new Set(twins.map((t) => keys.get(t))).size).toBe(3);
    expect(keys.get(twins[2]!)).toBe("id:mine");
  });

  test("tabs inside tabs and a split's detail get keys too", () => {
    const inner: LivePageNode = { type: "tabs", tabs: [{ title: "x", child: { type: "text", markdown: "" } }] };
    const inDetail: LivePageNode = { type: "section", title: "d", children: [] };
    const keys = blockStateKeys({
      type: "tabs",
      tabs: [
        { title: "a", child: inner },
        {
          title: "b",
          child: { type: "split", list: { type: "list", id: "l", data: "d", title: "t" }, detail: inDetail },
        },
      ],
    });
    expect(keys.has(inner)).toBe(true);
    expect(keys.has(inDetail)).toBe(true);
  });
});
