/** A conversation's body: the transcript, the welcome, paging, the scroll-to-bottom button, the composer and the message menu. */
import { expect, test } from "nsh/test";
import { copyFor } from "../src/m/copy.ts";
import { openStory } from "./fixture";

const t = copyFor("zh");
const state = (app: any): string => app.texts().find((x: string) => x.startsWith("lines:")) ?? "";
const lineCount = (app: any): number => Number(/lines:(\d+)/.exec(state(app))?.[1] ?? 0);
const numbered = (app: any): number[] =>
  app.texts().flatMap((x: string) => {
    const m = /^第 (\d+) 条/.exec(x);
    return m ? [Number(m[1])] : [];
  });

async function open() {
  const app = await openStory("chat-stage");
  await app.waitFor("id:chat-stage", { timeout: 15_000 });
  return app;
}

test("Writer's direct shows its seeded lines over the composer, Markdown drawn", async () => {
  const app = await open();
  await app.waitFor("text:好的，这是摘要：", { timeout: 15_000 });
  expect(app.texts()).toContain("第一点");
  expect(app.shows("id:transcript")).toBe(true);
  expect(app.shows("id:composer-input")).toBe(true);
  expect(app.enabled("id:scroll-bottom")).toBe(false);
});

test("files dropped from Finder on the transcript go to the composer, as on its card", async () => {
  const app = await open();
  await app.waitFor("text:好的，这是摘要：", { timeout: 15_000 });
  await app.dropFiles("id:transcript", ["file:///tmp/archive.zip"]);
  await app.waitFor("id:composer-attachment", { timeout: 10_000 });
  expect(app.texts()).toContain("archive.zip");
});

test("an empty conversation is the welcome; a line sent from the composer replaces it", async () => {
  const app = await open();
  await app.press("id:show-empty");
  await app.waitUntil(() => app.texts().includes("session:empty"), { timeout: 20_000 });
  await app.waitFor("id:chat-welcome", { timeout: 15_000 });
  expect(app.shows("id:transcript")).toBe(false);
  try {
    const line = `stage ${Date.now()}`;
    await app.type("id:composer-input", line);
    await app.keyboard.press("enter");
    // The composer keeps the line until the Mac has it, so the line's text on screen is no sign it
    // was sent: on a slow runner it is still the draft. Wait for the transcript instead.
    await app.waitUntil(() => app.shows("id:transcript"), { timeout: 15_000 });
    expect(app.shows("id:chat-welcome")).toBe(false);
    expect(lineCount(app)).toBe(1);
    expect(app.texts()).toContain(line);
  } finally {
    await app.press("id:story-cleanup");
    await app.waitUntil(() => app.texts().includes("cleaned"), { timeout: 15_000 });
  }
});

test("a draft changed as the conversation switches stays with its own conversation, and the editor that went says nothing", async () => {
  const app = await open();
  await app.press("id:show-empty");
  await app.waitUntil(() => app.texts().includes("session:empty"), { timeout: 20_000 });
  await app.waitFor("id:chat-welcome", { timeout: 15_000 });
  try {
    // The editor that goes is handed the group's draft on its way out; its change came after it
    // was disposed and threw (`RichEditorSession is disposed`), which fails the test here.
    await app.press("id:story-draft-switch");
    await app.waitUntil(() => app.texts().includes("session:group"), { timeout: 15_000 });
    await app.waitFor("text:周报小组", { timeout: 15_000 });
    expect(app.texts()).not.toContain("story draft");
    await app.press("id:show-empty");
    await app.waitUntil(() => app.texts().includes("session:empty"), { timeout: 15_000 });
    await app.waitUntil(() => app.texts().includes("story draft"), { timeout: 15_000 });
  } finally {
    await app.press("id:story-cleanup");
    await app.waitUntil(() => app.texts().includes("cleaned"), { timeout: 15_000 });
  }
});

