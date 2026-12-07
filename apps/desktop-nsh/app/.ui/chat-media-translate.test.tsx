/**
 * The message menu's 翻译 (ADR 0121): offered only with words selected in the line; it opens a card
 * where the menu was that works, then shows the translation with the model and a copy button, or
 * says why there is none with Retry. Headless right clicks select nothing, so the story hands the
 * menu a selection itself.
 */
import { expect, test } from "nsh/test";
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
