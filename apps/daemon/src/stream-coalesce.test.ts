import { describe, expect, test } from "bun:test";
import { PartialCoalescer } from "./stream-coalesce";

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
