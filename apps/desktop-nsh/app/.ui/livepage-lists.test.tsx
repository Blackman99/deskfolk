/**
 * A live page on the desktop's lists (ADR 0120, addendum 1), on the fixture runtime. The Writer's
 * page is seeded removed, so no other test's menus list it. Its chip under the reply opens it
 * again; closing its tab puts it under 可接回 in 工具 › 活页 and a pane's +; 结束 in its head moves
 * it to 已关闭, from where it opens again; × takes it back off the lists, as the run found it.
 *
 * The runtime's states are read where the app shows them: a page is under 可接回 only while the
 * runtime has it open, and on no list once it has it removed.
 */
import { expect, test } from "nsh/test";
import { openApp, seeded } from "./fixture";

type App = Awaited<ReturnType<typeof openApp>>;
const CHIP = `id:livepage-chip-${seeded.livePage}`;
const PLUS_ROW = `id:wb-menu-livepage-${seeded.livePage}`;

/** 工具 › 活页, its level holding the keyboard. */
async function toolsLevel(app: App): Promise<void> {
  await app.press("id:tools-toggle");
  await app.press("id:tools-livepage");
  await app.waitFor("id:tools-livepage-menu", { timeout: 10_000 });
}

async function closeToolsMenu(app: App): Promise<void> {
  await app.keyboard.press("escape");
  await app.keyboard.press("escape");
  await app.waitFor("id:sidebar-tools-menu", { state: "gone", timeout: 10_000 });
}

/** The page's tab, closed by its own menu's 关闭标签页 (the chat tab has a × too). */
async function closePageTab(app: App): Promise<void> {
  await app.rightClick("id:pane-tab-icon-livepage");
  await app.press("id:wb-close-tabs-tab");
  await app.waitFor("id:livepage-head", { state: "gone", timeout: 10_000 });
}

test("a removed page opens again from its chip; its tab's close lists it under 可接回, 结束 under 已关闭, × on neither", async () => {
  const app = await openApp({ width: 1400, height: 900 });
  await app.waitFor(`id:session-${seeded.writerDirect}`, { timeout: 15_000 });

  // Seeded removed: listed nowhere.
  await toolsLevel(app);
  expect(app.count("id:tools-livepage-row")).toBe(0);
  expect(app.texts()).toContain("Agent 用 show_page 推出的活页会列在这里");
  await closeToolsMenu(app);

  // The chip under the Writer's reply opens it, with a head saying where from.
  await app.press(`id:session-${seeded.writerDirect}`);
  await app.waitFor(CHIP, { timeout: 15_000 });
  await app.press(CHIP);
  await app.waitFor("id:livepage-head", { timeout: 10_000 });
  // Default placement opens a focused new tab in the current pane (no side split).
  expect(app.count("id:wb-new-tab")).toBe(1);
  expect(app.shows(CHIP)).toBe(false);
  await app.waitFor("text:Hello from the fixture page.", { timeout: 10_000 });
  await app.waitFor("text:来自「Writer」", { timeout: 10_000 });
  expect(app.shows("id:livepage-end")).toBe(true);
  // The page's JSON is one press away in a wide tab too (ADR 0120 addendum 2), and back.
  await app.press("id:artifact-source-toggle");
  await app.waitUntil(() => app.texts().some((t) => t.includes("deskfolk_page")), { timeout: 10_000 });
  await app.press("id:artifact-source-toggle");
  await app.waitFor("text:Hello from the fixture page.", { timeout: 10_000 });

  // Its tab's close only puts it away: under 可接回, so the chip made it open again.
  await closePageTab(app);
  await toolsLevel(app);
  await app.waitUntil(() => app.count("id:tools-livepage-row") === 1, { timeout: 10_000 });
  expect(app.texts()).toContain("Fixture board");
  await app.press("id:tools-livepage-row");
  await app.waitFor("id:livepage-head", { timeout: 10_000 });

  // 结束: the tab closes and the page is under 已关闭 in a pane's +, not under 可接回.
  await app.press("id:livepage-end");
  await app.waitFor("id:livepage-head", { state: "gone", timeout: 10_000 });
  await app.press("id:wb-new-tab >> nth=0");
  await app.waitFor("id:wb-new-menu", { timeout: 10_000 });
  await app.waitFor(PLUS_ROW, { timeout: 10_000 });
  await app.waitFor("text:已关闭 · Writer", { timeout: 10_000 });
  // Writing its state opened nothing by itself.
  expect(app.shows("id:livepage-head")).toBe(false);

  // Reopened from there, it is open again: closing its tab lists it under 可接回 once more.
  await app.press(PLUS_ROW);
  await app.waitFor("id:livepage-head", { timeout: 10_000 });
  await closePageTab(app);
  await toolsLevel(app);
  await app.waitUntil(() => app.count("id:tools-livepage-row") === 1, { timeout: 10_000 });
  expect(app.texts().some((text) => text.startsWith("已关闭 · "))).toBe(false);

  // × takes it off every list, the menu staying open; its chip is still under the reply.
  await app.press("id:tools-livepage-remove");
  await app.waitUntil(() => app.count("id:tools-livepage-row") === 0, { timeout: 10_000 });
  expect(app.shows("id:tools-livepage-menu")).toBe(true);
  await closeToolsMenu(app);
  await app.press("id:wb-new-tab >> nth=0");
  await app.waitFor("id:wb-new-menu", { timeout: 10_000 });
  expect(app.shows(PLUS_ROW)).toBe(false);
  await app.keyboard.press("escape");
  expect(app.shows(CHIP)).toBe(true);
});

