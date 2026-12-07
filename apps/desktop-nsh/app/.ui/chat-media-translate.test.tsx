/**
 * The message menu's 翻译 (ADR 0121): offered only with words selected in the line; it opens a card
 * where the menu was that works, then shows the translation with the model and a copy button, or
 * says why there is none with Retry. On desktop the card can be dragged to resize from its edges
 * and corners (remembering its size), moved by its header, and expanded to full screen. Headless
 * right clicks select nothing, so the story hands the menu a selection itself.
 */
import { expect, test } from "nsh/test";
import { TRANSLATION_DEFAULT_WIDTH, TRANSLATION_SIZE_STORAGE_KEY } from "../src/ui/chat/translation-frame";
import { openStory } from "./fixture";

test("with nothing selected the menu offers no translation; with words selected it does, and the card shows theirs", async () => {
  const app = await openStory("chat-media");
  await app.waitFor("id:open-menu", { timeout: 10_000 });
  await app.press("id:open-menu");
  await app.waitFor("id:msg-context-menu");
  expect(app.shows("id:msg-context-translate")).toBe(false);
  await app.keyboard.press("escape");
  await app.waitFor("id:msg-context-menu", { state: "gone" });

  await app.press("id:open-menu-selected");
  await app.waitFor("id:msg-context-translate");
  await app.press("id:msg-context-translate");
  await app.waitFor("id:msg-context-menu", { state: "gone" });
  await app.waitFor("id:translation-text");
  expect(app.texts()).toContain("你好，世界。");
  expect(app.texts()).toContain("由 fast-model 翻译");
  expect(app.texts().some((line) => line.includes("translate:Hello, world.@s-1"))).toBe(true);

  await app.press("id:translation-copy");
  expect(app.clipboard()).toBe("你好，世界。");
  await app.waitFor("text:已复制");

  await app.press("id:translation-close");
  await app.waitFor("id:translation-card", { state: "gone" });
});

test("while it works the card says so; with no model it says where to choose one, and Retry asks again", async () => {
  const app = await openStory("chat-media");
  await app.waitFor("id:translator-hold", { timeout: 10_000 });
  await app.press("id:translator-hold");
  await app.press("id:open-menu-selected");
  await app.press("id:msg-context-translate");
  await app.waitFor("id:translation-working");
  await app.keyboard.press("escape");
  await app.waitFor("id:translation-card", { state: "gone" });

  // The translator says there is no model once, then answers: Retry is pressed in the card, which a press outside would close.
  await app.press("id:translator-no-model-once");
  await app.press("id:open-menu-selected");
  await app.press("id:msg-context-translate");
  await app.waitFor("id:translation-failed");
  expect(app.texts()).toContain("还没有能用的模型：在 设置 › 模型 › 翻译 里选一个。");

  await app.press("id:translation-retry");
  await app.waitFor("id:translation-text");
  expect(app.texts()).toContain("你好，世界。");
  // A press outside closes it, as the menu's does.
  await app.press("id:open-file");
  await app.waitFor("id:translation-card", { state: "gone" });
});

test("the translation card can be resized, moved, remembers its size, and toggles full screen", async () => {
  const app = await openStory("chat-media", { width: 1200, height: 800 });
  await app.waitFor("id:open-menu-selected", { timeout: 10_000 });
  await app.press("id:open-menu-selected");
  await app.press("id:msg-context-translate");
  await app.waitFor("id:translation-text");

  const initial = app.layout("id:translation-card")!;
  expect(initial.width).toBe(TRANSLATION_DEFAULT_WIDTH);

  // Dragging the header moves the floating card without changing its width.
  await app.drag("id:translation-drag-bar", { x: 80, y: 40 });
  const moved = app.layout("id:translation-card")!;
  expect(moved.x - initial.x).toBeGreaterThanOrEqual(70);
  expect(moved.y - initial.y).toBeGreaterThanOrEqual(30);
  expect(moved.width).toBe(initial.width);

  // Dragging the bottom-right corner resizes both axes and persists the chosen size.
  await app.drag("id:translation-grip-se", { x: 140, y: 180 });
  const grown = app.layout("id:translation-card")!;
  expect(grown.width).toBeGreaterThanOrEqual(moved.width + 120);
  expect(grown.height).toBeGreaterThanOrEqual(moved.height + 160);
  expect(app.shows("id:translation-card")).toBe(true);

  const stored = JSON.parse(app.storage()[TRANSLATION_SIZE_STORAGE_KEY] ?? "{}") as { width?: number; height?: number | null };
  expect(stored.width).toBe(grown.width);
  expect(stored.height).toBe(grown.height);

  // Dragging the west edge widens leftward and shifts x left.
  await app.drag("id:translation-grip-w", { x: -60, y: 0 });
  const widened = app.layout("id:translation-card")!;
  expect(widened.width).toBeGreaterThanOrEqual(grown.width + 50);
  expect(widened.x).toBeLessThanOrEqual(grown.x - 50);

  // Full screen expands to the whole window without re-running the translation request.
  const requestCountBefore = app.texts().filter((line) => line.includes("translate:Hello, world.@s-1")).length;
  await app.press("id:translation-fullscreen");
  await app.waitFor("id:translation-grip-se", { state: "gone" });
  const full = app.layout("id:translation-card")!;
  expect(full.width).toBe(1200);
  expect(full.height).toBe(800);
  expect(app.shows("id:translation-grip-se")).toBe(false);
  expect(app.texts()).toContain("你好，世界。");
  expect(app.texts().filter((line) => line.includes("translate:Hello, world.@s-1")).length).toBe(requestCountBefore);

  // Escape exits full screen first, restoring the floating card's position and custom size.
  await app.keyboard.press("escape");
  await app.waitFor("id:translation-grip-se");
  const restored = app.layout("id:translation-card")!;
  expect(restored.width).toBe(widened.width);
  expect(restored.height).toBe(widened.height);
  expect(restored.x).toBe(widened.x);
  expect(restored.y).toBe(widened.y);

  // Pressing full screen again and clicking close shuts the card directly.
  await app.press("id:translation-fullscreen");
  await app.waitFor("id:translation-grip-se", { state: "gone" });
  await app.press("id:translation-close");
  await app.waitFor("id:translation-card", { state: "gone" });

  // Reopening uses the persisted custom width.
  await app.press("id:open-menu-selected");
  await app.press("id:msg-context-translate");
  await app.waitFor("id:translation-text");
  expect(app.layout("id:translation-card")!.width).toBe(widened.width);
  await app.keyboard.press("escape");
  await app.waitFor("id:translation-card", { state: "gone" });
});
