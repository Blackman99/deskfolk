/** The stage's rows keep their objects while they show the same (the list rebuilds a new one). */
import { expect, test } from "nsh/test";
import type { Message, Turn } from "@real-bot/protocol";
import type { TranscriptGroup } from "../../m/chat/chat-view.ts";
import { createRowKeeper, stageRows } from "./stage-rows";

const message = (id: string, body: string): Message => ({ id, body, kind: "bot", author: "b1", created_at: "2026-11-08T00:00:00Z" }) as unknown as Message;
const group = (id: string, items: TranscriptGroup["items"]): TranscriptGroup => ({ id, kind: "bot", author: "b1", created_at: "2026-11-08T00:00:00Z", items });
const rowsOf = (groups: TranscriptGroup[], newMarkId: string | null = null) => stageRows(groups, { earlier: true, delegations: false, newMarkId });

test("rows made again from the same lines are the same objects", () => {
  const keep = createRowKeeper();
  const a = message("m1", "one");
  const b = message("m2", "two");
  const first = keep(rowsOf([group("g1", [{ type: "message", message: a }]), group("g2", [{ type: "message", message: b }])]));
  // Another pane's line changed the snapshot: these groups come back as new objects holding the same lines.
  const again = keep(rowsOf([group("g1", [{ type: "message", message: a }]), group("g2", [{ type: "message", message: b }])]));
  expect(again.length).toBe(3);
  again.forEach((row, index) => expect(row).toBe(first[index]));
});

test("a line fetched again that says the same keeps its row", () => {
  const keep = createRowKeeper();
  const first = keep(rowsOf([group("g1", [{ type: "message", message: message("m1", "one") }])]));
  // Making the pane current selects its conversation, which loads the page again: new objects, the same lines.
  const refetched = keep(rowsOf([group("g1", [{ type: "message", message: message("m1", "one") }])]));
  expect(refetched[1]).toBe(first[1]);
});

test("only the row whose line changed is a new object", () => {
  const keep = createRowKeeper();
  const a = message("m1", "one");
  const first = keep(rowsOf([group("g1", [{ type: "message", message: a }]), group("g2", [{ type: "message", message: message("m2", "two") }])]));
  const edited = message("m2", "two, edited");
  const next = keep(rowsOf([group("g1", [{ type: "message", message: a }]), group("g2", [{ type: "message", message: edited }])]));
  expect(next[1]).toBe(first[1]);
  expect(next[2]).not.toBe(first[2]);
  expect(next[2]!.kind === "group" && next[2]!.group.items[0]!.type === "message" && next[2]!.group.items[0]!.message.body).toBe("two, edited");
});

test("a run is a row per line: the first carries the date and the New line, the last is the run's last", () => {
  const rows = rowsOf([group("g1", [{ type: "message", message: message("m1", "one") }, { type: "message", message: message("m2", "two") }, { type: "message", message: message("m3", "three") }])], "m2");
  expect(rows.map((row) => row.id)).toEqual(["earlier", "g1", "g1:1", "g1:2"]);
  const groups = rows.slice(1).map((row) => (row.kind === "group" ? row : null)!);
  expect(groups.map((row) => row.group.items.length)).toEqual([1, 1, 1]);
  expect(groups.map((row) => [row.part?.index, row.part?.last])).toEqual([[0, false], [1, false], [2, true]]);
  expect(groups.map((row) => row.date)).toEqual(["2026-11-08T00:00:00Z", null, null]);
  expect(groups.map((row) => row.fresh)).toEqual([true, false, false]);
  expect(groups.every((row) => row.part?.whole.items.length === 3)).toBe(true);
});

test("a line alone, and asks, approvals and system lines, stay one row", () => {
  const ask: TranscriptGroup = { ...group("g2", [{ type: "message", message: message("m2", "?") }, { type: "message", message: message("m3", "?") }]), kind: "ask" };
  const rows = rowsOf([group("g1", [{ type: "message", message: message("m1", "one") }]), ask]);
  expect(rows.map((row) => row.id)).toEqual(["earlier", "g1", "g2"]);
  expect(rows.every((row) => row.kind !== "group" || row.part === undefined)).toBe(true);
});

test("a turn streaming keeps its rows; a new line keeps the rows before it and moves the run's end", () => {
  const keep = createRowKeeper();
  const a = message("m1", "one");
  const turn = { id: "t1", text: "he" } as unknown as Turn;
  const first = keep(rowsOf([group("g1", [{ type: "message", message: a }, { type: "streaming", turn }])]));
  // Its reply reads the turn live: a token is not a new row.
  const streamed = keep(rowsOf([group("g1", [{ type: "message", message: a }, { type: "streaming", turn: { ...turn, text: "hello" } as Turn }])]));
  expect(streamed[1]).toBe(first[1]);
  expect(streamed[2]).toBe(first[2]);
  const live = (streamed[2] as { group: TranscriptGroup }).group.items[0]!;
  const grown = keep(rowsOf([group("g1", [{ type: "message", message: a }, live, { type: "message", message: message("m3", "three") }])]));
  // The line before keeps its row; the one that was last no longer ends the run; the new line is a row.
  expect(grown[1]).toBe(streamed[1]);
  expect(grown[2]).not.toBe(streamed[2]);
  expect(grown.length).toBe(4);
  const marked = keep(rowsOf([group("g1", [{ type: "message", message: a }, live, { type: "message", message: message("m3", "three") }])], "m1"));
  expect(marked[1]).not.toBe(grown[1]);
  expect(marked[0]).toBe(first[0]);
});

test("the run's first row is made anew when the run starts or stops streaming (its portrait glows)", () => {
  const keep = createRowKeeper();
  const a = message("m1", "one");
  const b = message("m2", "two");
  const quiet = keep(rowsOf([group("g1", [{ type: "message", message: a }, { type: "message", message: b }])]));
  const turn = { id: "t1", text: "" } as unknown as Turn;
  const streaming = keep(rowsOf([group("g1", [{ type: "message", message: a }, { type: "message", message: b }, { type: "streaming", turn }])]));
  expect(streaming[1]).not.toBe(quiet[1]);
});

test("loadingHistory places a history-loading row above seeded groups and keeps its identity until history lands", () => {
  const keep = createRowKeeper();
  const a = message("m1", "latest preview");
  const loading = keep(stageRows([group("g1", [{ type: "message", message: a }])], { earlier: false, loadingHistory: true, delegations: false, newMarkId: null }));
  expect(loading.map((row) => row.id)).toEqual(["history-loading", "g1"]);
  const stillLoading = keep(stageRows([group("g1", [{ type: "message", message: a }])], { earlier: true, loadingHistory: true, delegations: false, newMarkId: null }));
  expect(stillLoading.map((row) => row.id)).toEqual(["history-loading", "g1"]);
  expect(stillLoading[0]).toBe(loading[0]);
  const loaded = keep(stageRows([group("g1", [{ type: "message", message: a }])], { earlier: true, loadingHistory: false, delegations: false, newMarkId: null }));
  expect(loaded.map((row) => row.id)).toEqual(["earlier", "g1"]);
  expect(loaded[1]).toBe(loading[1]);
});
