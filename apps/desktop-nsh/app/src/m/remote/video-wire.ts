/**
 * Pure binary wire codec for `video-v1` / in-band `v: 2` (`real-bot-screen` <-> phone).
 *
 * Frame layout: `[type:u8][len:u32be][payload]`. Because WebRTC data channels chunk at 16 KiB and
 * Noise tunnels chunk at ~32 KiB, `VideoFrameReader` reassembles arbitrary byte boundaries and
 * skips unknown message types cleanly for forward compatibility.
 */

export const VIDEO_TYPE = {
  // Downlink: Mac -> Phone
  HELLO: 0x01,
  STATUS: 0x02,
  CONFIG: 0x03,
  FRAME: 0x04,
  CURSOR_SHAPE: 0x05,
  CURSOR_POS: 0x06,
  PATCH: 0x07,
  STATS: 0x08,
  // Uplink: Phone -> Mac
  CLIENT_HELLO: 0x11,
  ACK: 0x12,
  VIEWPORT: 0x13,
  KEYFRAME: 0x14,
  STOP: 0x15,
} as const;

export const VIDEO_CODEC = {
  H264: 1,
  HEVC: 2,
} as const;

export type VideoStatus = {
  state: "starting" | "video" | "rfb_only";
  reason?: string;
};

export type VideoStatsMsg = {
  type: "stats";
  fps: number;
  dropped: number;
  bitrateKbps: number;
  inFlight: number;
  rttMs: number;
  codec: string;
  width: number;
  height: number;
  mode: string;
  pendingKB: number;
};

export type VideoConfigMsg = {
  type: "config";
  codec: number;
  codecName: "h264" | "hevc";
  codecString: string;
  displayId: number;
  gen: number;
  width: number;
  height: number;
  displayW: number;
  displayH: number;
  colorSpace: number;
  description: Uint8Array;
  /** Alias for compatibility with older callers/tests. */
  avcC: Uint8Array;
};

export type VideoFrameMsg = {
  type: "frame";
  seq: number;
  gen: number;
  ptsUs: number;
  keyframe: boolean;
  isRoi: boolean;
  roiX: number;
  roiY: number;
  roiW: number;
  roiH: number;
  payload: Uint8Array;
};

export type VideoCursorShapeMsg = {
  type: "cursor_shape";
  cursorId: number;
  w: number;
  h: number;
  hotX: number;
  hotY: number;
  rgba: Uint8Array;
};

export type VideoCursorPosMsg = {
  type: "cursor_pos";
  cursorId: number;
  x: number;
  y: number;
  visible: boolean;
  onDisplay: boolean;
};

export type VideoPatchMsg = {
  type: "patch";
  gen: number;
  afterSeq: number;
  x: number;
  y: number;
  w: number;
  h: number;
  fmt: number;
  data: Uint8Array;
};

export type VideoDownlink =
  | { type: "hello"; v: number; codecs: string[]; mode?: string; maxWidth?: number; maxHeight?: number }
  | ({ type: "status" } & VideoStatus)
  | VideoConfigMsg
  | VideoFrameMsg
  | VideoCursorShapeMsg
  | VideoCursorPosMsg
  | VideoPatchMsg
  | VideoStatsMsg;

export type ViewportParams = {
  gen: number;
  displayId: number;
  targetW: number;
  targetH: number;
  roiX: number;
  roiY: number;
  roiW: number;
  roiH: number;
  maxBitrateKbps: number;
  maxFps: number;
  showCursor?: boolean;
};

const MAX_DOWNLINK_FRAME = 6 * 1024 * 1024;

/** Derives an RFC 6381 `avc1.PPCCLL` codec string from an AVCDecoderConfigurationRecord (`avcC`). */
export function avcCodecString(avcC: Uint8Array): string {
  if (avcC.length < 4) return "avc1.640028";
  const hex = (b: number) => b.toString(16).padStart(2, "0");
  return `avc1.${hex(avcC[1]!)}${hex(avcC[2]!)}${hex(avcC[3]!)}`;
}

