import { describe, expect, test } from "bun:test";
import { LIVE_PAGE_ICONS } from "@real-bot/protocol";
import { ICONS } from "../icons.ts";

describe("live page icons (ADR 0120 addendum 2)", () => {
  test("every icon a page may name is one the app draws", () => {
    for (const name of LIVE_PAGE_ICONS) expect(Object.prototype.hasOwnProperty.call(ICONS, name)).toBe(true);
  });
});
