import { expect, test } from "bun:test";
import {
  computeDropSlot,
  isInsideListBounds,
  isNoOpReorder,
  listScrollStep,
  type ListRect,
  type VerticalSlot,
} from "./sidebar-reorder-math.ts";

test("computeDropSlot picks gap before/after each slot based on vertical midpoint", () => {
  const slots: VerticalSlot[] = [
    { index: 0, key: "a", top: 100, bottom: 140 },
    { index: 1, key: "b", top: 140, bottom: 180 },
    { index: 2, key: "c", top: 180, bottom: 220 },
  ];
  expect(computeDropSlot([], 120)).toBeNull();
  expect(computeDropSlot(slots, 90)).toEqual({ insertIndex: 0, indicatorY: 100 });
  expect(computeDropSlot(slots, 119)).toEqual({ insertIndex: 0, indicatorY: 100 });
  expect(computeDropSlot(slots, 121)).toEqual({ insertIndex: 1, indicatorY: 140 });
  expect(computeDropSlot(slots, 159)).toEqual({ insertIndex: 1, indicatorY: 140 });
  expect(computeDropSlot(slots, 161)).toEqual({ insertIndex: 2, indicatorY: 180 });
  expect(computeDropSlot(slots, 199)).toEqual({ insertIndex: 2, indicatorY: 180 });
  expect(computeDropSlot(slots, 201)).toEqual({ insertIndex: 3, indicatorY: 220 });
  expect(computeDropSlot(slots, 500)).toEqual({ insertIndex: 3, indicatorY: 220 });
});

test("computeDropSlot handles virtualized slice indices and tall directory blocks", () => {
  const dirBlocks: VerticalSlot[] = [
    { index: 3, key: "/w/d", top: 100, bottom: 220 }, // mid 160
    { index: 4, key: "/w/e", top: 220, bottom: 250 }, // mid 235
  ];
  expect(computeDropSlot(dirBlocks, 150)).toEqual({ insertIndex: 3, indicatorY: 100 });
  expect(computeDropSlot(dirBlocks, 170)).toEqual({ insertIndex: 4, indicatorY: 220 });
  expect(computeDropSlot(dirBlocks, 240)).toEqual({ insertIndex: 5, indicatorY: 250 });
});

test("isNoOpReorder flags dropping back before or immediately after the same item", () => {
  expect(isNoOpReorder(1, 1)).toBe(true);
  expect(isNoOpReorder(1, 2)).toBe(true);
  expect(isNoOpReorder(1, 0)).toBe(false);
  expect(isNoOpReorder(1, 3)).toBe(false);
  expect(isNoOpReorder(-1, 0)).toBe(true);
  expect(isNoOpReorder(0, null)).toBe(true);
});

test("isInsideListBounds switches to workbench cleanly across the right seam", () => {
  const rect: ListRect = { x: 0, y: 100, width: 280, height: 600 };
  // With workbench handoff: tight 8px slack on the right edge.
  expect(isInsideListBounds(140, rect, true)).toBe(true);
  expect(isInsideListBounds(288, rect, true)).toBe(true);
  expect(isInsideListBounds(289, rect, true)).toBe(false);
  // Without workbench handoff (directory drags / no workbench): wider 64px slack.
  expect(isInsideListBounds(320, rect, false)).toBe(true);
  expect(isInsideListBounds(360, rect, false)).toBe(false);
});

test("listScrollStep scrolls up near top, down near bottom, and stops at scroll bounds", () => {
  const rect: ListRect = { x: 0, y: 100, width: 280, height: 400 };
  expect(listScrollStep(rect, 110, 0, 500)).toBe(0); // already at top
  expect(listScrollStep(rect, 110, 100, 500)).toBeLessThan(0); // scrolls up
  expect(listScrollStep(rect, 300, 100, 500)).toBe(0); // middle
  expect(listScrollStep(rect, 490, 100, 500)).toBeGreaterThan(0); // scrolls down
  expect(listScrollStep(rect, 490, 500, 500)).toBe(0); // already at bottom
});