function reverseBits32(n: number): number {
  let x = n >>> 0;
  let r = 0;
  for (let i = 0; i < 32; i++) {
    r = ((r << 1) | (x & 1)) >>> 0;
    x >>>= 1;
  }
  return r >>> 0;
}

/**
 * Derives an RFC 6381 / WebCodecs `hvc1.*` codec string from an HEVCDecoderConfigurationRecord (`hvcC`).
 * Per ISO/IEC 14496-15: general_profile_compatibility_flags is bit-reversed in hex, level is decimal,
 * and trailing zero constraint indicator bytes are stripped.
 */
export function hevcCodecString(hvcC: Uint8Array): string {
  if (hvcC.length < 13) return "hvc1.1.6.L120.b0";
  const b1 = hvcC[1]!;
  const profileSpace = (b1 >>> 6) & 0x03;
  const tierFlag = (b1 >>> 5) & 0x01;
  const profileIdc = b1 & 0x1f;
  const spacePrefix = profileSpace === 1 ? "A" : profileSpace === 2 ? "B" : profileSpace === 3 ? "C" : "";
  const compatRaw =
    ((hvcC[2]! << 24) | (hvcC[3]! << 16) | (hvcC[4]! << 8) | hvcC[5]!) >>> 0;
  const compatHex = reverseBits32(compatRaw).toString(16).toUpperCase();
  const tier = tierFlag ? "H" : "L";
  const level = hvcC[12]!;
  const constraints: number[] = [hvcC[6]!, hvcC[7]!, hvcC[8]!, hvcC[9]!, hvcC[10]!, hvcC[11]!];
  while (constraints.length > 1 && constraints[constraints.length - 1] === 0) {
    constraints.pop();
  }
  const constraintSuffix = constraints.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join(".");
  return `hvc1.${spacePrefix}${profileIdc}.${compatHex}.${tier}${level}.${constraintSuffix}`;
}

export function encodeVideoFrame(type: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + payload.length);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, payload.length, false);
  out.set(payload, 5);
  return out;
}

export function encodeClientHello(
  maxWidth: number,
  maxHeight: number,
  codecs: string[] = ["h264"],
  viewport?: ViewportParams,
): Uint8Array {
  const body: Record<string, unknown> = { v: 2, codecs, maxWidth, maxHeight };
  if (viewport) {
    body.viewport = {
      gen: viewport.gen >>> 0,
      displayId: viewport.displayId >>> 0,
      targetW: Math.max(128, Math.min(3840, Math.round(viewport.targetW) & ~1)),
      targetH: Math.max(128, Math.min(3840, Math.round(viewport.targetH) & ~1)),
      roiX: viewport.roiX,
      roiY: viewport.roiY,
      roiW: viewport.roiW,
      roiH: viewport.roiH,
      maxBitrateKbps: viewport.maxBitrateKbps >>> 0,
      maxFps: Math.max(5, Math.min(60, Math.round(viewport.maxFps))),
      showCursor: viewport.showCursor ?? true,
    };
  }
  const json = new TextEncoder().encode(JSON.stringify(body));
  return encodeVideoFrame(VIDEO_TYPE.CLIENT_HELLO, json);
}

export function encodeVideoAck(seq: number, decodeMs: number): Uint8Array {
  const payload = new Uint8Array(6);
  const dv = new DataView(payload.buffer);
  dv.setUint32(0, seq >>> 0, false);
  dv.setUint16(4, Math.min(0xffff, Math.max(0, Math.round(decodeMs))), false);
  return encodeVideoFrame(VIDEO_TYPE.ACK, payload);
}

