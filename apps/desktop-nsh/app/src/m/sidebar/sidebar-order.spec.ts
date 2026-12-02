import { afterEach, expect, test } from "bun:test";
import {
  applyKeyOrder,
  cleanSidebarOrder,
  emptySidebarOrder,
  loadSidebarOrder,
  mergeOrder,
  moveKey,
  reorderBots,
  reorderProjectDirs,
  reorderProjectSessions,
  saveSidebarOrder,
  SIDEBAR_ORDER_STORAGE_KEY,
} from "./sidebar-order.ts";

afterEach(() => {
  try {
    globalThis.localStorage?.removeItem(SIDEBAR_ORDER_STORAGE_KEY);
  } catch {
    // ignore
  }
});

test("applyKeyOrder preserves default order when manual order is empty", () => {
  const items = [{ id: "a" }, { id: "b" }, { id: "c" }];
  expect(applyKeyOrder(items, [], (x) => x.id).map((x) => x.id)).toEqual(["a", "b", "c"]);
  expect(applyKeyOrder(items, undefined, (x) => x.id).map((x) => x.id)).toEqual(["a", "b", "c"]);
});

test("applyKeyOrder keeps manual order fixed even when default order changes, and puts new items on top", () => {
  // Default order changed because "c" had new activity and moved to front in snapshot.
  const items = [{ id: "new1" }, { id: "c" }, { id: "a" }, { id: "new2" }, { id: "b" }];
  const manual = ["b", "a", "c"];
  expect(applyKeyOrder(items, manual, (x) => x.id).map((x) => x.id)).toEqual(["new1", "new2", "b", "a", "c"]);
});

test("moveKey moves items up, down, to ends, and returns null on no-op", () => {
  const list = ["a", "b", "c", "d"];
  expect(moveKey(list, "a", 0)).toBeNull();
  expect(moveKey(list, "a", 1)).toBeNull();
  expect(moveKey(list, "a", 2)).toEqual(["b", "a", "c", "d"]);
  expect(moveKey(list, "a", 4)).toEqual(["b", "c", "d", "a"]);
  expect(moveKey(list, "d", 0)).toEqual(["d", "a", "b", "c"]);
  expect(moveKey(list, "d", 1)).toEqual(["a", "d", "b", "c"]);
  expect(moveKey(list, "d", 3)).toBeNull();
  expect(moveKey(list, "d", 4)).toBeNull();
  expect(moveKey(list, "missing", 1)).toBeNull();
});

test("mergeOrder keeps hidden keys anchored while honoring new visible order including fresh keys", () => {
  // "x" is temporarily pinned (hidden from visible list); fresh "e" was dragged to the bottom.
  expect(mergeOrder(["a", "x", "b", "c"], ["a", "b", "c", "e"])).toEqual(["a", "x", "b", "c", "e"]);
  // Leading hidden key stays before visible items.
  expect(mergeOrder(["x", "a", "b"], ["b", "a"])).toEqual(["x", "b", "a"]);
  // No previous order just returns newVisible.
  expect(mergeOrder([], ["c", "a", "b"])).toEqual(["c", "a", "b"]);
});

test("reorderBots, reorderProjectDirs and reorderProjectSessions update only their slice", () => {
  const base = emptySidebarOrder();
  const afterBot = reorderBots(base, ["b1", "b2", "b3"], "b3", 0)!;
  expect(afterBot.bots).toEqual(["b3", "b1", "b2"]);
  expect(afterBot.projectDirs).toEqual([]);

  const afterDir = reorderProjectDirs(afterBot, ["/w/a", "/w/b", "/w/c"], "/w/a", 3)!;
  expect(afterDir.projectDirs).toEqual(["/w/b", "/w/c", "/w/a"]);
  expect(afterDir.bots).toEqual(["b3", "b1", "b2"]);

  const afterProj = reorderProjectSessions(afterDir, "/w/a", ["p1", "p2", "p3"], "p2", 0)!;
  expect(afterProj.projectSessions["/w/a"]).toEqual(["p2", "p1", "p3"]);
  expect(reorderProjectSessions(afterProj, "/w/a", ["p2", "p1", "p3"], "p2", 1)).toBeNull();
});

test("cleanSidebarOrder prunes deleted sessions and vanished directories", () => {
  const order = {
    bots: ["b1", "b_gone", "b2"],
    projectDirs: ["/w/a", "/w/gone", "/w/b"],
    projectSessions: {
      "/w/a": ["p1", "p_gone"],
      "/w/gone": ["pg1"],
      "/w/b": ["p_gone_only"],
    },
  };
  const { order: cleaned, changed } = cleanSidebarOrder(
    order,
    new Set(["b1", "b2", "p1"]),
    new Set(["/w/a", "/w/b"]),
  );
  expect(changed).toBe(true);
  expect(cleaned).toEqual({
    bots: ["b1", "b2"],
    projectDirs: ["/w/a", "/w/b"],
    projectSessions: { "/w/a": ["p1"] },
  });
  expect(cleanSidebarOrder(cleaned, new Set(["b1", "b2", "p1"]), new Set(["/w/a", "/w/b"])).changed).toBe(false);
});

test("loadSidebarOrder and saveSidebarOrder round-trip and tolerate corrupt storage", () => {
  const sample = {
    bots: ["b2", "b1"],
    projectDirs: ["/w/b", "/w/a"],
    projectSessions: { "/w/a": ["p2", "p1"] },
  };
  saveSidebarOrder(sample);
  expect(loadSidebarOrder()).toEqual(sample);

  saveSidebarOrder(emptySidebarOrder());
  expect(globalThis.localStorage?.getItem(SIDEBAR_ORDER_STORAGE_KEY)).toBeNull();
  expect(loadSidebarOrder()).toEqual(emptySidebarOrder());

  globalThis.localStorage?.setItem(SIDEBAR_ORDER_STORAGE_KEY, "{not-json");
  expect(loadSidebarOrder()).toEqual(emptySidebarOrder());
});
