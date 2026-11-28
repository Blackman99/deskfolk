/**
 * Client-side WebCodecs hardware HEVC / H.264 player for the `video-v1` (in-band `v: 2`) stream.
 *
 * Design invariants:
 * - Probes `VideoDecoder.isConfigSupported()` for hardware HEVC + H.264 at real stage pixels.
 * - Sends `CLIENT_HELLO` with initial `viewport` so Mac captures exact display/DPR/cursor on frame 1.
 * - Sends `ACK` immediately upon frame receipt (for true network RTT / BDP congestion control)
 *   carrying the most recent measured hardware decode time.
 * - Never calls `VideoDecoder.flush()` and always calls `frame.close()` in `finally`.
 * - Self-heals on decoder error (recreates & reconfigures from cached CONFIG + requests keyframe).
 * - Automatically falls back from HEVC -> H.264 before ever falling back to RFB.
 * - Guards against stale async PNG patches using `afterSeq >= lastDecodedSeq`.
 * - Uses temporary 60 s backoff instead of permanently disabling video in `sessionStorage`.
 */
import type { ScreenChannel } from "../../m/remote/rfb-channel.ts";
import {
  encodeClientHello,
  encodeKeyframeRequest,
  encodeVideoAck,
  encodeVideoStop,
  encodeViewport,
  VIDEO_CODEC,
  VideoFrameReader,
  type VideoConfigMsg,
  type VideoCursorPosMsg,
  type VideoDownlink,
  type VideoFrameMsg,
  type VideoPatchMsg,
  type VideoStatsMsg,
  type ViewportParams,
} from "../../m/remote/video-wire.ts";
import type { ScreenCanvas, VideoFramePlacement } from "./remote-screen-canvas.ts";

const BACKOFF_UNTIL_KEY = "deskfolk:video-v2:backoff-until";
const BACKOFF_MS = 60_000;

export function webCodecsAvailable(): boolean {
  try {
    if (typeof sessionStorage !== "undefined") {
      const until = Number(sessionStorage.getItem(BACKOFF_UNTIL_KEY) ?? "0");
      if (until > Date.now()) return false;
    }
  } catch {
    // Ignore storage restriction.
  }
  const g = globalThis as unknown as { VideoDecoder?: unknown; EncodedVideoChunk?: unknown };
  return typeof g.VideoDecoder === "function" && typeof g.EncodedVideoChunk === "function";
}

function rememberShortBackoff(): void {
  try {
    sessionStorage.setItem(BACKOFF_UNTIL_KEY, String(Date.now() + BACKOFF_MS));
  } catch {
    // Ignore storage restriction.
  }
}

/** Probes real browser hardware decode support (HEVC preferred when supported, H.264 fallback). */
export async function probeSupportedCodecs(width: number, height: number, allowHevc = true): Promise<string[]> {
  const g = globalThis as unknown as {
    VideoDecoder?: { isConfigSupported?: (cfg: VideoDecoderConfig) => Promise<{ supported?: boolean }> };
  };
  const check = g.VideoDecoder?.isConfigSupported;
  const w = Math.max(256, Math.min(3840, Math.round(width) & ~1));
  const h = Math.max(256, Math.min(2160, Math.round(height) & ~1));
  const out: string[] = [];
  if (allowHevc && typeof check === "function") {
    try {
      const res = await check({
        codec: "hvc1.1.6.L123.B0",
        codedWidth: w,
        codedHeight: h,
        hardwareAcceleration: "prefer-hardware",
        optimizeForLatency: true,
      });
      if (res?.supported) out.push("hevc");
    } catch {
      // HEVC not supported on this browser/device.
    }
  }
  out.push("h264");
  return out;
}

export type VideoTelemetry = {
  codec: string;
  width: number;
  height: number;
  fps: number;
  bitrateKbps: number;
  rttMs: number;
  decodeMs: number;
  dropped: number;
  mode: string;
};

