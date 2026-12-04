import { describe, expect, test } from "bun:test";
import type { FileDropItem, Message } from "@real-bot/protocol";
import {
  buildFileDropMessagesPath,
  formatMonthHeading,
  galleryGridMetrics,
  groupItemsByMonth,
  originDisplayLabel,
} from "./archive-model.ts";

describe("filedrop archive model", () => {
  test("builds query path with filters only when serverFilter is enabled", () => {
    expect(
      buildFileDropMessagesPath({
        limit: 50,
        category: "image",
        q: "invoice",
        origin: "remote",
        serverFilter: true,
      }),
    ).toBe("/v1/sessions/filedrop/messages?limit=50&category=image&q=invoice&origin=remote");

    expect(
      buildFileDropMessagesPath({
        limit: 50,
        category: "all",
        q: "  ",
        origin: "all",
        serverFilter: true,
      }),
    ).toBe("/v1/sessions/filedrop/messages?limit=50");

    // Older daemon fallback: omit filter params so remote whitelist never 422s.
    expect(
      buildFileDropMessagesPath({
        cursor: "2026-12-04T00:00:00.000Z|01ABCDEF",
        limit: 50,
        category: "link",
        q: "foo",
        origin: "desktop",
        serverFilter: false,
      }),
    ).toBe("/v1/sessions/filedrop/messages?cursor=2026-12-04T00%3A00%3A00.000Z%7C01ABCDEF&limit=50");
  });

  test("formats origin labels without ambiguous local wording", () => {
    const copy = {
      originThisDevice: "这台设备",
      originFromDesktop: "来自电脑",
      originFromRemote: "来自手机",
      originFromNamed: (name: string) => `来自 ${name}`,
    };
    expect(originDisplayLabel({ origin_device: null }, "desktop", copy)).toBeNull();
    expect(originDisplayLabel({ origin_device: "desktop" }, "desktop", copy)).toBe("这台设备");
    expect(originDisplayLabel({ origin_device: "desktop" }, "dev_phone", copy)).toBe("来自电脑");
    expect(originDisplayLabel({ origin_device: "dev_phone", origin_name: "Pixel 9" }, "desktop", copy)).toBe("来自 Pixel 9");
    expect(originDisplayLabel({ origin_device: "dev_phone", origin_name: "Pixel 9" }, "dev_phone", copy)).toBe("这台设备");
    expect(originDisplayLabel({ origin_device: "dev_phone" }, "desktop", copy)).toBe("来自手机");
  });

  test("groups gallery items by month preserving newest-first order", () => {
    const mk = (id: string, created_at: string): FileDropItem => ({
      kind: "text",
      key: id,
      text: id,
      message: {
        id,
        session_id: "filedrop",
        turn_id: null,
        parent_id: null,
        kind: "user",
        author: "user",
        body: id,
        source_turn_id: null,
        created_at,
        attachments: [],
        reactions: [],
      } as Message,
    });
    const groups = groupItemsByMonth([
      mk("m1", "2026-12-04T10:00:00.000Z"),
      mk("m2", "2026-12-01T10:00:00.000Z"),
      mk("m3", "2026-11-28T10:00:00.000Z"),
    ]);
    expect(groups.map((g) => [g.monthKey, g.items.length])).toEqual([
      ["2026-12", 2],
      ["2026-11", 1],
    ]);
    expect(formatMonthHeading("2026-12", "zh")).toBe("2026 年 12 月");
    expect(formatMonthHeading("2026-12", "en")).toBe("Dec 2026");
  });

  test("computes explicit square tile metrics across phone, side pane and wide desktop widths", () => {
    const phone = galleryGridMetrics(390);
    expect(phone.columns).toBe(3);
    expect(phone.tileSize).toBeGreaterThanOrEqual(100);
    expect(phone.tileSize).toBeLessThanOrEqual(130);

    const side = galleryGridMetrics(580);
    expect(side.columns).toBeGreaterThanOrEqual(3);
    expect(side.tileSize).toBeGreaterThanOrEqual(130);
    expect(side.tileSize).toBeLessThanOrEqual(190);

    const wide = galleryGridMetrics(1280);
    expect(wide.columns).toBeGreaterThanOrEqual(7);
    expect(wide.tileSize).toBeGreaterThanOrEqual(150);
    expect(wide.tileSize).toBeLessThanOrEqual(190);
  });
});
