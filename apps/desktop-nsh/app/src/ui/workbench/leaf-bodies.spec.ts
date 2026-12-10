import { describe, expect, test } from "bun:test";
import type { LeafNode, WorkbenchTab } from "../../m/workbench/layout-types.ts";
import { CHAT_BODY, activeBodyKey, leafBodyKeys, syncKeptWebTabs } from "./leaf-bodies.ts";

function leaf(tabs: WorkbenchTab[], activeTabId: string | null): LeafNode {
  return { type: "leaf", id: "leaf-1", tabs, activeTabId };
}

function tab(id: string, kind: string): WorkbenchTab {
  return { id, kind, params: {} };
}

describe("workbench leaf body keep-alive", () => {
  test("unvisited web tabs stay lazy while a non-web tab is active", () => {
    const node = leaf([tab("c1", "chat"), tab("w1", "web"), tab("w2", "web")], "c1");
    const kept = syncKeptWebTabs([], node);
    expect(kept).toEqual([]);
    expect(activeBodyKey(node)).toBe(CHAT_BODY);
    expect(leafBodyKeys(node, kept)).toEqual([CHAT_BODY]);
  });

  test("activating a web tab keeps it mounted when switching away to chat, and evicts oldest inactive past maxKept", () => {
    const tChat = tab("c1", "chat");
    const tWeb1 = tab("w1", "web");
    const tWeb2 = tab("w2", "web");

    let kept: readonly string[] = [];

    // Activate w1
    const atW1 = leaf([tChat, tWeb1, tWeb2], "w1");
    kept = syncKeptWebTabs(kept, atW1);
    expect(kept).toEqual(["w1"]);
    expect(leafBodyKeys(atW1, kept)).toEqual(["w1"]);

    // Switch to chat: w1 stays mounted (inactive), chat mounts after it
    const atChat = leaf([tChat, tWeb1, tWeb2], "c1");
    const keptAtChat = syncKeptWebTabs(kept, atChat);
    expect(keptAtChat).toBe(kept);
    expect(leafBodyKeys(atChat, keptAtChat)).toEqual(["w1", CHAT_BODY]);

    // With default MAX_KEPT_WEB_TABS = 1, activating w2 drops w1 immediately.
    const atW2 = leaf([tChat, tWeb1, tWeb2], "w2");
    kept = syncKeptWebTabs(keptAtChat, atW2);
    expect(kept).toEqual(["w2"]);
    expect(leafBodyKeys(atW2, kept)).toEqual(["w2"]);

    // With explicit maxKept = 2, w1 and w2 stay in stable insertion order without reparenting.
    let keptTwo: readonly string[] = syncKeptWebTabs([], atW1, 2);
    keptTwo = syncKeptWebTabs(keptTwo, atW2, 2);
    expect(keptTwo).toEqual(["w1", "w2"]);
    const backToW1 = leaf([tChat, tWeb1, tWeb2], "w1");
    const keptBack = syncKeptWebTabs(keptTwo, backToW1, 2);
    expect(keptBack).toBe(keptTwo);
    expect(leafBodyKeys(backToW1, keptBack)).toEqual(["w1", "w2"]);
  });

  test("closing or moving a web tab out of the leaf drops it immediately", () => {
    const tChat = tab("c1", "chat");
    const tWeb1 = tab("w1", "web");
    const tWeb2 = tab("w2", "web");

    let kept: readonly string[] = ["w1", "w2"];
    const afterCloseW1 = leaf([tChat, tWeb2], "w2");
    kept = syncKeptWebTabs(kept, afterCloseW1);
    expect(kept).toEqual(["w2"]);
    expect(leafBodyKeys(afterCloseW1, kept)).toEqual(["w2"]);

    const empty = leaf([], null);
    kept = syncKeptWebTabs(kept, empty);
    expect(kept).toEqual([]);
    expect(leafBodyKeys(empty, kept)).toEqual([]);
  });

  test("first render with an active web tab includes it before syncKeptWebTabs runs", () => {
    const node = leaf([tab("w1", "web")], "w1");
    expect(leafBodyKeys(node, [])).toEqual(["w1"]);
  });

  test("caps kept-alive web tabs by evicting the oldest inactive one while keeping stable order", () => {
    const tabs = [tab("w1", "web"), tab("w2", "web"), tab("w3", "web"), tab("w4", "web"), tab("w5", "web")];
    let kept: readonly string[] = [];
    for (const id of ["w1", "w2", "w3", "w4"]) {
      kept = syncKeptWebTabs(kept, leaf(tabs, id), 4);
    }
    expect(kept).toEqual(["w1", "w2", "w3", "w4"]);
    // Activating a 5th web tab drops w1 (oldest inactive) and preserves [w2, w3, w4, w5] order.
    kept = syncKeptWebTabs(kept, leaf(tabs, "w5"), 4);
    expect(kept).toEqual(["w2", "w3", "w4", "w5"]);
    expect(leafBodyKeys(leaf(tabs, "w5"), kept)).toEqual(["w2", "w3", "w4", "w5"]);
  });
});