export type VideoPlayerCallbacks = {
  onVideoActive: (active: boolean, reason?: string) => void;
  onCursorPos: (cursor: VideoCursorPosMsg) => void;
  onTelemetry: (stats: VideoTelemetry) => void;
  onHevcFailed: () => void;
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
  #lastDecodedSeq = 0;
  #lastDecodeMs = 4;
  #lastDecodedAt = 0;
  #decoderErrors = 0;
  #startupWatchdog: ReturnType<typeof setTimeout> | null = null;
  #stallWatchdog: ReturnType<typeof setInterval> | null = null;
  #pendingMeta = new Map<number, QueuedMeta>();
  #currentGen = 0;
  #displayW = 0;
  #displayH = 0;
  #lastStats: VideoStatsMsg | null = null;

  constructor(
    private readonly channel: ScreenChannel,
    private readonly canvas: ScreenCanvas,
    private readonly callbacks: VideoPlayerCallbacks,
    codecs: string[] = ["h264"],
    initialViewport?: ViewportParams,
  ) {
    channel.binaryType = "arraybuffer";
    channel.onmessage = (event) => this.#onBytes(new Uint8Array(event.data));
    channel.onclose = () => this.#onTransportGone();
    channel.onerror = () => this.#onTransportGone();
    if (initialViewport) this.#currentGen = initialViewport.gen;
    this.channel.send(encodeClientHello(3840, 2160, codecs, initialViewport));
    this.#stallWatchdog = setInterval(() => this.#checkStall(), 2000);
  }

  get active(): boolean {
    return this.#active;
  }

  sendViewport(vp: ViewportParams): void {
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
    this.#clearWatchdogs();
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
        if (msg.v < 2) {
          this.#fallback("version_mismatch");
        }
        return;
      case "status":
        if (msg.state === "rfb_only") {
          this.#setActive(false, msg.reason);
        }
        return;
      case "stats":
        this.#lastStats = msg;
        this.#emitTelemetry();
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

  #configureDecoder(cfg: VideoConfigMsg): boolean {
    if (!this.#decoder || this.#decoder.state === "closed") {
      try {
        this.#decoder = new VideoDecoder({
          output: (frame) => this.#onDecodedFrame(frame),
          error: () => this.#onDecoderError(),
        });
      } catch {
        return false;
      }
    }
    const base: VideoDecoderConfig = {
      codec: cfg.codecString,
      description: cfg.description,
      codedWidth: cfg.width,
      codedHeight: cfg.height,
      optimizeForLatency: true,
    };
    // Omit explicit `colorSpace` override so Android MediaCodec / Chrome use the bitstream's own
    // BT.709 / sRGB VUI headers instead of rejecting `iec61966-2-1` on hardware profiles.
    for (const hw of ["prefer-hardware", "no-preference"] as const) {
      try {
        this.#decoder.configure({ ...base, hardwareAcceleration: hw });
        this.#waitingKeyframe = true;
        return true;
      } catch {
        // Try softer hardware acceleration preference before giving up.
      }
    }
    return false;
  }

  #onConfig(cfg: VideoConfigMsg): void {
    this.#config = cfg;
    this.#displayW = cfg.displayW || cfg.width;
    this.#displayH = cfg.displayH || cfg.height;
    if (!this.#configureDecoder(cfg)) {
      if (cfg.codec === VIDEO_CODEC.HEVC) {
        this.#failHevc();
      } else {
        rememberShortBackoff();
        this.#fallback("unsupported_decoder");
      }
    }
  }

  #onDecoderError(): void {
    if (this.#closed) return;
    this.#decoderErrors++;
    // If HEVC fails before producing any frames, fall back cleanly to H.264 on a fresh channel.
    if (this.#config?.codec === VIDEO_CODEC.HEVC && this.#framesDecoded === 0) {
      this.#failHevc();
      return;
    }
    if (this.#decoderErrors > 6) {
      this.#fallback("decoder_error");
      return;
    }
    // WebCodecs closes the decoder upon error: immediately rebuild from cached CONFIG and ask for an IDR.
    this.#closeDecoder();
    if (this.#config && this.#configureDecoder(this.#config)) {
      try {
        this.channel.send(encodeKeyframeRequest(true));
      } catch {}
    } else {
      this.#fallback("decoder_error");
    }
  }

  #onFrame(frame: VideoFrameMsg): void {
    // Immediate receipt ACK gives the Mac true network RTT for BDP in-flight sizing, even if the
    // decoder is still waiting for a keyframe or busy decoding the previous frame.
    try {
      this.channel.send(encodeVideoAck(frame.seq, this.#lastDecodeMs));
    } catch {}

    if (!this.#decoder || this.#decoder.state !== "configured") {
      if (this.#config && this.#configureDecoder(this.#config)) {
        try {
          this.channel.send(encodeKeyframeRequest(true));
        } catch {}
      }
      return;
    }
    if (this.#waitingKeyframe && !frame.keyframe) return;
    this.#waitingKeyframe = false;
    this.#framesReceived++;
    if (this.#framesDecoded === 0 && !this.#startupWatchdog) {
      this.#startupWatchdog = setTimeout(() => {
        this.#startupWatchdog = null;
        if (!this.#closed && this.#framesDecoded === 0 && this.#framesReceived >= 2) {
          if (this.#config?.codec === VIDEO_CODEC.HEVC) {
            this.#failHevc();
          } else {
            rememberShortBackoff();
            this.#fallback("unsupported_decoder");
          }
        }
      }, 2500);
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
      this.#onDecoderError();
    }
  }

  #onDecodedFrame(videoFrame: VideoFrame): void {
    try {
      if (this.#closed) return;
      this.#framesDecoded++;
      this.#decoderErrors = 0;
      this.#lastDecodedAt = performance.now();
      if (this.#startupWatchdog) {
        clearTimeout(this.#startupWatchdog);
        this.#startupWatchdog = null;
      }
      const meta = this.#pendingMeta.get(videoFrame.timestamp);
      if (meta) {
        this.#pendingMeta.delete(videoFrame.timestamp);
        if (meta.seq > this.#lastDecodedSeq) this.#lastDecodedSeq = meta.seq;
        const dms = Math.max(0, performance.now() - meta.enqueuedAt);
        this.#lastDecodeMs = this.#lastDecodeMs * 0.7 + dms * 0.3;
      }
      const dw = this.#displayW || videoFrame.displayWidth || 1;
      const dh = this.#displayH || videoFrame.displayHeight || 1;
      const placement: VideoFramePlacement =
        meta && meta.isRoi && meta.roiW > 0 && meta.roiH > 0
          ? {
              normX: meta.roiX / dw,
              normY: meta.roiY / dh,
              normW: meta.roiW / dw,
              normH: meta.roiH / dh,
              srcW: videoFrame.displayWidth,
              srcH: videoFrame.displayHeight,
            }
          : {
              normX: 0,
              normY: 0,
              normW: 1,
              normH: 1,
              srcW: videoFrame.displayWidth,
              srcH: videoFrame.displayHeight,
            };
      const drawn = this.canvas.drawVideo(videoFrame, placement, false);
      if (drawn && !this.#active) this.#setActive(true);
    } finally {
      videoFrame.close();
    }
  }

  async #onPatch(patch: VideoPatchMsg): Promise<void> {
    if (this.#closed || !this.#active || patch.fmt !== 1) return;
    if (patch.gen !== this.#currentGen && this.#currentGen !== 0) return;
    if (patch.afterSeq > 0 && patch.afterSeq < this.#lastDecodedSeq) return;
    if (typeof createImageBitmap !== "function") return;
    try {
      const bitmap = await createImageBitmap(new Blob([patch.data as BlobPart], { type: "image/png" }));
      try {
        // Re-check after async decode so an older PNG patch never overwrites a newer video frame.
        if (this.#closed || !this.#active) return;
        if (patch.afterSeq > 0 && patch.afterSeq < this.#lastDecodedSeq) return;
        const dw = this.#displayW || patch.w || 1;
        const dh = this.#displayH || patch.h || 1;
        this.canvas.drawVideo(
          bitmap,
          {
            normX: patch.x / dw,
            normY: patch.y / dh,
            normW: patch.w / dw,
            normH: patch.h / dh,
            srcW: bitmap.width,
            srcH: bitmap.height,
          },
          true,
        );
      } finally {
        bitmap.close();
      }
    } catch {
      // Ignore transient decode failure on optional static refinement patch.
    }
  }

  #checkStall(): void {
    if (this.#closed || !this.#active) return;
    if (this.#pendingMeta.size >= 8 && performance.now() - this.#lastDecodedAt > 4000) {
      this.#fallback("decoder_stalled");
    }
  }

  #emitTelemetry(): void {
    const s = this.#lastStats;
    const cfg = this.#config;
    if (!s && !cfg) return;
    this.callbacks.onTelemetry({
      codec: s?.codec ?? cfg?.codecName ?? "h264",
      width: s?.width || cfg?.width || 0,
      height: s?.height || cfg?.height || 0,
      fps: s?.fps ?? 0,
      bitrateKbps: s?.bitrateKbps ?? 0,
      rttMs: s?.rttMs ?? 0,
      decodeMs: Math.round(this.#lastDecodeMs),
      dropped: s?.dropped ?? 0,
      mode: s?.mode ?? "direct",
    });
  }

  #failHevc(): void {
    this.close();
    this.callbacks.onHevcFailed();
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

  #clearWatchdogs(): void {
    if (this.#startupWatchdog) clearTimeout(this.#startupWatchdog);
    this.#startupWatchdog = null;
    if (this.#stallWatchdog) clearInterval(this.#stallWatchdog);
    this.#stallWatchdog = null;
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
