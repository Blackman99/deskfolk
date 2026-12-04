import { expect, test } from "bun:test";
import { deepEqual } from "./deep-equal.ts";

test("deepEqual matches primitives, arrays, nested objects, and JSON undefined semantics", () => {
  expect(deepEqual(1, 1)).toBe(true);
  expect(deepEqual(1, 2)).toBe(false);
  expect(deepEqual(null, null)).toBe(true);
  expect(deepEqual(null, {})).toBe(false);
  expect(deepEqual([1, { a: "x", b: [2, 3] }], [1, { a: "x", b: [2, 3] }])).toBe(true);
  expect(deepEqual([1, { a: "x", b: [2, 3] }], [1, { a: "x", b: [2, 4] }])).toBe(false);
  expect(deepEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
  expect(deepEqual({ a: 1 }, { a: 1, b: undefined })).toBe(true);
  expect(deepEqual({ a: 1, b: null }, { a: 1 })).toBe(false);
  expect(deepEqual([1, 2], { 0: 1, 1: 2 })).toBe(false);
});
