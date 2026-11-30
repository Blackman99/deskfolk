import { expect, test } from "bun:test";
import { imagePixelSize, WebImageCache, webImageBox, type ShownWebImage } from "./web-image.ts";

const bytes = (...parts: Array<number[] | string>) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const be16 = (n: number) => [(n >>> 8) & 255, n & 255];
const le16 = (n: number) => [n & 255, (n >>> 8) & 255];
const le24 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255];

test("reads a PNG's, GIF's, JPEG's and WebP's size from its first bytes", () => {
  const png = bytes([0x89], "PNG", [0x0d, 0x0a, 0x1a, 0x0a], be32(13), "IHDR", be32(1682), be32(1506), [8, 6, 0, 0, 0]);
  expect(imagePixelSize(png)).toEqual({ width: 1682, height: 1506 });

  expect(imagePixelSize(bytes("GIF89a", le16(320), le16(200), [0, 0, 0]))).toEqual({ width: 320, height: 200 });

  // SOI, an APP0 segment, then a baseline frame (SOF0): length, precision, height, width.
  const jpeg = bytes([0xff, 0xd8], [0xff, 0xe0], be16(16), "JFIF", [0, 1, 1, 0, 0, 1, 0, 1, 0, 0], [0xff, 0xc0], be16(17), [8], be16(600), be16(800), [3]);
  expect(imagePixelSize(jpeg)).toEqual({ width: 800, height: 600 });
  // A progressive frame (SOF2) after a Huffman table (DHT, which is not a frame).
  const progressive = bytes([0xff, 0xd8], [0xff, 0xc4], be16(4), [0, 0], [0xff, 0xc2], be16(17), [8], be16(90), be16(160), [3]);
  expect(imagePixelSize(progressive)).toEqual({ width: 160, height: 90 });

  const lossy = bytes("RIFF", [0, 0, 0, 0], "WEBP", "VP8 ", [0, 0, 0, 0], [0, 0, 0], [0x9d, 0x01, 0x2a], le16(640), le16(480));
  expect(imagePixelSize(lossy)).toEqual({ width: 640, height: 480 });
  const w = 1023, h = 767;
  const bits = ((w - 1) | ((h - 1) << 14)) >>> 0;
  const lossless = bytes("RIFF", [0, 0, 0, 0], "WEBP", "VP8L", [0, 0, 0, 0], [0x2f], [bits & 255, (bits >>> 8) & 255, (bits >>> 16) & 255, (bits >>> 24) & 255], [0, 0, 0, 0, 0]);
  expect(imagePixelSize(lossless)).toEqual({ width: 1023, height: 767 });
  const extended = bytes("RIFF", [0, 0, 0, 0], "WEBP", "VP8X", [0, 0, 0, 0], [0, 0, 0, 0], le24(1919), le24(1079));
  expect(imagePixelSize(extended)).toEqual({ width: 1920, height: 1080 });
});

test("knows no size for other bytes, cut-off headers or zero sizes", () => {
  expect(imagePixelSize(bytes("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
  expect(imagePixelSize(bytes([0x89], "PNG"))).toBeNull();
  expect(imagePixelSize(bytes("GIF89a", le16(0), le16(10), [0]))).toBeNull();
  expect(imagePixelSize(bytes([0xff, 0xd8, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull();
  expect(imagePixelSize(new Uint8Array())).toBeNull();
});

test("a picture's box: the size asked for, else its pixels, the height following the ratio", () => {
  // GitHub's `<img width="1682" height="1506">`: that box even before the bytes come.
  expect(webImageBox({ width: 1682, height: 1506 }, null)).toEqual({ width: 1682, ratio: 1682 / 1506 });
  // Only a width: the ratio comes with the bytes.
  expect(webImageBox({ width: 400 }, null)).toEqual({ width: 400, ratio: null });
  expect(webImageBox({ width: 400 }, { width: 800, height: 200 })).toEqual({ width: 400, ratio: 4 });
  expect(webImageBox({ width: "50%" }, { width: 800, height: 200 })).toEqual({ width: "50%", ratio: 4 });
  // Only a height: the width follows from the ratio.
  expect(webImageBox({ height: 100 }, { width: 800, height: 200 })).toEqual({ width: 400, ratio: 4 });
  // `![](…)`: its own pixels.
  expect(webImageBox({}, { width: 300, height: 150 })).toEqual({ width: 300, ratio: 2 });
  expect(webImageBox({}, null)).toEqual({ width: null, ratio: null });
});

const shown = (chars: number): ShownWebImage => ({ url: "x".repeat(chars), natural: null });
const flush = () => new Promise((r) => setTimeout(r, 0));

test("the cache reads a picture once, and again after a failure", async () => {
  const cache = new WebImageCache();
  let reads = 0;
  const read = () => {
    reads++;
    return Promise.resolve(shown(10));
  };
  const [a, b] = await Promise.all([cache.get("u", read), cache.get("u", read)]);
  expect(a).toBe(b);
  expect(reads).toBe(1);

  let fail = true;
  const flaky = () => (fail ? Promise.reject(new Error("offline")) : Promise.resolve(shown(10)));
  await expect(cache.get("v", flaky)).rejects.toThrow("offline");
  await flush();
  fail = false;
  expect((await cache.get("v", flaky)).url).toHaveLength(10);
});

test("the cache lets the least recently shown pictures go past its limits, never the newest", async () => {
  const cache = new WebImageCache({ entries: 2, chars: 100 });
  await cache.get("a", () => Promise.resolve(shown(10)));
  await cache.get("b", () => Promise.resolve(shown(10)));
  await cache.get("a", () => Promise.reject(new Error("read again")));
  await cache.get("c", () => Promise.resolve(shown(10)));
  await flush();
  // `b` was shown least recently.
  let reread = false;
  await cache.get("b", () => ((reread = true), Promise.resolve(shown(10))));
  expect(reread).toBe(true);

  const tight = new WebImageCache({ entries: 10, chars: 50 });
  await tight.get("a", () => Promise.resolve(shown(40)));
  await tight.get("big", () => Promise.resolve(shown(80)));
  await flush();
  expect(tight.size).toBe(1);
  let kept = true;
  await tight.get("big", () => ((kept = false), Promise.resolve(shown(80))));
  expect(kept).toBe(true);
});
