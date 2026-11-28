/**
 * The remote screen's fast canvas renderer and server-scaling helpers.
 *
 * When running in a browser (the phone PWA, where NSH runs app code inside a hidden same-origin
 * iframe and renders DOM into `parent.document`), mounting a single `<canvas>` inside a stable
 * empty leaf container (`[data-testid="screen-surface"]`) eliminates the 256x256 BMP -> Base64 ->
 * JSON -> 240x `<img>` pipeline and lets pinch/pan run as a single GPU-composited CSS transform.
 *
 * Headless `.ui` tests have no DOM; `mount()` returns `false` and the session falls back cleanly
 * to the existing tile grid so every `.ui` assertion stays valid.
 */
import type { Box, Size } from "../../m/overlays/screen-zoom.ts";

export type DirtyRgbaRect = {
  x: number;
  y: number;
  w: number;
  h: number;
  rgba: Uint8ClampedArray<ArrayBuffer>;
};

/**
 * Unpacks big-endian binary RGBA dirty tiles produced by `Screens.takeDirtyRgba`:
 * `[count:u32be]` followed by `count` records of `[x:u32be][y:u32be][w:u32be][h:u32be][rgba]`.
 */
export function unpackDirtyRgba(bytes: Uint8Array): DirtyRgbaRect[] {
  if (bytes.byteLength < 4) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(0, false);
  const out: DirtyRgbaRect[] = [];
  let pos = 4;
  for (let i = 0; i < count; i++) {
    if (pos + 16 > bytes.byteLength) break;
    const x = view.getUint32(pos, false);
    const y = view.getUint32(pos + 4, false);
    const w = view.getUint32(pos + 8, false);
    const h = view.getUint32(pos + 12, false);
    pos += 16;
    const len = w * h * 4;
    if (len === 0 || pos + len > bytes.byteLength) break;
    // Copy into a standalone ArrayBuffer so `new ImageData(rgba, w, h)` never holds onto the full
    // WASM transfer buffer and always passes strict SharedArrayBuffer/ArrayBuffer typing.
    const rgba = new Uint8ClampedArray(len);
    rgba.set(bytes.subarray(pos, pos + len));
    pos += len;
    out.push({ x, y, w, h, rgba });
  }
  return out;
}

/** Quantized Apple `SetServerScaling` (`0x08`) stops so pinch/zoom does not thrash server layouts. */
const SCALE_STEPS = [0.35, 0.5, 0.75, 1.0] as const;

/**
 * Picks the smallest quantized server-side scale (`(0, 1]`) that still delivers native physical
 * pixels for the visible viewport on the phone, capped lower when smooth mode is requested.
 */
export function desiredServerScale(
  stage: Size,
  frame: Size,
  zoom: number,
  dpr: number,
  smooth: boolean,
): number {
  if (!stage.w || !stage.h || !frame.w || !frame.h) return smooth ? 0.5 : 1.0;
  const fit = Math.min(stage.w / frame.w, stage.h / frame.h);
  const physicalNeeded = fit * Math.max(1, zoom) * Math.max(1, dpr);
  const target = smooth ? Math.min(physicalNeeded, 0.75) : physicalNeeded;
  for (const step of SCALE_STEPS) {
    if (step >= target - 0.03) return step;
  }
  return 1.0;
}

/** Mobile browsers cap single-canvas backing store area (commonly 16.7M px on iOS Safari). */
const MAX_CANVAS_AREA = 4096 * 4096;

function hostDocument(): Document | null {
  try {
    const g = globalThis as unknown as { parent?: { document?: Document }; document?: Document };
    if (g.parent?.document && g.parent.document.body) return g.parent.document;
    if (g.document && g.document.body) return g.document;
  } catch {
    // Cross-origin or non-DOM runtime.
  }
  return null;
}

export class ScreenCanvas {
  #canvas: HTMLCanvasElement | null = null;
  #ctx: CanvasRenderingContext2D | null = null;
  #container: Element | null = null;
  #w = 0;
  #h = 0;
  #box: Box | null = null;

