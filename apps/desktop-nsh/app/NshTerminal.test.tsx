/** How `NshTerminal` talks to the runtime: typed text out as base64, the stream's base64 frames in, skipped where already shown, decoded as one text, and colours reported for OSC queries. */
import { expect, test } from "nsh/test";
import { bytesOf, encode, terminalColorsOf, unseen } from "./src/NshTerminal";

test("text goes to the pty as UTF-8 in base64", () => {
  expect(encode("ls\r")).toBe("bHMN");
  expect(encode("中")).toBe("5Lit");
  expect(encode("")).toBe("");
});

test("a frame's base64 is its bytes", () => {
  expect([...bytesOf("5Lit")]).toEqual([0xe4, 0xb8, 0xad]);
  expect([...bytesOf("bHMN")]).toEqual([0x6c, 0x73, 0x0d]);
  expect(bytesOf("").length).toBe(0);
});

test("frames already on the screen are dropped and overlaps trimmed", () => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  const text = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : null);
  expect(text(unseen(10, 0, bytes("0123456789")))).toBe(null);
  expect(text(unseen(10, 5, bytes("56789abc")))).toBe("abc");
  expect(text(unseen(10, 10, bytes("abc")))).toBe("abc");
  expect(text(unseen(10, 20, bytes("xyz")))).toBe("xyz");
});

test("a character split across two frames comes out whole", () => {
  const decoder = new TextDecoder();
  const zhong = bytesOf("5Lit");
  expect(decoder.decode(zhong.subarray(0, 2), { stream: true })).toBe("");
  expect(decoder.decode(zhong.subarray(2), { stream: true })).toBe("中");
});

test("reported OSC colours follow active tokens and pick ANSI polarity from the pane ground", () => {
  const light = terminalColorsOf({ dark: false, ink: "#3b2f2fff", pane: "#fdf6e3ff", brand: "#7040c0ff" });
  expect(light.foreground).toBe("#3b2f2f");
  expect(light.background).toBe("#fdf6e3");
  expect(light.cursor).toBe("#7040c0");
  expect(light.palette?.[1]).toBe("#c62828");

  const inverted = terminalColorsOf({ dark: false, ink: "#c0caf5ff", pane: "#1a1b26ff", brand: "#7aa2f7ff" });
  expect(inverted.foreground).toBe("#c0caf5");
  expect(inverted.background).toBe("#1a1b26");
  expect(inverted.palette?.[1]).toBe("#ef6b6b");

  const transparentPane = terminalColorsOf({ dark: true, ink: "#eef2f3ff", pane: "#00000000", brand: "#45b0c3ff" });
  expect(transparentPane.background).toBe("#192125");
  expect(transparentPane.palette?.[1]).toBe("#ef6b6b");
});
