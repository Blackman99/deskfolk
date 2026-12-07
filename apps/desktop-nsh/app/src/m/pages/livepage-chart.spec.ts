import { describe, expect, test } from "bun:test";
import {
  barBoxes,
  chartScale,
  clipLabel,
  donutSlices,
  extractChartData,
  linePoints,
  niceScale,
  plotRect,
  sliceAt,
  stackedTotals,
  thinLabelIndexes,
} from "./livepage-chart.ts";

describe("extractChartData", () => {
  test("reads categories as text and y fields as numbers, bad ones as 0", () => {
    const d = extractChartData(
      [
        { day: "周一", done: 4, failed: "1" },
        { day: 2, done: "x", failed: null },
      ],
      "day",
      ["done", "failed", "missing"],
    );
    expect(d.categories).toEqual(["周一", "2"]);
    expect(d.series.map((s) => s.name)).toEqual(["done", "failed", "missing"]);
    expect(d.series[0]!.values).toEqual([4, 0]);
    expect(d.series[1]!.values).toEqual([1, 0]);
    expect(d.series[2]!.values).toEqual([0, 0]);
    expect(d.truncated).toBe(false);
  });
  test("draws at most 60 and says so", () => {
    const rows = Array.from({ length: 75 }, (_, i) => ({ k: `k${i}`, v: i }));
    const d = extractChartData(rows, "k", ["v"]);
    expect(d.categories.length).toBe(60);
    expect(d.series[0]!.values.length).toBe(60);
    expect(d.truncated).toBe(true);
    expect(d.rowCount).toBe(75);
    expect(extractChartData(rows.slice(0, 60), "k", ["v"]).truncated).toBe(false);
  });
  test("empty data", () => {
    const d = extractChartData([], "k", ["v"]);
    expect(d.categories).toEqual([]);
    expect(d.series[0]!.values).toEqual([]);
    expect(chartScale(d, "bar", false).ticks.length).toBeGreaterThanOrEqual(2);
    expect(barBoxes(d, chartScale(d, "bar", false), plotRect(300, 100, { left: 0, right: 0, top: 0, bottom: 0 }), false)).toEqual([]);
    expect(thinLabelIndexes([], 300)).toEqual([]);
  });
});

describe("niceScale", () => {
  test("round ticks, 3 to 5, zero based", () => {
    for (const hi of [1, 3, 7, 9, 10, 37, 99, 100, 123, 4500, 0.7, 0.03]) {
      const s = niceScale(0, hi, true);
      expect(s.ticks.length).toBeGreaterThanOrEqual(3);
      expect(s.ticks.length).toBeLessThanOrEqual(5);
      expect(s.min).toBe(0);
      expect(s.max).toBeGreaterThanOrEqual(hi);
    }
    expect(niceScale(0, 9, true).ticks).toEqual([0, 5, 10]);
    expect(niceScale(0, 100, true).ticks).toEqual([0, 50, 100]);
    expect(niceScale(0, 0, true).ticks).toEqual([0, 0.5, 1]);
  });
  test("negatives and lines", () => {
    const s = niceScale(-3, 8, true);
    expect(s.min).toBeLessThanOrEqual(-3);
    expect(s.max).toBeGreaterThanOrEqual(8);
    const l = niceScale(96, 104, false);
    expect(l.min).toBeGreaterThan(0);
    expect(l.ticks.length).toBeLessThanOrEqual(5);
  });
  test("a single value", () => {
    const s = niceScale(5, 5, true);
    expect(s.min).toBe(0);
    expect(s.max).toBeGreaterThanOrEqual(5);
  });
});

describe("stacking", () => {
  const data = extractChartData(
    [
      { d: "a", x: 4, y: 1 },
      { d: "b", x: 2, y: 3 },
    ],
    "d",
    ["x", "y"],
  );
  test("totals", () => expect(stackedTotals(data.series, 2)).toEqual([5, 5]));
  test("scale covers the stack, boxes sit on top of each other", () => {
    const scale = chartScale(data, "bar", true);
    expect(scale.max).toBeGreaterThanOrEqual(5);
    const rect = plotRect(200, 120, { left: 0, right: 0, top: 10, bottom: 10 });
    const boxes = barBoxes(data, scale, rect, true);
    expect(boxes.length).toBe(4);
    const [x0, y0] = boxes;
    expect(x0!.y + x0!.h).toBeCloseTo(rect.y + rect.h * (1 - 0 / (scale.max - scale.min)), 5);
    expect(y0!.y + y0!.h).toBeCloseTo(x0!.y, 5);
    expect(x0!.x).toBe(y0!.x);
  });
  test("grouped boxes sit side by side and share a baseline", () => {
    const scale = chartScale(data, "bar", false);
    const rect = plotRect(200, 120, { left: 0, right: 0, top: 0, bottom: 0 });
    const boxes = barBoxes(data, scale, rect, false);
    expect(boxes[1]!.x).toBeGreaterThan(boxes[0]!.x + boxes[0]!.w - 0.001);
    expect(boxes[0]!.y + boxes[0]!.h).toBeCloseTo(boxes[1]!.y + boxes[1]!.h, 5);
  });
  test("line points land in band centres", () => {
    const rect = plotRect(200, 100, { left: 0, right: 0, top: 0, bottom: 0 });
    const pts = linePoints(data, chartScale(data, "line", false), rect);
    expect(pts.length).toBe(4);
    expect(pts[0]!.x).toBe(50);
    expect(pts[1]!.x).toBe(150);
  });
});

describe("donut", () => {
  test("percentages add up to 100 and angles cover the circle", () => {
    const { slices, total } = donutSlices([1, 1, 1]);
    expect(total).toBe(3);
    expect(slices.map((s) => s.percent).reduce((a, b) => a + b, 0)).toBe(100);
    expect(slices[0]!.start).toBe(0);
    expect(slices[2]!.end).toBeCloseTo(Math.PI * 2, 8);
    expect(sliceAt(slices, 0.1)).toBe(0);
    expect(sliceAt(slices, Math.PI)).toBe(1);
  });
  test("zero, negative and empty", () => {
    const { slices, total } = donutSlices([3, -2, 0, 1]);
    expect(total).toBe(4);
    expect(slices.map((s) => s.percent)).toEqual([75, 0, 0, 25]);
    const none = donutSlices([0, 0]);
    expect(none.total).toBe(0);
    expect(none.slices.every((s) => s.percent === 0 && s.end === s.start)).toBe(true);
    expect(donutSlices([]).slices).toEqual([]);
  });
});

describe("thinLabelIndexes", () => {
  const labels = Array.from({ length: 30 }, (_, i) => `2025-01-${String(i + 1).padStart(2, "0")}`);
  const shown = (w: number) => thinLabelIndexes(labels, w).length;
  test("fewer labels in narrower plots, none overlapping", () => {
    expect(shown(240)).toBeLessThan(shown(560));
    expect(shown(560)).toBeLessThanOrEqual(shown(1200));
    for (const w of [240, 560, 1200]) {
      const idx = thinLabelIndexes(labels, w);
      expect(idx[0]).toBe(0);
      if (idx.length > 1) expect((idx[1]! - idx[0]!) * (w / labels.length)).toBeGreaterThanOrEqual(70);
    }
  });
  test("short labels in a wide plot all show", () => {
    expect(thinLabelIndexes(["a", "b", "c"], 600)).toEqual([0, 1, 2]);
  });
  test("clipLabel", () => {
    expect(clipLabel("短", 10)).toBe("短");
    expect(clipLabel("0123456789abc", 10)).toBe("012345678…");
  });
});