  get mounted(): boolean {
    return this.#canvas !== null && this.#ctx !== null && Boolean(this.#canvas.isConnected);
  }

  get width(): number {
    return this.#w;
  }

  get height(): number {
    return this.#h;
  }

  /**
   * Finds `[data-testid="screen-surface"]` in the browser DOM and appends our `<canvas>` inside it.
   * Returns `true` when ready to draw; `false` in headless/native runtimes without DOM.
   */
  mount(testId = "screen-surface"): boolean {
    if (this.mounted) return true;
    const doc = hostDocument();
    if (!doc) return false;
    const container = doc.querySelector(`[data-testid="${testId}"]`);
    if (!container) return false;
    this.unmount();
    const canvas = doc.createElement("canvas");
    canvas.setAttribute("data-testid", "screen-canvas-el");
    canvas.style.position = "absolute";
    canvas.style.left = "0";
    canvas.style.top = "0";
    canvas.style.transformOrigin = "0 0";
    canvas.style.pointerEvents = "none";
    canvas.style.willChange = "transform";
    const ctx = canvas.getContext("2d", { alpha: false, desynchronized: true }) ?? canvas.getContext("2d");
    if (!ctx) return false;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    container.appendChild(canvas);
    this.#container = container;
    this.#canvas = canvas;
    this.#ctx = ctx;
    if (this.#w > 0 && this.#h > 0) this.setSurfaceSize(this.#w, this.#h);
    if (this.#box) this.setBox(this.#box);
    return true;
  }

  /** Sets the canvas backing pixel size. Returns `false` if the size exceeds mobile GPU limits. */
  setSurfaceSize(w: number, h: number): boolean {
    if (w <= 0 || h <= 0 || w * h > MAX_CANVAS_AREA) return false;
    this.#w = w;
    this.#h = h;
    if (!this.#canvas || !this.#ctx) return false;
    if (this.#canvas.width !== w || this.#canvas.height !== h) {
      this.#canvas.width = w;
      this.#canvas.height = h;
      this.#ctx.imageSmoothingEnabled = true;
      this.#ctx.imageSmoothingQuality = "high";
      this.#applyTransform();
    }
    return true;
  }

  /** Applies zoom/pan as a single GPU-composited CSS transform (zero DOM layout work per frame). */
  setBox(box: Box | null): void {
    this.#box = box;
    this.#applyTransform();
  }

  #applyTransform(): void {
    const canvas = this.#canvas;
    const box = this.#box;
    if (!canvas) return;
    if (!box || this.#w <= 0 || this.#h <= 0) {
      canvas.style.visibility = "hidden";
      return;
    }
    canvas.style.visibility = "visible";
    const sx = box.width / this.#w;
    const sy = box.height / this.#h;
    canvas.style.transform = `translate3d(${box.left}px, ${box.top}px, 0) scale(${sx}, ${sy})`;
    canvas.style.imageRendering = sx >= 1.5 ? "pixelated" : "auto";
  }

  /** Draws packed dirty RGBA rectangles onto the canvas. Returns the count of rects drawn. */
  drawDirtyRgba(bytes: Uint8Array): number {
    if (!this.#ctx || !this.#canvas?.isConnected) return 0;
    const rects = unpackDirtyRgba(bytes);
    for (const r of rects) {
      const img = new ImageData(r.rgba, r.w, r.h);
      this.#ctx.putImageData(img, r.x, r.y);
    }
    return rects.length;
  }

  /** Draws a decoded video frame or lossless patch directly onto the canvas (Phase 2). */
  drawImage(source: CanvasImageSource, dx: number, dy: number, dw: number, dh: number): boolean {
    if (!this.#ctx || !this.#canvas?.isConnected) return false;
    this.#ctx.drawImage(source, dx, dy, dw, dh);
    return true;
  }

  unmount(): void {
    if (this.#canvas && this.#canvas.parentNode) {
      this.#canvas.parentNode.removeChild(this.#canvas);
    }
    this.#canvas = null;
    this.#ctx = null;
    this.#container = null;
  }

  dispose(): void {
    this.unmount();
    this.#w = 0;
    this.#h = 0;
    this.#box = null;
  }
}
