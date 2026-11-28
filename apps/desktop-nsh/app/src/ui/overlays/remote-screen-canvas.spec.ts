import { expect, test } from "bun:test";
import { desiredServerScale, unpackDirtyRgba } from "./remote-screen-canvas.ts";

test("unpackDirtyRgba decodes big-endian packed RGBA tiles", () => {
  const buf = new Uint8Array(4 + 16 + 16 + 16 + 4);
  const view = new DataView(buf.buffer);
  view.setUint32(0, 2, false);
  // Tile 1: 2x2 at (0, 0)
  view.setUint32(4, 0, false);
  view.setUint32(8, 0, false);
  view.setUint32(12, 2, false);
  view.setUint32(16, 2, false);
  buf.set([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255], 20);
  // Tile 2: 1x1 at (256, 512)
  view.setUint32(36, 256, false);
  view.setUint32(40, 512, false);
  view.setUint32(44, 1, false);
  view.setUint32(48, 1, false);
  buf.set([10, 20, 30, 255], 52);

  const rects = unpackDirtyRgba(buf);
  expect(rects.length).toBe(2);
  expect(rects[0]).toMatchObject({ x: 0, y: 0, w: 2, h: 2 });
  expect([...rects[0]!.rgba.slice(0, 4)]).toEqual([255, 0, 0, 255]);
  expect(rects[1]).toMatchObject({ x: 256, y: 512, w: 1, h: 1 });
  expect([...rects[1]!.rgba]).toEqual([10, 20, 30, 255]);
  expect(unpackDirtyRgba(new Uint8Array(0))).toEqual([]);
});

test("desiredServerScale picks quantized stops for phone viewport and zoom", () => {
  // 5K screen fitted to 390x844 phone at DPR 2: 390 * 2 / 5120 ≈ 0.152 -> smallest stop 0.35
  expect(desiredServerScale({ w: 390, h: 740 }, { w: 5120, h: 2880 }, 1, 2, false)).toBe(0.35);
  // Zoomed 3x on phone: 0.152 * 3 ≈ 0.456 -> 0.5
  expect(desiredServerScale({ w: 390, h: 740 }, { w: 5120, h: 2880 }, 3, 2, false)).toBe(0.5);
  // Zoomed to 1:1 actual size (zoom ~6.5): needs 1.0 when sharp, capped at 0.75 when smooth
  expect(desiredServerScale({ w: 390, h: 740 }, { w: 5120, h: 2880 }, 6.5, 2, false)).toBe(1.0);
  expect(desiredServerScale({ w: 390, h: 740 }, { w: 5120, h: 2880 }, 6.5, 2, true)).toBe(0.75);
});
