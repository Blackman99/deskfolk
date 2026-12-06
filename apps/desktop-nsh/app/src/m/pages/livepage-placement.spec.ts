import { describe, expect, test } from "bun:test";
import type { LivePageRecord } from "@real-bot/protocol";
import { placeProjectLivePages } from "./livepage-placement.ts";

const mk = (id: string, shown_at: string, run_id: string | null): LivePageRecord => ({
  id,
  session_id: "s1",
  path: `/proj/${id}.page.json`,
  title: `Page ${id}`,
  turn_id: null,
  run_id,
  shown_at,
  updated_at: shown_at,
});

describe("placeProjectLivePages", () => {
  test("places pages under the first agent reply at or after shown_at, or in bubble/end", () => {
    const lines = [
      { id: "m1", created_at: "2026-12-06T10:00:05.000Z" },
      { id: "m2", created_at: "2026-12-06T10:05:00.000Z" },
    ];
    const placed = placeProjectLivePages(
      [
        mk("p1", "2026-12-06T10:00:02.000Z", "r1"),
        mk("p2", "2026-12-06T10:06:00.000Z", "r-live"),
      ],
      lines,
      "r-live",
      null,
    );
    expect(placed.byLine.get("m1")?.map((p) => p.id)).toEqual(["p1"]);
    expect(placed.bubble.map((p) => p.id)).toEqual(["p2"]);
    expect(placed.end).toEqual([]);
  });

  test("falls back to end slot when a finished run produced no agent line", () => {
    const placed = placeProjectLivePages([mk("p1", "2026-12-06T10:00:00.000Z", "r1")], [], null, null);
    expect(placed.end.map((p) => p.id)).toEqual(["p1"]);
  });
});