export function encodeViewport(vp: ViewportParams): Uint8Array {
  const payload = new Uint8Array(34);
  const dv = new DataView(payload.buffer);
  dv.setUint32(0, vp.gen >>> 0, false);
  dv.setUint32(4, vp.displayId >>> 0, false);
  dv.setUint16(8, Math.max(128, Math.min(3840, Math.round(vp.targetW) & ~1)), false);
  dv.setUint16(10, Math.max(128, Math.min(3840, Math.round(vp.targetH) & ~1)), false);
  dv.setFloat32(12, vp.roiX, false);
  dv.setFloat32(16, vp.roiY, false);
  dv.setFloat32(20, vp.roiW, false);
  dv.setFloat32(24, vp.roiH, false);
  dv.setUint32(28, vp.maxBitrateKbps >>> 0, false);
  payload[32] = Math.max(5, Math.min(60, Math.round(vp.maxFps)));
  payload[33] = vp.showCursor === false ? 0 : 1;
  return encodeVideoFrame(VIDEO_TYPE.VIEWPORT, payload);
}

export function encodeKeyframeRequest(decoderError = false): Uint8Array {
  return encodeVideoFrame(VIDEO_TYPE.KEYFRAME, Uint8Array.of(decoderError ? 1 : 0));
}

export function encodeVideoStop(): Uint8Array {
  return encodeVideoFrame(VIDEO_TYPE.STOP, new Uint8Array(0));
}

export function parseDownlink(type: number, payload: Uint8Array): VideoDownlink | null {
  const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  switch (type) {
    case VIDEO_TYPE.HELLO: {
      try {
        const obj = JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>;
        return {
          type: "hello",
          v: Number(obj.v ?? 1),
          codecs: Array.isArray(obj.codecs) ? obj.codecs.map(String) : ["h264"],
          mode: typeof obj.mode === "string" ? obj.mode : undefined,
          maxWidth: typeof obj.maxWidth === "number" ? obj.maxWidth : undefined,
          maxHeight: typeof obj.maxHeight === "number" ? obj.maxHeight : undefined,
        };
      } catch {
        return null;
      }
    }
    case VIDEO_TYPE.STATUS: {
      try {
        const obj = JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>;
        const state = obj.state === "video" || obj.state === "starting" || obj.state === "rfb_only" ? obj.state : "rfb_only";
        return { type: "status", state, ...(typeof obj.reason === "string" ? { reason: obj.reason } : {}) };
      } catch {
        return null;
      }
    }
    case VIDEO_TYPE.STATS: {
      try {
        const obj = JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>;
        return {
          type: "stats",
          fps: Number(obj.fps ?? 0),
          dropped: Number(obj.dropped ?? 0),
          bitrateKbps: Number(obj.bitrateKbps ?? 0),
          inFlight: Number(obj.inFlight ?? 0),
          rttMs: Number(obj.rttMs ?? 0),
          codec: typeof obj.codec === "string" ? obj.codec : "h264",
          width: Number(obj.width ?? 0),
          height: Number(obj.height ?? 0),
          mode: typeof obj.mode === "string" ? obj.mode : "direct",
          pendingKB: Number(obj.pendingKB ?? 0),
        };
      } catch {
        return null;
      }
    }
    case VIDEO_TYPE.CONFIG: {
      if (payload.byteLength < 20) return null;
      const codec = payload[0]!;
      const displayId = dv.getUint32(1, false);
      const gen = dv.getUint32(5, false);
      const width = dv.getUint16(9, false);
      const height = dv.getUint16(11, false);
      const displayW = dv.getUint16(13, false);
      const displayH = dv.getUint16(15, false);
      const colorSpace = payload[17]!;
      const descLen = dv.getUint16(18, false);
      if (payload.byteLength < 20 + descLen) return null;
      const description = payload.slice(20, 20 + descLen);
      const isHevc = codec === VIDEO_CODEC.HEVC;
      const codecString = isHevc ? hevcCodecString(description) : avcCodecString(description);
      return {
        type: "config",
        codec,
        codecName: isHevc ? "hevc" : "h264",
        codecString,
        displayId,
        gen,
        width,
        height,
        displayW,
        displayH,
        colorSpace,
        description,
        avcC: description,
      };
    }
    case VIDEO_TYPE.FRAME: {
      if (payload.byteLength < 25) return null;
      const seq = dv.getUint32(0, false);
      const gen = dv.getUint32(4, false);
      const ptsHi = dv.getUint32(8, false);
      const ptsLo = dv.getUint32(12, false);
      const ptsUs = ptsHi * 0x1_0000_0000 + ptsLo;
      const flags = payload[16]!;
      const roiX = dv.getUint16(17, false);
      const roiY = dv.getUint16(19, false);
      const roiW = dv.getUint16(21, false);
      const roiH = dv.getUint16(23, false);
      return {
        type: "frame",
        seq,
        gen,
        ptsUs,
        keyframe: (flags & 1) !== 0,
        isRoi: (flags & 2) !== 0,
        roiX,
        roiY,
        roiW,
        roiH,
        payload: payload.slice(25),
      };
    }
    case VIDEO_TYPE.CURSOR_SHAPE: {
      if (payload.byteLength < 12) return null;
      const cursorId = dv.getUint32(0, false);
      const w = dv.getUint16(4, false);
      const h = dv.getUint16(6, false);
      const hotX = dv.getUint16(8, false);
      const hotY = dv.getUint16(10, false);
      const rgba = payload.slice(12);
      if (rgba.byteLength < w * h * 4) return null;
      return { type: "cursor_shape", cursorId, w, h, hotX, hotY, rgba };
    }
    case VIDEO_TYPE.CURSOR_POS: {
      if (payload.byteLength < 9) return null;
      const cursorId = dv.getUint32(0, false);
      const x = dv.getUint16(4, false);
      const y = dv.getUint16(6, false);
      const flags = payload[8]!;
      return { type: "cursor_pos", cursorId, x, y, visible: (flags & 1) !== 0, onDisplay: (flags & 2) !== 0 };
    }
    case VIDEO_TYPE.PATCH: {
      if (payload.byteLength < 17) return null;
      const gen = dv.getUint32(0, false);
      const afterSeq = dv.getUint32(4, false);
      const x = dv.getUint16(8, false);
      const y = dv.getUint16(10, false);
      const w = dv.getUint16(12, false);
      const h = dv.getUint16(14, false);
      const fmt = payload[16]!;
      return { type: "patch", gen, afterSeq, x, y, w, h, fmt, data: payload.slice(17) };
    }
    default:
      return null;
  }
}

