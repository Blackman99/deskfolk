import { expect, test } from "bun:test";
import type { Message } from "@real-bot/protocol";
import { cursorBefore, trimHeldLines } from "./held-lines";

const line = (session: string, n: number): Message =>
  ({ id: `${session}-${String(n).padStart(4, "0")}`, session_id: session, created_at: `2026-12-06T10:${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}Z` }) as unknown as Message;

test("a conversation no pane shows keeps its newest lines; the next page starts from the oldest kept", () => {
  const lines = [...Array.from({ length: 8 }, (_, i) => line("a", i)), ...Array.from({ length: 3 }, (_, i) => line("b", i))];
  // Arrival order is not time order: the trim goes by time.
  const shuffled = [lines[5]!, lines[0]!, ...lines.slice(8), lines[7]!, lines[1]!, lines[6]!, lines[2]!, lines[4]!, lines[3]!];
  const result = trimHeldLines(shuffled, new Set(), 5)!;
  expect(result.messages.filter((m) => m.session_id === "a").map((m) => m.id).sort()).toEqual(["a-0003", "a-0004", "a-0005", "a-0006", "a-0007"]);
  expect(result.messages.filter((m) => m.session_id === "b").length).toBe(3);
  expect(result.cut.get("a")).toBe(cursorBefore(line("a", 3)));
  expect(result.cut.has("b")).toBe(false);
});

test("a conversation on screen keeps every line, and nothing over the limit gives null", () => {
  const lines = Array.from({ length: 8 }, (_, i) => line("a", i));
  expect(trimHeldLines(lines, new Set(["a"]), 5)).toBeNull();
  expect(trimHeldLines(lines.slice(0, 5), new Set(), 5)).toBeNull();
});

test("the cursor is the daemon's: the line's time, a bar, its id", () => {
  expect(cursorBefore({ created_at: "2026-12-06T10:00:00Z", id: "m1" })).toBe("2026-12-06T10:00:00Z|m1");
});

test("an active conversation trims to shownMax when a ceiling is supplied", () => {
  const lines = Array.from({ length: 8 }, (_, i) => line("a", i));
  const result = trimHeldLines(lines, new Set(["a"]), 3, 5)!;
  expect(result.messages.map((m) => m.id)).toEqual(["a-0003", "a-0004", "a-0005", "a-0006", "a-0007"]);
  expect(result.cut.get("a")).toBe(cursorBefore(line("a", 3)));
});
