import { expect, test } from "bun:test";
import {
  avcCodecString,
  encodeClientHello,
  encodeKeyframeRequest,
  encodeVideoAck,
  encodeVideoFrame,
  encodeViewport,
  hevcCodecString,
  VIDEO_CODEC,
  VIDEO_TYPE,
  VideoFrameReader,
  type VideoDownlink,
} from "./video-wire.ts";

test("avcCodecString and hevcCodecString extract RFC 6381 strings from real Apple VideoToolbox boxes", () => {
  expect(avcCodecString(new Uint8Array([1, 0x64, 0x00, 0x2a, 0xff]))).toBe("avc1.64002a");
  expect(avcCodecString(new Uint8Array([1, 0x42, 0xe0, 0x1f]))).toBe("avc1.42e01f");
  // Real hvcC prefix captured from Apple VideoToolbox HEVC hardware encoder (1920x1080 Main L4.1):
  // 01 01 60000000 b00000000000 7b f000fc
  const realHvcC = new Uint8Array([
    0x01, 0x01, 0x60, 0x00, 0x00, 0x00, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x7b, 0xf0, 0x00, 0xfc,
  ]);
  expect(hevcCodecString(realHvcC)).toBe("hvc1.1.6.L123.B0");
});

test("VideoFrameReader reassembles split chunks, parses STATS and v2 PATCH/CONFIG, and skips unknown types", () => {
  const reader = new VideoFrameReader();
  const seen: VideoDownlink[] = [];

  const hello = encodeVideoFrame(VIDEO_TYPE.HELLO, new TextEncoder().encode(JSON.stringify({ v: 2, codecs: ["hevc", "h264"], mode: "direct" })));
  const unknown = encodeVideoFrame(0x7f, new Uint8Array([1, 2, 3, 4]));
  const stats = encodeVideoFrame(
    VIDEO_TYPE.STATS,
    new TextEncoder().encode(JSON.stringify({ fps: 60, dropped: 0, bitrateKbps: 12400, inFlight: 2, rttMs: 6, codec: "hevc", width: 1170, height: 658, mode: "direct", pendingKB: 0 })),
  );
  const posPayload = new Uint8Array(9);
  const dv = new DataView(posPayload.buffer);
  dv.setUint32(0, 7, false);
  dv.setUint16(4, 1234, false);
  dv.setUint16(6, 567, false);
  posPayload[8] = 3;
  const cursorPos = encodeVideoFrame(VIDEO_TYPE.CURSOR_POS, posPayload);

  // v2 PATCH with afterSeq = 42
  const patchPayload = new Uint8Array(17 + 3);
  const pdv = new DataView(patchPayload.buffer);
  pdv.setUint32(0, 5, false);
  pdv.setUint32(4, 42, false);
  pdv.setUint16(8, 10, false);
  pdv.setUint16(10, 20, false);
  pdv.setUint16(12, 100, false);
  pdv.setUint16(14, 80, false);
  patchPayload[16] = 1;
  patchPayload.set([9, 8, 7], 17);
  const patch = encodeVideoFrame(VIDEO_TYPE.PATCH, patchPayload);

  // HEVC CONFIG
  const realHvcC = new Uint8Array([
    0x01, 0x01, 0x60, 0x00, 0x00, 0x00, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x7b, 0xf0, 0x00, 0xfc,
  ]);
  const cfgPayload = new Uint8Array(20 + realHvcC.length);
  const cdv = new DataView(cfgPayload.buffer);
  cfgPayload[0] = VIDEO_CODEC.HEVC;
  cdv.setUint32(1, 1, false);
  cdv.setUint32(5, 2, false);
  cdv.setUint16(9, 1170, false);
  cdv.setUint16(11, 658, false);
  cdv.setUint16(13, 5120, false);
  cdv.setUint16(15, 2880, false);
  cfgPayload[17] = 1;
  cdv.setUint16(18, realHvcC.length, false);
  cfgPayload.set(realHvcC, 20);
  const cfg = encodeVideoFrame(VIDEO_TYPE.CONFIG, cfgPayload);

  const parts = [hello, unknown, stats, cursorPos, patch, cfg];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const wire = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { wire.set(p, at); at += p.length; }

  for (let i = 0; i < wire.length; i += 3) {
    expect(reader.push(wire.subarray(i, Math.min(wire.length, i + 3)), (m) => seen.push(m))).toBe(true);
  }
  expect(seen.map((m) => m.type)).toEqual(["hello", "stats", "cursor_pos", "patch", "config"]);
  expect(seen[1]).toMatchObject({ type: "stats", fps: 60, bitrateKbps: 12400, codec: "hevc", rttMs: 6 });
  expect(seen[3]).toMatchObject({ type: "patch", gen: 5, afterSeq: 42, x: 10, y: 20, w: 100, h: 80 });
  expect(seen[4]).toMatchObject({ type: "config", codecName: "hevc", codecString: "hvc1.1.6.L123.B0", width: 1170, height: 658 });
});

test("uplink encoders match v2 binary wire layout", () => {
  const ack = encodeVideoAck(42, 7.4);
  expect(ack[0]).toBe(VIDEO_TYPE.ACK);
  expect(new DataView(ack.buffer).getUint32(1, false)).toBe(6);
  expect(new DataView(ack.buffer).getUint32(5, false)).toBe(42);
  expect(new DataView(ack.buffer).getUint16(9, false)).toBe(7);

  const vp = encodeViewport({ gen: 3, displayId: 1, targetW: 1921, targetH: 1081, roiX: 0.25, roiY: 0.5, roiW: 0.5, roiH: 0.25, maxBitrateKbps: 25000, maxFps: 60, showCursor: false });
  expect(vp[0]).toBe(VIDEO_TYPE.VIEWPORT);
  expect(new DataView(vp.buffer).getUint32(1, false)).toBe(34);
  expect(new DataView(vp.buffer).getUint16(13, false)).toBe(1920);
  expect(new DataView(vp.buffer).getUint16(15, false)).toBe(1080);
  expect(vp[38]).toBe(0);

  const ch = encodeClientHello(1920, 1080, ["hevc", "h264"], { gen: 1, displayId: 0, targetW: 1170, targetH: 2532, roiX: 0, roiY: 0, roiW: 1, roiH: 1, maxBitrateKbps: 25000, maxFps: 60, showCursor: true });
  expect(ch[0]).toBe(VIDEO_TYPE.CLIENT_HELLO);
  const parsedHello = JSON.parse(new TextDecoder().decode(ch.subarray(5))) as { v: number; codecs: string[]; viewport: { targetW: number } };
  expect(parsedHello.v).toBe(2);
  expect(parsedHello.codecs).toEqual(["hevc", "h264"]);
  expect(parsedHello.viewport.targetW).toBe(1170);

  expect(encodeKeyframeRequest(true)[5]).toBe(1);
});
