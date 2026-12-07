import { describe, expect, test } from "bun:test";
import type { LivePageRecord, RuntimeSnapshot } from "@real-bot/protocol";
import { applyEvent, emptySnapshot, fromRuntimeSnapshot } from "../snapshot.ts";
import { makeBranch, makeLeaf, tiledLeaves } from "../workbench/layout-tree.ts";
import type { WorkbenchLayout, WorkbenchTab } from "../workbench/layout-types.ts";
import { livePageShownAnew } from "./livepage-auto-open.ts";
import { closedLivePages, knownLivePages, livePageMatches, livePageName, livePagePathsIn, livePageRecordsFor, reattachableLivePages } from "./livepage-lists.ts";
import { setLivePagesState } from "./livepage-state-actions.ts";
import { en } from "../copy/livepage.ts";

const page = (id: string, over: Partial<LivePageRecord> = {}): LivePageRecord => ({
  id,
  session_id: "s1",
  path: `reports/${id}.page.json`,
  title: `Page ${id}`,
  turn_id: null,
  run_id: null,
  shown_at: `2026-12-07T10:00:0${id.length}.000Z`,
  updated_at: "2026-12-07T10:00:00.000Z",
  state: "open",
  state_at: null,
  ...over,
});
const tab = (id: string, path: string, sessionId = "s1"): WorkbenchTab => ({ id, kind: "livepage", params: { path, sessionId } });
const chat = (id: string): WorkbenchTab => ({ id, kind: "chat", params: { sessionId: `s-${id}` } });
function layoutOf(root: Parameters<typeof tiledLeaves>[0]): WorkbenchLayout {
  return { version: 1, root, floating: [], focus: { zone: "tiled", leafId: tiledLeaves(root)[0]!.id } };
}

describe("the desktop's live page lists (ADR 0120, addendum 1)", () => {
  test("可接回 is the open pages no tab shows; a closed one is under 已关闭, the latest ended first; a removed one on neither", () => {
    const list = [
      page("a"),
      page("bb", { state: "closed", state_at: "2026-12-07T11:00:00.000Z" }),
      page("ccc"),
      page("dddd", { state: "closed", state_at: "2026-12-07T12:00:00.000Z" }),
      page("eeeee", { state: "removed" }),
      // An older runtime's record, with no state: open.
      { ...page("ffffff"), state: undefined, state_at: undefined },
    ];
    const layout = layoutOf(makeBranch("r", "row", [makeLeaf("l", [chat("c"), tab("t1", "reports/ccc.page.json")]), makeLeaf("m", [])], [0.5, 0.5]));
    const shown = livePagePathsIn(layout);
    expect([...shown]).toEqual(["reports/ccc.page.json"]);
    expect(reattachableLivePages(list, shown).map((row) => row.id)).toEqual(["a", "ffffff"]);
    expect(closedLivePages(list).map((row) => row.id)).toEqual(["dddd", "bb"]);
  });

  test("a tab stands for its own conversation's record, else for every record of the same file", () => {
    const list = [page("a"), page("a2", { session_id: "s2", path: "reports/a.page.json" })];
    expect(livePageRecordsFor(list, "s2", "reports/a.page.json").map((row) => row.id)).toEqual(["a2"]);
    // Opened from a Bot↔Bot popup, the tab carries the conversation under it.
    expect(livePageRecordsFor(list, "s-under", "reports/a.page.json").map((row) => row.id)).toEqual(["a", "a2"]);
    // A page file opened on its own: no record, no head.
    expect(livePageRecordsFor(list, "s1", "reports/other.page.json")).toEqual([]);
  });

  test("a removed page is known only from its conversation, and the lists' copy wins where both have one", () => {
    const listed = page("a", { title: "listed" });
    const known = knownLivePages([listed], [page("a", { title: "opened" }), page("r", { state: "removed" })]);
    expect(known.map((row) => [row.id, row.title])).toEqual([["a", "listed"], ["r", "Page r"]]);
  });

  test("a row is called by its title, an HTML page by its file name, and the + field searches title, conversation and path", () => {
    expect(livePageName(page("a"), "Live page")).toBe("Page a");
    expect(livePageName(page("h", { path: "out/board.html", title: "<script>" }), "Live page")).toBe("board.html");
    expect(livePageName(page("b", { title: "  " }), "Live page")).toBe("b.page.json");
    expect(livePageMatches(page("a"), "Release audit", "audit", "Live page")).toBe(true);
    expect(livePageMatches(page("a"), "Release audit", "reports/a", "Live page")).toBe(true);
    expect(livePageMatches(page("a"), "Release audit", "nothing", "Live page")).toBe(false);
  });
});

