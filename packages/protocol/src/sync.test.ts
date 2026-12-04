import { expect, test } from "bun:test";
import { decodeBinaryStreamFrame, encodeBinaryStreamFrame } from "./sync.ts";

test("binary stream frame round-trips payload, offset, skipped and closed without base64", () => {
  const payload = new Uint8Array([0x1b, 0x5b, 0x33, 0x31, 0x6d, 0x00, 0xff]);
  const encoded = encodeBinaryStreamFrame({ id: "01TERM:call-1", offset: 4096, bytes: payload, skipped: 128, closed: true });
  const decoded = decodeBinaryStreamFrame(encoded);
  expect(decoded).not.toBeNull();
  expect(decoded!.type).toBe("stream");
  expect(decoded!.id).toBe("01TERM:call-1");
  expect(decoded!.offset).toBe(4096);
  expect(decoded!.skipped).toBe(128);
  expect(decoded!.closed).toBe(true);
  expect(decoded!.data).toBe("");
  expect(Array.from(decoded!.rawBytes!)).toEqual(Array.from(payload));
});

test("decodeBinaryStreamFrame rejects truncated or malformed buffers", () => {
  expect(decodeBinaryStreamFrame(new Uint8Array(4))).toBeNull();
  const badMagic = encodeBinaryStreamFrame({ id: "a", offset: 0, bytes: new Uint8Array(0) });
  badMagic[0] = 0x02;
  expect(decodeBinaryStreamFrame(badMagic)).toBeNull();
});
