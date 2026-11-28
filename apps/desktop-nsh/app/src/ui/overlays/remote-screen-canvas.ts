/**
 * The remote screen's dual-canvas renderer and server-scaling helpers.
 *
 * Two independent `<canvas>` layers live inside `[data-testid="screen-surface"]`:
 * 1. `screen-canvas-el` (RFB layer): backing size equals the RFB framebuffer (`fb.w × fb.h`),
 *    scaled by a single GPU-composited CSS transform. Kept untouched so `putImageData` coordinates
 *    and Gate 1 Playwright tests work identically.
 * 2. `screen-video-el` (Hardware Video layer, lazily created only when `video-v1` runs): backing
 *    size equals the stage's exact physical device pixels (via `ResizeObserver`
 *    `devicePixelContentBoxSize`, falling back to `Math.round(css * dpr)`), with ZERO CSS
 *    transform. Decoded HEVC/H.264 `VideoFrame`s and sRGB PNG patches paint 1:1 directly onto
 *    physical pixels (disabling smoothing when 1:1 aligned) and keep a snapshot of the last frame
 *    so pinch/pan gestures stay smooth and RFB fallback never flashes stale frames.
 */
import type { Box, Size } from "../../m/overlays/screen-zoom.ts";

export type DirtyRgbaRect = {
  x: number;
  y: number;
  w: number;
  h: number;
  rgba: Uint8ClampedArray<ArrayBuffer>;
};

export type VideoFramePlacement = {
  /** Normalized source rectangle on the Mac display [0..1]. */
  normX: number;
  normY: number;
  normW: number;
  normH: number;
  srcW: number;
  srcH: number;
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
    const rgba = new Uint8ClampedArray(len);
    rgba.set(bytes.subarray(pos, pos + len));
    pos += len;
    out.push({ x, y, w, h, rgba });
  }
  return out;
}

