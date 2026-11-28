/**
 * Client-side WebCodecs hardware H.264 player for the `video-v1` stream.
 *
 * Design invariants:
 * - Never calls `VideoDecoder.flush()` (which can hang on mobile WebKit/Chromium).
 * - Never awaits any decoder promise before painting.
 * - Always calls `frame.close()` in a `finally` block after `ctx.drawImage(...)`.
 * - Tracks a 3-second no-frame watchdog after receiving packets; if the device's hardware decoder
 *   fails to emit frames, falls back cleanly to RFB and remembers the unsupported state for this tab.
 */
import type { ScreenChannel } from "../../m/remote/rfb-channel.ts";
import {
  encodeClientHello,
  encodeKeyframeRequest,
  encodeVideoAck,
  encodeVideoStop,
  encodeViewport,
  VideoFrameReader,
  type VideoConfigMsg,
  type VideoCursorPosMsg,
  type VideoDownlink,
  type VideoFrameMsg,
  type VideoPatchMsg,
} from "../../m/remote/video-wire.ts";
import type { ScreenCanvas } from "./remote-screen-canvas.ts";

const UNSUPPORTED_KEY = "deskfolk:video-v1:unsupported";

export function webCodecsAvailable(): boolean {
  try {
    if (typeof sessionStorage !== "undefined" && sessionStorage.getItem(UNSUPPORTED_KEY) === "1") {
      return false;
    }
  } catch {
    // Ignore storage restriction.
  }
  const g = globalThis as unknown as { VideoDecoder?: unknown; EncodedVideoChunk?: unknown };
  return typeof g.VideoDecoder === "function" && typeof g.EncodedVideoChunk === "function";
}

function rememberUnsupported(): void {
  try {
    sessionStorage.setItem(UNSUPPORTED_KEY, "1");
  } catch {
    // Ignore storage restriction.
  }
}

export type VideoPlayerCallbacks = {
  onVideoActive: (active: boolean, reason?: string) => void;
  onDisplaySize: (w: number, h: number) => void;
  onCursorPos: (cursor: VideoCursorPosMsg) => void;
  onClosed: () => void;
};

type QueuedMeta = {
  seq: number;
  gen: number;
  enqueuedAt: number;
  isRoi: boolean;
  roiX: number;
  roiY: number;
  roiW: number;
  roiH: number;
};

export class VideoStreamPlayer {
  #reader = new VideoFrameReader();
  #decoder: VideoDecoder | null = null;
  #config: VideoConfigMsg | null = null;
  #active = false;
  #closed = false;
  #waitingKeyframe = true;
  #framesReceived = 0;
  #framesDecoded = 0;
  #watchdog: ReturnType<typeof setTimeout> | null = null;
  #pendingMeta = new Map<number, QueuedMeta>();
  #currentGen = 0;
  #displayW = 0;
  #displayH = 0;

  constructor(
    private readonly channel: ScreenChannel,
    private readonly canvas: ScreenCanvas,
    private readonly callbacks: VideoPlayerCallbacks,
  ) {
    channel.binaryType = "arraybuffer";
    channel.onmessage = (event) => this.#onBytes(new Uint8Array(event.data));
    channel.onclose = () => this.#onTransportGone();
    channel.onerror = () => this.#onTransportGone();
    this.channel.send(encodeClientHello(3840, 2160));
  }

  get active(): boolean {
    return this.#active;
  }

