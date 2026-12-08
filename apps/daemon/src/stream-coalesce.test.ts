import { describe, expect, test } from "bun:test";
import { clipTailCodePoints, PartialCoalescer } from "./stream-coalesce";

describe("clipTailCodePoints", () => {
  test("returns text unchanged when within code-point limit, including surrogate pairs", () => {
    expect(clipTailCodePoints("hello", 5)).toBe("hello");
    // 4 emoji = 8 UTF-16 units but only 4 code points: must not truncate at max = 4.
    expect(clipTailCodePoints("😀😁😂😃", 4)).toBe("😀😁😂😃");
  });

  test("keeps the live tail without splitting surrogate pairs so long streams keep updating", () => {
    expect(clipTailCodePoints("abcdef", 4)).toBe("…cdef");
    expect(clipTailCodePoints("😀😁😂😃😄", 3)).toBe("…😂😃😄");
    const base = "a".repeat(8_000);
    const first = clipTailCodePoints(`${base}X`, 8_000);
    const second = clipTailCodePoints(`${base}XY`, 8_000);
    expect(first).not.toBe(second);
    expect(second.endsWith("XY")).toBe(true);
    expect(first.startsWith("…")).toBe(true);
  });
});

describe("PartialCoalescer", () => {
  test("flushes first chunk immediately and coalesces rapid chunks into one trailing flush", async () => {
    const emitted: Array<[string, string]> = [];
    const c = new PartialCoalescer<string, string>((k, v) => emitted.push([k, v]), 25);
    c.push("r1", "a");
    c.push("r1", "ab");
    c.push("r1", "abc");
    c.push("r1", "abcd");
    expect(emitted).toEqual([["r1", "a"]]);
    await new Promise((r) => setTimeout(r, 45));
    expect(emitted).toEqual([["r1", "a"], ["r1", "abcd"]]);
    c.cancelAll();
  });

  test("takePending merges pending partial into a non-partial write and cancels timer", async () => {
    const emitted: Array<[string, string]> = [];
    const c = new PartialCoalescer<string, string>((k, v) => emitted.push([k, v]), 40);
    c.push("r1", "first");
    c.push("r1", "second");
    const pending = c.takePending("r1");
    expect(pending).toEqual({ found: true, value: "second" });
    await new Promise((r) => setTimeout(r, 60));
    expect(emitted).toEqual([["r1", "first"]]);
    c.cancelAll();
  });

  test("cancel drops pending update so stale partial never overwrites terminal state", async () => {
    const emitted: Array<[string, string]> = [];
    const c = new PartialCoalescer<string, string>((k, v) => emitted.push([k, v]), 25);
    c.push("r1", "first");
    c.push("r1", "stale");
    c.cancel("r1");
    await new Promise((r) => setTimeout(r, 45));
    expect(emitted).toEqual([["r1", "first"]]);
  });
});