/** Quantized Apple `SetServerScaling` (`0x08`) stops so pinch/zoom does not thrash server layouts. */
const SCALE_STEPS = [0.35, 0.5, 0.75, 1.0] as const;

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
  // RFB framebuffer layer
  #canvas: HTMLCanvasElement | null = null;
  #ctx: CanvasRenderingContext2D | null = null;
  #container: Element | null = null;
  #w = 0;
  #h = 0;
  #box: Box | null = null;
  #stage: Size = { w: 0, h: 0 };
  #dpr = 1;

  // Lazy physical-pixel video overlay layer (created only when hardware video runs)
  #videoCanvas: HTMLCanvasElement | null = null;
  #videoCtx: CanvasRenderingContext2D | null = null;
  #videoVisible = false;
  #deviceW = 0;
  #deviceH = 0;
  #ro: ResizeObserver | null = null;
  // Snapshot of the most recent video frame so pinch/pan gestures repaint smoothly with zero flicker.
  #snapCanvas: HTMLCanvasElement | null = null;
  #snapCtx: CanvasRenderingContext2D | null = null;
  #snapMeta: VideoFramePlacement | null = null;

  get mounted(): boolean {
    return this.#canvas !== null && this.#ctx !== null && Boolean(this.#canvas.isConnected);
  }

  get width(): number {
    return this.#w;
  }

  get height(): number {
    return this.#h;
  }

  get videoVisible(): boolean {
    return this.#videoVisible;
  }

  /** Exact physical device pixels of the stage (preferring ResizeObserver devicePixelContentBoxSize). */
  deviceStageSize(fallbackStage: Size, dpr: number): Size {
    if (this.#deviceW > 0 && this.#deviceH > 0) {
      return { w: this.#deviceW, h: this.#deviceH };
    }
    const ratio = Math.max(1, dpr || this.#dpr || 1);
    return {
      w: Math.max(128, Math.round(fallbackStage.w * ratio)),
      h: Math.max(128, Math.round(fallbackStage.h * ratio)),
    };
  }

  /**
   * Finds `[data-testid="screen-surface"]` in the browser DOM and appends the RFB `<canvas>`.
   * Returns `true` when ready to draw; `false` in headless/native runtimes without DOM.
   */
  mount(testId = "screen-surface", dpr = 1): boolean {
    this.#dpr = Math.max(1, dpr || 1);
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
    canvas.style.maxWidth = "none";
    canvas.style.maxHeight = "none";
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
    this.#observeDeviceSize(doc, container);
    if (this.#w > 0 && this.#h > 0) this.setSurfaceSize(this.#w, this.#h);
    if (this.#box) this.setBox(this.#box, this.#stage, this.#dpr);
    return true;
  }

  #observeDeviceSize(doc: Document, container: Element): void {
    this.#ro?.disconnect();
    this.#ro = null;
    const RO = doc.defaultView?.ResizeObserver ?? (globalThis as unknown as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    if (typeof RO !== "function") return;
    try {
      const ro = new RO((entries) => {
        const entry = entries[0];
        if (!entry) return;
        const dp = (entry as ResizeObserverEntry & { devicePixelContentBoxSize?: ReadonlyArray<{ inlineSize: number; blockSize: number }> })
          .devicePixelContentBoxSize?.[0];
        if (dp && dp.inlineSize > 0 && dp.blockSize > 0) {
          this.#updateDeviceSize(Math.round(dp.inlineSize), Math.round(dp.blockSize));
        } else if (entry.contentRect.width > 0 && entry.contentRect.height > 0) {
          const ratio = doc.defaultView?.devicePixelRatio || this.#dpr || 1;
          this.#updateDeviceSize(Math.round(entry.contentRect.width * ratio), Math.round(entry.contentRect.height * ratio));
        }
      });
      try {
        ro.observe(container, { box: "device-pixel-content-box" });
      } catch {
        ro.observe(container);
      }
      this.#ro = ro;
    } catch {
      // Optional enhancement.
    }
  }

  #updateDeviceSize(w: number, h: number): void {
    if (w <= 0 || h <= 0 || w * h > MAX_CANVAS_AREA) return;
    if (this.#deviceW === w && this.#deviceH === h) return;
    this.#deviceW = w;
    this.#deviceH = h;
    if (this.#videoCanvas) {
      this.#videoCanvas.width = w;
      this.#videoCanvas.height = h;
      this.#redrawSnap();
    }
  }

  /** Lazily mounts the 1:1 physical-pixel video overlay canvas on top of the RFB canvas. */
  ensureVideoLayer(): boolean {
    if (this.#videoCanvas && this.#videoCtx && this.#videoCanvas.isConnected) return true;
    const doc = hostDocument();
    if (!doc || !this.#container || !this.#container.isConnected) return false;
    const vc = doc.createElement("canvas");
    vc.setAttribute("data-testid", "screen-video-el");
    vc.style.position = "absolute";
    vc.style.left = "0";
    vc.style.top = "0";
    vc.style.maxWidth = "none";
    vc.style.maxHeight = "none";
    vc.style.width = this.#stage.w > 0 ? `${this.#stage.w}px` : "100%";
    vc.style.height = this.#stage.h > 0 ? `${this.#stage.h}px` : "100%";
    vc.style.pointerEvents = "none";
    vc.style.display = "none";
    const size = this.deviceStageSize(this.#stage, this.#dpr);
    vc.width = size.w;
    vc.height = size.h;
    const ctx = vc.getContext("2d", { alpha: false, desynchronized: true }) ?? vc.getContext("2d");
    if (!ctx) return false;
    this.#container.appendChild(vc);
    this.#videoCanvas = vc;
    this.#videoCtx = ctx;
    return true;
  }

  setVideoVisible(visible: boolean): void {
    this.#videoVisible = visible;
    if (this.#videoCanvas) {
      this.#videoCanvas.style.display = visible ? "block" : "none";
    }
    if (!visible) {
      this.#snapMeta = null;
    }
  }

  /** Sets the RFB canvas backing pixel size. Returns `false` if the size exceeds mobile GPU limits. */
  setSurfaceSize(w: number, h: number): boolean {
    if (w <= 0 || h <= 0 || w * h > MAX_CANVAS_AREA) return false;
    this.#w = w;
    this.#h = h;
    if (!this.#canvas || !this.#ctx) return false;
    if (this.#canvas.width !== w || this.#canvas.height !== h) {
      this.#canvas.width = w;
      this.#canvas.height = h;
      this.#canvas.style.width = `${w}px`;
      this.#canvas.style.height = `${h}px`;
      this.#ctx.imageSmoothingEnabled = true;
      this.#ctx.imageSmoothingQuality = "high";
      this.#applyTransform();
    }
    return true;
  }

  /** Applies zoom/pan to the RFB canvas (CSS transform) and repaints the video snapshot if active. */
  setBox(box: Box | null, stage?: Size, dpr?: number): void {
    this.#box = box;
    if (stage && stage.w > 0 && stage.h > 0) {
      this.#stage = stage;
      if (this.#videoCanvas) {
        this.#videoCanvas.style.width = `${stage.w}px`;
        this.#videoCanvas.style.height = `${stage.h}px`;
      }
    }
    if (dpr && dpr > 0) this.#dpr = dpr;
    if (this.#stage.w > 0 && this.#stage.h > 0 && (this.#deviceW === 0 || this.#deviceH === 0)) {
      this.#updateDeviceSize(Math.round(this.#stage.w * this.#dpr), Math.round(this.#stage.h * this.#dpr));
    }
    this.#applyTransform();
    if (this.#videoVisible) this.#redrawSnap();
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

  /** Draws packed dirty RGBA rectangles onto the RFB canvas. Returns the count of rects drawn. */
  drawDirtyRgba(bytes: Uint8Array): number {
    if (!this.#ctx || !this.#canvas?.isConnected) return 0;
    const rects = unpackDirtyRgba(bytes);
    for (const r of rects) {
      const img = new ImageData(r.rgba, r.w, r.h);
      this.#ctx.putImageData(img, r.x, r.y);
    }
    return rects.length;
  }

  /**
   * Draws a hardware-decoded `VideoFrame` or lossless sRGB PNG patch 1:1 onto the physical-pixel
   * video overlay canvas, keeping a compact snapshot for zero-flicker pan/zoom redraws.
   */
  drawVideo(source: CanvasImageSource, placement: VideoFramePlacement, isPatch = false): boolean {
    if (!this.ensureVideoLayer() || !this.#videoCanvas || !this.#videoCtx) return false;
    const vc = this.#videoCanvas;
    const vctx = this.#videoCtx;
    const stage = this.#stage;
    const box = this.#box;
    if (!box || !stage.w || !stage.h) return false;

    const targetSize = this.deviceStageSize(stage, this.#dpr);
    if (vc.width !== targetSize.w || vc.height !== targetSize.h) {
      vc.width = targetSize.w;
      vc.height = targetSize.h;
    }
    vc.style.width = `${stage.w}px`;
    vc.style.height = `${stage.h}px`;

    const scaleX = vc.width / stage.w;
    const scaleY = vc.height / stage.h;
    const dstX = (box.left + placement.normX * box.width) * scaleX;
    const dstY = (box.top + placement.normY * box.height) * scaleY;
    const dstW = placement.normW * box.width * scaleX;
    const dstH = placement.normH * box.height * scaleY;

    // Clear outer letterbox only on full-screen video updates (never wipe existing surrounding
    // content when an RoI tile or refinement patch lands).
    if (!isPatch && placement.normW >= 0.995 && placement.normH >= 0.995) {
      vctx.fillStyle = "#000";
      vctx.fillRect(0, 0, vc.width, vc.height);
    }

    // 1:1 pixel alignment disables bilinear softening so small UI text stays razor-sharp.
    const oneToOne =
      Math.abs(dstW - placement.srcW) <= 1.5 && Math.abs(dstH - placement.srcH) <= 1.5;
    vctx.imageSmoothingEnabled = !oneToOne;
    if (!oneToOne) vctx.imageSmoothingQuality = "high";
    vctx.drawImage(source, Math.round(dstX), Math.round(dstY), Math.round(dstW), Math.round(dstH));

    // Cache snapshot for smooth gesture redraws (pinch/pan before Mac sends the next RoI frame).
    this.#saveSnap(source, placement);
    if (!this.#videoVisible) this.setVideoVisible(true);
    return true;
  }

  #saveSnap(source: CanvasImageSource, placement: VideoFramePlacement): void {
    const doc = hostDocument();
    if (!doc || placement.srcW <= 0 || placement.srcH <= 0) return;
    if (!this.#snapCanvas) {
      this.#snapCanvas = doc.createElement("canvas");
      this.#snapCtx = this.#snapCanvas.getContext("2d", { alpha: false });
    }
    if (!this.#snapCanvas || !this.#snapCtx) return;
    if (this.#snapCanvas.width !== placement.srcW || this.#snapCanvas.height !== placement.srcH) {
      this.#snapCanvas.width = placement.srcW;
      this.#snapCanvas.height = placement.srcH;
    }
    this.#snapCtx.drawImage(source, 0, 0, placement.srcW, placement.srcH);
    this.#snapMeta = placement;
  }

  #redrawSnap(): void {
    if (!this.#videoVisible || !this.#videoCanvas || !this.#videoCtx || !this.#snapCanvas || !this.#snapMeta) return;
    const box = this.#box;
    const stage = this.#stage;
    if (!box || !stage.w || !stage.h) return;
    const vc = this.#videoCanvas;
    const vctx = this.#videoCtx;
    const scaleX = vc.width / stage.w;
    const scaleY = vc.height / stage.h;
    const m = this.#snapMeta;
    const dstX = (box.left + m.normX * box.width) * scaleX;
    const dstY = (box.top + m.normY * box.height) * scaleY;
    const dstW = m.normW * box.width * scaleX;
    const dstH = m.normH * box.height * scaleY;
    vctx.fillStyle = "#000";
    vctx.fillRect(0, 0, vc.width, vc.height);
    const oneToOne = Math.abs(dstW - m.srcW) <= 1.5 && Math.abs(dstH - m.srcH) <= 1.5;
    vctx.imageSmoothingEnabled = !oneToOne;
    if (!oneToOne) vctx.imageSmoothingQuality = "high";
    vctx.drawImage(this.#snapCanvas, Math.round(dstX), Math.round(dstY), Math.round(dstW), Math.round(dstH));
  }

  /** Legacy helper kept for tests/callers drawing directly on the RFB layer. */
  drawImage(source: CanvasImageSource, dx: number, dy: number, dw: number, dh: number): boolean {
    if (!this.#ctx || !this.#canvas?.isConnected) return false;
    this.#ctx.drawImage(source, dx, dy, dw, dh);
    return true;
  }

  unmount(): void {
    this.#ro?.disconnect();
    this.#ro = null;
    if (this.#videoCanvas && this.#videoCanvas.parentNode) {
      this.#videoCanvas.parentNode.removeChild(this.#videoCanvas);
    }
    this.#videoCanvas = null;
    this.#videoCtx = null;
    this.#videoVisible = false;
    this.#snapCanvas = null;
    this.#snapCtx = null;
    this.#snapMeta = null;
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
    this.#deviceW = 0;
    this.#deviceH = 0;
    this.#box = null;
  }
}