test("a long conversation opens at its newest line, pages older ones in, and the button comes back down", async () => {
  const app = await open();
  await app.press("id:story-bulk");
  await app.waitUntil(() => app.texts().includes("session:bulk"), { timeout: 100_000 });
  try {
    // The conversation opens with its newest lines. Lines that came as events before it was opened
    // may be held already (the index strip reads them all, so `numbered` counts them, not what the
    // view shows); it used to pass on a link that dropped while the lines were posted, which cut the
    // conversation to its last line. Its first page is enough: each line is a row of its own
    // (`stage-rows.ts`), so the list asks for older ones only when you scroll towards them, below.
    await app.waitUntil(() => lineCount(app) >= 50, { timeout: 20_000 });
    await app.waitUntil(() => numbered(app).includes(130), { timeout: 10_000 });
    // Opened at the foot: the newest is there, and nothing offers a jump down.
    expect(app.enabled("id:scroll-bottom")).toBe(false);
    // Scrolling back brings the button; near the oldest line the next page comes in (the host's list may
    // ask for it as soon as it opens: either way every line ends up loaded and nothing older is offered).
    await app.waitUntil(() => numbered(app).includes(130), { timeout: 10_000 });
    for (let i = 0; i < 20 && !app.enabled("id:scroll-bottom"); i++) {
      await app.scroll("id:transcript", -1500).catch(() => {});
      await app.wait(300);
    }
    expect(app.enabled("id:scroll-bottom")).toBe(true);
    for (let i = 0; i < 8 && lineCount(app) < 130; i++) {
      await app.scroll("id:transcript", -3000).catch(() => {});
      await app.wait(400);
    }
    await app.waitUntil(() => lineCount(app) === 130 && state(app).includes("older:no"), { timeout: 15_000 });
    // A page of older lines comes in above what you are reading without moving it: the first line is
    // further up, a scroll or two away.
    for (let i = 0; i < 6 && !numbered(app).includes(1); i++) {
      await app.scroll("id:transcript", -3000).catch(() => {});
      await app.wait(300);
    }
    await app.waitUntil(() => numbered(app).includes(1), { timeout: 10_000 });
    await app.press("id:scroll-bottom");
    await app.waitUntil(() => numbered(app).includes(130) && !app.enabled("id:scroll-bottom"), { timeout: 10_000 });
  } finally {
    await app.press("id:story-cleanup");
    await app.waitUntil(() => app.texts().includes("cleaned"), { timeout: 30_000 });
  }
}, 170_000);

test("a secondary press on a line opens its menu, and Escape closes it", async () => {
  const app = await open();
  await app.waitFor("text:好的，这是摘要：", { timeout: 15_000 });
  expect(app.shows("id:msg-context-menu")).toBe(false);
  await app.rightClick("id:msg-reply");
  await app.waitFor("id:msg-context-menu", { timeout: 5_000 });
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:msg-context-menu"));
});

test("nothing selected is the invitation to pick a conversation or add a Bot", async () => {
  const app = await open();
  await app.press("id:show-none");
  await app.waitFor(`text:${t.top.pickSession}`, { timeout: 5_000 });
  expect(app.texts()).toContain(t.sidebar.addBot);
  await app.press(`text:${t.sidebar.addBot}`);
  await app.waitUntil(() => app.texts().includes("create-bot"));
});

test("while history is loading for a conversation that already shows its seeded message, the loading indicator renders above it", async () => {
  const app = await open();
  await app.waitFor("text:好的，这是摘要：", { timeout: 15_000 });
  expect(app.shows("id:history-loading")).toBe(false);
  await app.press("id:story-history-loading");
  await app.waitFor("id:history-loading", { timeout: 5_000 });
  expect(app.texts()).toContain(t.stream.loadingHistory);
  expect(app.texts()).toContain("好的，这是摘要：");
  await app.press("id:story-history-loading");
  await app.waitFor("id:history-loading", { state: "gone", timeout: 5_000 });
});