describe("the runtime snapshot's list, kept by events", () => {
  // What an older runtime sends: no `livePageList` at all.
  const { livePageList: _list, livePageListOn: _on, ...empty } = emptySnapshot();
  const base = { ...empty, sessions: [], bots: [], approvals: [], mcpServers: [], providers: [], skills: [], memories: [], routines: [] } as unknown as RuntimeSnapshot;

  test("an older runtime brings no list and keeps no states", () => {
    expect(fromRuntimeSnapshot(base).livePageListOn).toBe(false);
    expect(fromRuntimeSnapshot({ ...base, livePageList: [page("a")] }).livePageListOn).toBe(true);
  });

  test("an upsert puts a page in, newest shown first; one removed leaves the list but stays for its chip", () => {
    let snap = fromRuntimeSnapshot({ ...base, livePageList: [page("a")] });
    snap = applyEvent(snap, { event: "live_page.upsert", occurred_at: "x", ...page("bbb") });
    expect(snap.livePageList.map((row) => row.id)).toEqual(["bbb", "a"]);
    snap = applyEvent(snap, { event: "live_page.upsert", occurred_at: "x", ...page("a", { state: "removed" }) });
    expect(snap.livePageList.map((row) => row.id)).toEqual(["bbb"]);
    expect(snap.livePages.find((row) => row.id === "a")?.state).toBe("removed");
    snap = applyEvent(snap, { event: "live_page.removed", occurred_at: "x", id: "bbb", session_id: "s1" });
    expect(snap.livePageList).toEqual([]);
  });

  test("a deleted or cleared conversation takes its pages off the list", () => {
    const snap = fromRuntimeSnapshot({ ...base, livePageList: [page("a"), page("b", { session_id: "s2" })] });
    expect(applyEvent(snap, { event: "session.cleared", occurred_at: "x", id: "s1" } as never).livePageList.map((row) => row.id)).toEqual(["b"]);
  });
});

describe("what opens a page by itself", () => {
  test("only the agent presenting it — new, or shown again — and only while it is open", () => {
    expect(livePageShownAnew(undefined, page("a"))).toBe(true);
    expect(livePageShownAnew(page("a"), page("a", { shown_at: "2026-12-07T13:00:00.000Z" }))).toBe(true);
    // 结束, 移除 and opening it again change only its state.
    expect(livePageShownAnew(page("a"), page("a", { state: "open", state_at: "2026-12-07T13:00:00.000Z" }))).toBe(false);
    expect(livePageShownAnew(undefined, page("a", { state: "closed" }))).toBe(false);
    expect(livePageShownAnew(undefined, page("a", { state: "removed" }))).toBe(false);
  });
});

describe("moving pages between states from the window", () => {
  const calls: Array<{ ids: string[]; state: string }> = [];
  const said: string[] = [];
  const say = (text: string) => void said.push(text);
  const api = { setLivePageState: async (ids: string[], state: string) => (calls.push({ ids, state }), []) } as never;

  test("asks only for the pages not already there, and says so on an older runtime", async () => {
    calls.length = 0;
    expect(await setLivePagesState({ api, listOn: true, t: en, say }, [page("a"), page("b", { state: "closed" })], "closed")).toBe(true);
    expect(calls).toEqual([{ ids: ["a"], state: "closed" }]);
    expect(await setLivePagesState({ api, listOn: true, t: en, say }, [page("b", { state: "closed" })], "closed")).toBe(true);
    expect(calls).toHaveLength(1);
    expect(await setLivePagesState({ api, listOn: false, t: en, say }, [page("a")], "removed", { quiet: true })).toBe(false);
    expect(said).toEqual([]);
    expect(await setLivePagesState({ api, listOn: false, t: en, say }, [page("a")], "removed")).toBe(false);
    expect(said).toEqual([en.oldRuntime]);
    expect(calls).toHaveLength(1);
  });

  test("a failed write comes back false", async () => {
    const failing = { setLivePageState: async () => { throw new Error("boom"); } } as never;
    said.length = 0;
    expect(await setLivePagesState({ api: failing, listOn: true, t: en, say }, [page("a")], "removed")).toBe(false);
    expect(said).toEqual([en.stateFailed("boom")]);
  });
});
