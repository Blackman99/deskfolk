import { expect, test } from "bun:test";
import {
  avcCodecString,
  encodeClientHello,
  encodeKeyframeRequest,
  encodeVideoAck,
  encodeVideoFrame,
  encodeViewport,
  VIDEO_TYPE,
  VideoFrameReader,
  type VideoDownlink,
} from "./video-wire.ts";

test("avcCodecString extracts profile/constraints/level from avcC", () => {
  expect(avcCodecString(new Uint8Array([1, 0x64, 0x00, 0x2a, 0xff]))).toBe("avc1.64002a");
  expect(avcCodecString(new Uint8Array([1, 0x42, 0xe0, 0x1f]))).toBe("avc1.42e01f");
});

test("VideoFrameReader reassembles split chunks and skips unknown types", () => {
  const reader = new VideoFrameReader();
  const seen: VideoDownlink[] = [];

  const hello = encodeVideoFrame(VIDEO_TYPE.HELLO, new TextEncoder().encode(JSON.stringify({ v: 1, codecs: ["h264"], mode: "direct" })));
  const unknown = encodeVideoFrame(0x7f, new Uint8Array([1, 2, 3, 4]));
  const posPayload = new Uint8Array(9);
  const dv = new DataView(posPayload.buffer);
  dv.setUint32(0, 7, false);
  dv.setUint16(4, 1234, false);
  dv.setUint16(6, 567, false);
  posPayload[8] = 3; // visible + onDisplay
  const cursorPos = encodeVideoFrame(VIDEO_TYPE.CURSOR_POS, posPayload);

  const wire = new Uint8Array(hello.length + unknown.length + cursorPos.length);
  wire.set(hello, 0);
  wire.set(unknown, hello.length);
  wire.set(cursorPos, hello.length + unknown.length);

  // Feed 3 bytes at a time to stress frame reassembly.
  for (let i = 0; i < wire.length; i += 3) {
    expect(reader.push(wire.subarray(i, Math.min(wire.length, i + 3)), (m) => seen.push(m))).toBe(true);
  }
  expect(seen).toEqual([
    { type: "hello", v: 1, codecs: ["h264"], mode: "direct", maxWidth: undefined, maxHeight: undefined },
    { type: "cursor_pos", cursorId: 7, x: 1234, y: 567, visible: true, onDisplay: true },
  ]);
});

test("uplink encoders match binary wire layout", () => {
  const ack = encodeVideoAck(42, 7.4);
  expect(ack[0]).toBe(VIDEO_TYPE.ACK);
  expect(new DataView(ack.buffer).getUint32(1, false)).toBe(6);
  expect(new DataView(ack.buffer).getUint32(5, false)).toBe(42);
  expect(new DataView(ack.buffer).getUint16(9, false)).toBe(7);

  const vp = encodeViewport({ gen: 3, displayId: 1, targetW: 1921, targetH: 1081, roiX: 0.25, roiY: 0.5, roiW: 0.5, roiH: 0.25, maxBitrateKbps: 6000, maxFps: 60 });
  expect(vp[0]).toBe(VIDEO_TYPE.VIEWPORT);
  expect(new DataView(vp.buffer).getUint32(1, false)).toBe(33);
  // Target dimensions rounded to even integers for VideoToolbox.
  expect(new DataView(vp.buffer).getUint16(13, false)).toBe(1920);
  expect(new DataView(vp.buffer).getUint16(15, false)).toBe(1080);

  expect(encodeClientHello(1920, 1080)[0]).toBe(VIDEO_TYPE.CLIENT_HELLO);
  expect(encodeKeyframeRequest(true)[5]).toBe(1);
});
