import { describe, expect, test } from "bun:test";
import type { LivePageFormField, LivePageFormNode } from "@real-bot/protocol";
import {
  coerceFieldValue,
  dateBounds,
  dayOf,
  fieldDefault,
  formStateKey,
  formVars,
  numericBounds,
  rangeKey,
  requiredFilled,
} from "./livepage-forms.ts";

const opts = [
  { value: "a", label: "甲" },
  { value: "b", label: "乙" },
];
const f = (input: LivePageFormField["input"], extra: Partial<LivePageFormField> = {}): LivePageFormField => ({
  id: "x",
  label: "X",
  input,
  ...extra,
});

describe("livepage-forms", () => {
  test("keys", () => {
    expect(formStateKey("f", "x")).toBe("form:f:x");
    expect(rangeKey("n", "age")).toBe("range:n:age");
  });

  test("defaults per input", () => {
    expect(fieldDefault(f("text"))).toBe("");
    expect(fieldDefault(f("text", { default: "hi" }))).toBe("hi");
    expect(fieldDefault(f("text", { default: 3 }))).toBe("");
    expect(fieldDefault(f("number"))).toBeNull();
    expect(fieldDefault(f("number", { default: 4 }))).toBe(4);
    expect(fieldDefault(f("slider", { min: 10, max: 20 }))).toBe(10);
    expect(fieldDefault(f("slider", { default: 99, max: 20 }))).toBe(20);
    expect(fieldDefault(f("switch"))).toBe(false);
    expect(fieldDefault(f("checkbox", { default: true }))).toBe(true);
    expect(fieldDefault(f("select", { options: opts }))).toBe("");
    expect(fieldDefault(f("select", { options: opts, default: "b" }))).toBe("b");
    expect(fieldDefault(f("radio", { options: opts }))).toBe("a");
    expect(fieldDefault(f("segmented", { options: opts, default: "zz" }))).toBe("a");
    expect(fieldDefault(f("multiselect", { options: opts, default: ["a", "zz"] }))).toEqual(["a"]);
    expect(fieldDefault(f("date", { default: "bad" }))).toBe("");
    expect(fieldDefault(f("time", { default: "09:30" }))).toBe("09:30");
  });

  test("coerce keeps fitting values and falls back otherwise", () => {
    expect(coerceFieldValue(f("text"), "abc")).toBe("abc");
    expect(coerceFieldValue(f("text"), 5)).toBe("");
    expect(coerceFieldValue(f("number", { default: 2 }), "x")).toBe(2);
    expect(coerceFieldValue(f("number"), null)).toBeNull();
    expect(coerceFieldValue(f("slider", { min: 0, max: 10 }), 50)).toBe(10);
    expect(coerceFieldValue(f("switch"), "yes")).toBe(false);
    expect(coerceFieldValue(f("radio", { options: opts }), "gone")).toBe("a");
    expect(coerceFieldValue(f("select", { options: opts }), "")).toBe("");
    expect(coerceFieldValue(f("multiselect", { options: opts }), ["b", "q"])).toEqual(["b"]);
    expect(coerceFieldValue(f("multiselect", { options: opts }), "b")).toEqual([]);
    expect(coerceFieldValue(f("date"), "2026-01-02")).toBe("2026-01-02");
    expect(coerceFieldValue(f("date"), "soon")).toBe("");
    expect(coerceFieldValue(f("text", { default: "d" }), undefined)).toBe("d");
  });

  test("required fields", () => {
    const node: LivePageFormNode = {
      type: "form",
      id: "f",
      fields: [f("text", { id: "t", required: true }), f("checkbox", { id: "c", required: true }), f("text", { id: "o" })],
    };
    expect(requiredFilled(node, {})).toBe(false);
    expect(requiredFilled(node, { t: "  ", c: true })).toBe(false);
    expect(requiredFilled(node, { t: "ok", c: false })).toBe(false);
    expect(requiredFilled(node, { t: "ok", c: true })).toBe(true);
  });

  test("formVars", () => {
    const node: LivePageFormNode = {
      type: "form",
      id: "f",
      fields: [
        f("select", { id: "s", options: opts }),
        f("multiselect", { id: "m", options: opts }),
        f("switch", { id: "w" }),
        f("number", { id: "n" }),
        f("date", { id: "d" }),
        f("text", { id: "t" }),
      ],
    };
    const values = { s: "b", m: ["a", "b"], w: true, n: 3.5, d: "2026-05-06", t: "hi" };
    expect(formVars(node, values, "zh")).toEqual({
      "form.s": "乙",
      "form.m": "甲、乙",
      "form.w": "是",
      "form.n": "3.5",
      "form.d": "2026-05-06",
      "form.t": "hi",
    });
    const en = formVars(node, { ...values, w: false, n: null }, "en");
    expect(en["form.m"]).toBe("甲, 乙");
    expect(en["form.w"]).toBe("no");
    expect(en["form.n"]).toBe("");
  });

  test("bounds", () => {
    const rows = [{ n: 3, d: "2026-02-01" }, { n: "7", d: "2026-01-15T10:00:00" }, { n: "x", d: "no" }];
    expect(numericBounds(rows, "n")).toEqual({ min: 3, max: 7 });
    expect(numericBounds(rows, "zz")).toBeNull();
    expect(dateBounds(rows, "d")).toEqual({ min: "2026-01-15", max: "2026-02-01" });
    expect(dateBounds([], "d")).toBeNull();
    expect(dayOf("2026-03-04 12:00")).toBe("2026-03-04");
    expect(dayOf("abc")).toBeNull();
  });
});