test("on a phone, Tools › 活页 lists live pages, opens them full screen, supports 结束, 来自 and ×", async () => {
  const app = await openApp({ width: 390, height: 844 });
  await app.waitFor(`id:session-${seeded.writerDirect}`, { timeout: 15_000 });

  // Seeded removed: Tools › 活页 opens the list page and shows the empty hint.
  await app.press("id:tools-toggle");
  await app.waitFor("id:tools-livepage", { timeout: 10_000 });
  await app.press("id:tools-livepage");
  await app.waitFor("id:livepages-page", { timeout: 10_000 });
  expect(app.shows("id:livepages-empty")).toBe(true);
  expect(app.shows("id:create-fab")).toBe(false);
  await app.press("id:livepages-page-back");
  await app.waitFor("id:livepages-page", { state: "gone", timeout: 10_000 });

  // Open the chip from Writer's conversation: revives it to open and shows its full-screen sheet with head.
  await app.press(`id:session-${seeded.writerDirect}`);
  await app.waitFor(CHIP, { timeout: 15_000 });
  await app.press(CHIP);
  await app.waitFor("id:livepage-view", { timeout: 10_000 });
  await app.waitFor("id:livepage-head", { timeout: 10_000 });
  await app.waitFor("text:来自「Writer」", { timeout: 10_000 });
  expect(app.shows("id:livepage-end")).toBe(true);
  await app.press("id:artifact-back");
  await app.waitFor("id:livepage-view", { state: "gone", timeout: 10_000 });

  // Return to roster and open Tools › 活页: Fixture board is now listed under open pages.
  await app.press("id:top-back");
  await app.waitFor(`id:session-${seeded.writerDirect}`, { timeout: 10_000 });
  await app.press("id:tools-toggle");
  await app.waitFor("id:tools-livepage", { timeout: 10_000 });
  await app.press("id:tools-livepage");
  await app.waitFor(`id:livepages-row-${seeded.livePage}`, { timeout: 10_000 });
  expect(app.texts()).toContain("Fixture board");

  // Open from the list, tap 结束 -> closes sheet and moves to 已关闭 on the list.
  await app.press(`id:livepages-row-${seeded.livePage}`);
  await app.waitFor("id:livepage-head", { timeout: 10_000 });
  await app.press("id:livepage-end");
  await app.waitFor("id:livepage-head", { state: "gone", timeout: 10_000 });
  await app.waitFor("id:livepages-closed-section", { timeout: 10_000 });
  await app.waitFor("text:已关闭 · Writer", { timeout: 10_000 });

  // Reopen from 已关闭 and tap 来自「Writer」 -> jumps straight to Writer's conversation.
  await app.press(`id:livepages-row-${seeded.livePage}`);
  await app.waitFor("id:livepage-head-source", { timeout: 10_000 });
  await app.press("id:livepage-head-source");
  await app.waitFor("id:livepage-head", { state: "gone", timeout: 10_000 });
  await app.waitFor("id:livepages-page", { state: "gone", timeout: 10_000 });
  await app.waitFor(CHIP, { timeout: 10_000 });

  // Return to Tools › 活页 and remove it with × so the fixture ends clean.
  await app.press("id:top-back");
  await app.waitFor(`id:session-${seeded.writerDirect}`, { timeout: 10_000 });
  await app.press("id:tools-toggle");
  await app.waitFor("id:tools-livepage", { timeout: 10_000 });
  await app.press("id:tools-livepage");
  await app.waitFor(`id:livepages-remove-${seeded.livePage}`, { timeout: 10_000 });
  await app.press(`id:livepages-remove-${seeded.livePage}`);
  await app.waitFor("id:livepages-empty", { timeout: 10_000 });
});