/** Reassembles length-prefixed `video-v1` frames across arbitrary chunk boundaries. */
export class VideoFrameReader {
  #buf = new Uint8Array(0);
  #broken = false;

  push(chunk: Uint8Array, onMessage: (msg: VideoDownlink) => void): boolean {
    if (this.#broken || chunk.byteLength === 0) return !this.#broken;
    const merged = new Uint8Array(this.#buf.byteLength + chunk.byteLength);
    merged.set(this.#buf, 0);
    merged.set(chunk, this.#buf.byteLength);
    this.#buf = merged;
    let off = 0;
    while (off + 5 <= this.#buf.byteLength) {
      const type = this.#buf[off]!;
      const len = new DataView(this.#buf.buffer, this.#buf.byteOffset + off + 1, 4).getUint32(0, false);
      if (len > MAX_DOWNLINK_FRAME) {
        this.#broken = true;
        this.#buf = new Uint8Array(0);
        return false;
      }
      if (off + 5 + len > this.#buf.byteLength) break;
      const payload = this.#buf.subarray(off + 5, off + 5 + len);
      off += 5 + len;
      const msg = parseDownlink(type, payload);
      if (msg) onMessage(msg);
    }
    if (off > 0) this.#buf = this.#buf.slice(off);
    return true;
  }

  reset(): void {
    this.#buf = new Uint8Array(0);
    this.#broken = false;
  }
}
