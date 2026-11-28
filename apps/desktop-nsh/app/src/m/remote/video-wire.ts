/**
 * Pure binary wire codec for `video-v1` (`real-bot-screen` <-> phone).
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
  // Uplink: Phone -> Mac
  CLIENT_HELLO: 0x11,
  ACK: 0x12,
  VIEWPORT: 0x13,
  KEYFRAME: 0x14,
  STOP: 0x15,
} as const;

export type VideoStatus = {
  state: "starting" | "video" | "rfb_only";
  reason?: string;
};

export type VideoConfigMsg = {
  type: "config";
  codec: number;
  codecString: string;
  displayId: number;
  gen: number;
  width: number;
  height: number;
  displayW: number;
  displayH: number;
  colorSpace: number;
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
  | VideoPatchMsg;

const MAX_DOWNLINK_FRAME = 4 * 1024 * 1024;

/** Derives an RFC 6381 `avc1.PPCCLL` codec string from an AVCDecoderConfigurationRecord (`avcC`). */
export function avcCodecString(avcC: Uint8Array): string {
  if (avcC.length < 4) return "avc1.640028";
  const hex = (b: number) => b.toString(16).padStart(2, "0");
  return `avc1.${hex(avcC[1]!)}${hex(avcC[2]!)}${hex(avcC[3]!)}`;
}

export function encodeVideoFrame(type: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + payload.length);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, payload.length, false);
  out.set(payload, 5);
  return out;
}

export function encodeClientHello(maxWidth: number, maxHeight: number): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify({ v: 1, codecs: ["h264"], maxWidth, maxHeight }));
  return encodeVideoFrame(VIDEO_TYPE.CLIENT_HELLO, json);
}

export function encodeVideoAck(seq: number, decodeMs: number): Uint8Array {
  const payload = new Uint8Array(6);
  const dv = new DataView(payload.buffer);
  dv.setUint32(0, seq >>> 0, false);
  dv.setUint16(4, Math.min(0xffff, Math.max(0, Math.round(decodeMs))), false);
  return encodeVideoFrame(VIDEO_TYPE.ACK, payload);
}

export function encodeViewport(vp: {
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
}): Uint8Array {
  const payload = new Uint8Array(33);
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
      const avcCLen = dv.getUint16(18, false);
      if (payload.byteLength < 20 + avcCLen) return null;
      const avcC = payload.slice(20, 20 + avcCLen);
      return { type: "config", codec, codecString: avcCodecString(avcC), displayId, gen, width, height, displayW, displayH, colorSpace, avcC };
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
      if (payload.byteLength < 13) return null;
      const gen = dv.getUint32(0, false);
      const x = dv.getUint16(4, false);
      const y = dv.getUint16(6, false);
      const w = dv.getUint16(8, false);
      const h = dv.getUint16(10, false);
      const fmt = payload[12]!;
      return { type: "patch", gen, x, y, w, h, fmt, data: payload.slice(13) };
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