  sendViewport(vp: Parameters<typeof encodeViewport>[0]): void {
    if (this.#closed) return;
    this.#currentGen = vp.gen;
    try {
      this.channel.send(encodeViewport(vp));
    } catch {
      // Closing channel.
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#clearWatchdog();
    this.#pendingMeta.clear();
    try {
      this.channel.send(encodeVideoStop());
    } catch {}
    this.channel.onmessage = null;
    this.channel.onclose = null;
    this.channel.onerror = null;
    try {
      this.channel.close();
    } catch {}
    this.#closeDecoder();
    if (this.#active) {
      this.#active = false;
      this.callbacks.onVideoActive(false, "closed");
    }
  }

  #onTransportGone(): void {
    if (this.#closed) return;
    this.close();
    this.callbacks.onClosed();
  }

  #onBytes(chunk: Uint8Array): void {
    if (this.#closed) return;
    const ok = this.#reader.push(chunk, (msg) => this.#handle(msg));
    if (!ok) {
      this.#fallback("stream_error");
    }
  }

  #handle(msg: VideoDownlink): void {
    switch (msg.type) {
      case "hello":
        return;
      case "status":
        if (msg.state === "rfb_only") {
          this.#setActive(false, msg.reason);
        }
        return;
      case "config":
        this.#onConfig(msg);
        return;
      case "frame":
        this.#onFrame(msg);
        return;
      case "cursor_pos":
        this.callbacks.onCursorPos(msg);
        return;
      case "patch":
        void this.#onPatch(msg);
        return;
      default:
        return;
    }
  }

  #onConfig(cfg: VideoConfigMsg): void {
    this.#config = cfg;
    this.#displayW = cfg.displayW || cfg.width;
    this.#displayH = cfg.displayH || cfg.height;
    this.callbacks.onDisplaySize(this.#displayW, this.#displayH);
    this.canvas.setSurfaceSize(this.#displayW, this.#displayH);

    if (!this.#decoder || this.#decoder.state === "closed") {
      try {
        this.#decoder = new VideoDecoder({
          output: (frame) => this.#onDecodedFrame(frame),
          error: () => {
            this.#waitingKeyframe = true;
            try {
              this.channel.send(encodeKeyframeRequest(true));
            } catch {}
          },
        });
      } catch {
        rememberUnsupported();
        this.#fallback("unsupported_decoder");
        return;
      }
    }
    try {
      this.#decoder.configure({
        codec: cfg.codecString,
        description: cfg.avcC,
        codedWidth: cfg.width,
        codedHeight: cfg.height,
        hardwareAcceleration: "prefer-hardware",
        optimizeForLatency: true,
      });
      this.#waitingKeyframe = true;
    } catch {
      rememberUnsupported();
      this.#fallback("unsupported_decoder");
    }
  }

  #onFrame(frame: VideoFrameMsg): void {
    if (!this.#decoder || this.#decoder.state !== "configured") return;
    if (this.#waitingKeyframe && !frame.keyframe) return;
    this.#waitingKeyframe = false;
    this.#framesReceived++;
    if (this.#framesDecoded === 0 && !this.#watchdog) {
      this.#watchdog = setTimeout(() => {
        this.#watchdog = null;
        if (!this.#closed && this.#framesDecoded === 0 && this.#framesReceived >= 3) {
          rememberUnsupported();
          this.#fallback("unsupported_decoder");
        }
      }, 3000);
    }
    this.#pendingMeta.set(frame.ptsUs, {
      seq: frame.seq,
      gen: frame.gen,
      enqueuedAt: performance.now(),
      isRoi: frame.isRoi,
      roiX: frame.roiX,
      roiY: frame.roiY,
      roiW: frame.roiW,
      roiH: frame.roiH,
    });
    if (this.#pendingMeta.size > 64) {
      const oldest = this.#pendingMeta.keys().next().value;
      if (oldest !== undefined) this.#pendingMeta.delete(oldest);
    }
    try {
      const chunk = new EncodedVideoChunk({
        type: frame.keyframe ? "key" : "delta",
        timestamp: frame.ptsUs,
        data: frame.payload,
      });
      this.#decoder.decode(chunk);
    } catch {
      this.#waitingKeyframe = true;
      try {
        this.channel.send(encodeKeyframeRequest(true));
      } catch {}
    }
  }

  #onDecodedFrame(videoFrame: VideoFrame): void {
    try {
      if (this.#closed) return;
      this.#framesDecoded++;
      this.#clearWatchdog();
      const meta = this.#pendingMeta.get(videoFrame.timestamp);
      if (meta) this.#pendingMeta.delete(videoFrame.timestamp);
      const dw = this.#displayW || videoFrame.displayWidth;
      const dh = this.#displayH || videoFrame.displayHeight;
      if (this.canvas.width !== dw || this.canvas.height !== dh) {
        this.canvas.setSurfaceSize(dw, dh);
      }
      if (meta && meta.isRoi && meta.roiW > 0 && meta.roiH > 0) {
        this.canvas.drawImage(videoFrame, meta.roiX, meta.roiY, meta.roiW, meta.roiH);
      } else {
        this.canvas.drawImage(videoFrame, 0, 0, dw, dh);
      }
      if (!this.#active) this.#setActive(true);
      if (meta) {
        const decodeMs = Math.max(0, performance.now() - meta.enqueuedAt);
        try {
          this.channel.send(encodeVideoAck(meta.seq, decodeMs));
        } catch {}
      }
    } finally {
      videoFrame.close();
    }
  }

  async #onPatch(patch: VideoPatchMsg): Promise<void> {
    if (this.#closed || !this.#active || patch.fmt !== 1) return;
    if (patch.gen !== this.#currentGen && this.#currentGen !== 0) return;
    if (typeof createImageBitmap !== "function") return;
    try {
      const bitmap = await createImageBitmap(new Blob([patch.data as BlobPart], { type: "image/png" }));
      try {
        if (!this.#closed && this.#active) {
          this.canvas.drawImage(bitmap, patch.x, patch.y, patch.w, patch.h);
        }
      } finally {
        bitmap.close();
      }
    } catch {
      // Ignore transient decode failure on optional static refinement patch.
    }
  }

  #setActive(active: boolean, reason?: string): void {
    if (this.#active === active && !reason) return;
    this.#active = active;
    this.callbacks.onVideoActive(active, reason);
  }

  #fallback(reason: string): void {
    this.#setActive(false, reason);
    this.close();
  }

  #clearWatchdog(): void {
    if (this.#watchdog) clearTimeout(this.#watchdog);
    this.#watchdog = null;
  }

  #closeDecoder(): void {
    if (this.#decoder) {
      try {
        if (this.#decoder.state !== "closed") this.#decoder.close();
      } catch {}
      this.#decoder = null;
    }
  }
}
