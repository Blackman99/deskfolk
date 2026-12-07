import { beforeEach, describe, expect, test } from "bun:test";
import {
  TRANSLATION_CHROME_HEIGHT,
  TRANSLATION_DEFAULT_MAX_HEIGHT,
  TRANSLATION_DEFAULT_WIDTH,
  TRANSLATION_MIN,
  TRANSLATION_SIZE_STORAGE_KEY,
  autoScrollMaxHeight,
  clampTranslationFrame,
  clampTranslationPosition,
  loadTranslationSize,
  moveTranslationCard,
  placeTranslationCard,
  resizeTranslationCard,
  saveTranslationSize,
} from "./translation-frame.ts";

describe("translation-frame", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test("loads defaults when nothing is stored or storage is corrupt", () => {
    expect(loadTranslationSize()).toEqual({ width: TRANSLATION_DEFAULT_WIDTH, height: null });
    localStorage.setItem(TRANSLATION_SIZE_STORAGE_KEY, "{broken");
    expect(loadTranslationSize()).toEqual({ width: TRANSLATION_DEFAULT_WIDTH, height: null });
  });

  test("saves and loads custom width and optional height, enforcing minimums", () => {
    saveTranslationSize({ width: 640.4, height: 520.6 });
    expect(loadTranslationSize()).toEqual({ width: 640, height: 521 });

    saveTranslationSize({ width: 120, height: 50 });
    expect(loadTranslationSize()).toEqual({ width: TRANSLATION_MIN.width, height: TRANSLATION_MIN.height });

    saveTranslationSize({ width: 540, height: null });
    expect(loadTranslationSize()).toEqual({ width: 540, height: null });
  });

  test("places card below anchor when room exists, and flips above near the bottom edge", () => {
    const viewport = { width: 1200, height: 800 };
    expect(placeTranslationCard({ anchorX: 300, anchorY: 200, width: 480, height: 300, viewport })).toEqual({
      x: 300,
      y: 200,
      width: 480,
      height: 300,
    });

    // Near bottom-right: clamps x inward and flips y above the anchor.
    expect(placeTranslationCard({ anchorX: 1000, anchorY: 680, width: 480, height: 320, viewport })).toEqual({
      x: 1200 - 480 - 8,
      y: 680 - 320,
      width: 480,
      height: 320,
    });
  });

  test("moves compact auto-height card cleanly to the bottom edge without inflating height", () => {
    const viewport = { width: 1000, height: 600 };
    const moved = moveTranslationCard({ x: 200, y: 200, width: 480, height: 92 }, 50, 500, viewport);
    expect(moved).toEqual({ x: 250, y: 600 - 92 - 8, width: 480, height: 92 });
  });

  test("horizontal resize keeps height auto until a vertical handle is dragged", () => {
    const viewport = { width: 1200, height: 800 };
    const origin = { x: 300, y: 200, width: 480, height: 110 };

    const wider = resizeTranslationCard(origin, "e", 140, 20, viewport, false);
    expect(wider.explicitHeight).toBe(false);
    expect(wider.frame).toEqual({ x: 300, y: 200, width: 620, height: 110 });

    const left = resizeTranslationCard(origin, "w", -100, 0, viewport, false);
    expect(left.explicitHeight).toBe(false);
    expect(left.frame).toEqual({ x: 200, y: 200, width: 580, height: 110 });

    const corner = resizeTranslationCard(origin, "se", 120, 250, viewport, false);
    expect(corner.explicitHeight).toBe(true);
    expect(corner.frame).toEqual({ x: 300, y: 200, width: 600, height: 360 });
  });

  test("west/north resize stops at minimum size instead of sliding across the window", () => {
    const viewport = { width: 1200, height: 800 };
    const origin = { x: 300, y: 200, width: 400, height: 220 };

    const res = resizeTranslationCard(origin, "nw", 500, 500, viewport, true);
    expect(res.explicitHeight).toBe(true);
    expect(res.frame).toEqual({
      x: 300 + 400 - TRANSLATION_MIN.width,
      y: 200 + 220 - TRANSLATION_MIN.height,
      width: TRANSLATION_MIN.width,
      height: TRANSLATION_MIN.height,
    });
  });

  test("clamps frames and auto scroll max-height to small viewports", () => {
    expect(clampTranslationFrame({ x: 600, y: 500, width: 800, height: 600 }, { width: 500, height: 400 })).toEqual({
      x: 8,
      y: 8,
      width: 484,
      height: 384,
    });
    expect(clampTranslationPosition({ x: 900, y: 900 }, { width: 480, height: 100 }, { width: 600, height: 400 })).toEqual({
      x: 112,
      y: 292,
      width: 480,
      height: 100,
    });
    expect(autoScrollMaxHeight(null, 900)).toBe(TRANSLATION_DEFAULT_MAX_HEIGHT - TRANSLATION_CHROME_HEIGHT);
    expect(autoScrollMaxHeight(640, 900)).toBe(640 - TRANSLATION_CHROME_HEIGHT);
    expect(autoScrollMaxHeight(640, 300)).toBe(300 - 16 - TRANSLATION_CHROME_HEIGHT);
  });
});
