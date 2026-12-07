import { beforeEach, describe, expect, test } from "bun:test";
import {
  clampSidebarSplitRatio,
  loadSidebarSplitRatio,
  ratioFromBotsPaneHeight,
  resolveBotsPaneHeight,
  saveSidebarSplitRatio,
  SIDEBAR_SPLIT_DEFAULT,
  SIDEBAR_SPLIT_MAX_RATIO,
  SIDEBAR_SPLIT_MIN_PX,
  SIDEBAR_SPLIT_MIN_RATIO,
  SIDEBAR_SPLIT_STORAGE_KEY,
} from "./sidebar-split.ts";

describe("sidebar-split", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test("defaults to 0.5 and ignores invalid stored values", () => {
    expect(loadSidebarSplitRatio()).toBe(SIDEBAR_SPLIT_DEFAULT);
    localStorage.setItem(SIDEBAR_SPLIT_STORAGE_KEY, "not-a-number");
    expect(loadSidebarSplitRatio()).toBe(SIDEBAR_SPLIT_DEFAULT);
  });

  test("clamps and persists split ratio", () => {
    expect(clampSidebarSplitRatio(0.01)).toBe(SIDEBAR_SPLIT_MIN_RATIO);
    expect(clampSidebarSplitRatio(0.99)).toBe(SIDEBAR_SPLIT_MAX_RATIO);
    expect(clampSidebarSplitRatio(Number.NaN)).toBe(SIDEBAR_SPLIT_DEFAULT);

    saveSidebarSplitRatio(0.35);
    expect(loadSidebarSplitRatio()).toBeCloseTo(0.35, 4);
    saveSidebarSplitRatio(0.95);
    expect(loadSidebarSplitRatio()).toBe(SIDEBAR_SPLIT_MAX_RATIO);
  });

  test("resolves pixel heights respecting minimum pane size and ratio bounds", () => {
    // 761 container -> 760 available (after 1px splitter)
    expect(resolveBotsPaneHeight(0.5, 761)).toBe(380);
    expect(resolveBotsPaneHeight(0.25, 761)).toBe(190);
    // Extreme ratios stay within 12%..88%
    expect(resolveBotsPaneHeight(0.01, 761)).toBe(Math.round(760 * SIDEBAR_SPLIT_MIN_RATIO));
    expect(resolveBotsPaneHeight(0.99, 761)).toBe(Math.round(760 * SIDEBAR_SPLIT_MAX_RATIO));

    // Short container enforces pixel minimum for both panes
    expect(resolveBotsPaneHeight(0.9, 201)).toBe(200 - SIDEBAR_SPLIT_MIN_PX);
    expect(resolveBotsPaneHeight(0.1, 201)).toBe(SIDEBAR_SPLIT_MIN_PX);

    // Tiny container splits evenly without overflowing
    expect(resolveBotsPaneHeight(0.8, 121)).toBe(60);
    expect(resolveBotsPaneHeight(0.5, 0)).toBe(0);
  });

  test("converts dragged pixel height back to clamped ratio", () => {
    expect(ratioFromBotsPaneHeight(190, 761)).toBeCloseTo(0.25, 4);
    expect(ratioFromBotsPaneHeight(1000, 761)).toBeCloseTo(SIDEBAR_SPLIT_MAX_RATIO, 2);
    expect(ratioFromBotsPaneHeight(-50, 761)).toBeCloseTo(SIDEBAR_SPLIT_MIN_RATIO, 2);
    expect(ratioFromBotsPaneHeight(100, 0)).toBe(SIDEBAR_SPLIT_DEFAULT);
  });
});
