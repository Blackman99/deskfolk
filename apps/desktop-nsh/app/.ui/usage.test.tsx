import { expect, test } from "nsh/test";
import { openStory } from "./fixture";

const open = async (options: Parameters<typeof openStory>[1] = {}) => {
  const app = await openStory("usage", options);
  await app.waitFor("id:usage-board", { timeout: 15_000 });
  return app;
};

test("the tab lays out a card per account, each window a bar, today-only agents as chips", async () => {
  const app = await open();
  // Claude: one account, three windows (the model's one on a line with its length).
  await app.waitFor("id:usage-account-");
  expect(app.texts()).toContain("已用38%");
  expect(app.texts()).toContain("已用19%");
  expect(app.texts()).toContain("已用45%");
  expect(app.texts()).toContain("Opus · 7 天");
  expect(app.count("id:usage-window-Opus")).toBe(1);
  expect(app.texts()).toContain("5 小时");
  // Codex: two accounts, each in a card of its own.
  expect(app.count("id:usage-account-/x/.codex-b")).toBe(1);
  expect(app.texts()).toContain("已用92%");
  expect(app.texts()).toContain("已用10%");
  expect(app.count("id:usage-account-plan")).toBe(3);
  // The bars, not dials; Grok has this app's records of today only.
  expect(app.shows("id:usage-gauges")).toBe(false);
  expect(app.shows("id:usage-today-only")).toBe(true);
  expect(app.shows("id:usage-chip-grok")).toBe(true);
  expect(app.texts()).toContain("今天 12 轮 · 340k token");
  expect(app.texts()).toContain("今天 31 轮 · 1.2M token");
  expect(app.shows("id:usage-checked")).toBe(true);
  const texts = app.texts();
  expect(texts).toContain("5 分钟前查的");
  expect(texts.indexOf("用量")).toBeLessThan(texts.indexOf("用量挂件"));
  expect(texts.indexOf("用量挂件")).toBeLessThan(texts.indexOf("5 分钟前查的"));
  expect(texts.indexOf("5 分钟前查的")).toBeLessThan(texts.indexOf("刷新"));
});

test("each card loads on its own: placeholders before any answer, then a spinner per account until its own answer", async () => {
  const app = await open();
  await app.press("id:staged");
  // Nothing answered yet: the bar and Refresh are there, the board's placeholders stand in.
  await app.waitFor("id:usage-board-skeleton");
  expect(app.shows("id:usage-board")).toBe(false);
  expect(app.shows("id:usage-refresh")).toBe(true);
  // The first answer: every card there, each account still being asked.
  await app.waitFor("id:usage-board");
  expect(app.shows("id:usage-board-skeleton")).toBe(false);
  await app.waitUntil(() => app.count("id:usage-account-loading") === 3);
  expect(app.count("id:usage-account-skeleton")).toBe(2);
  // Codex's second account keeps the numbers it had while it is asked again.
  expect(app.texts()).toContain("已用10%");
  expect(app.texts()).not.toContain("已用38%");
  // Claude answers first: its card fills, the others still turn.
  await app.waitUntil(() => app.count("id:usage-account-loading") === 2, { timeout: 5000 });
  expect(app.texts()).toContain("已用38%");
  expect(app.count("id:usage-account-skeleton")).toBe(1);
  await app.waitUntil(() => app.count("id:usage-account-loading") === 1, { timeout: 5000 });
  expect(app.texts()).toContain("已用92%");
  expect(app.count("id:usage-account-skeleton")).toBe(0);
  await app.waitUntil(() => app.count("id:usage-account-loading") === 0, { timeout: 5000 });
  await app.waitUntil(() => app.enabled("id:usage-refresh"));
});

test("a first ask that fails says so instead of placeholders, and Refresh brings the board", async () => {
  const app = await open();
  await app.press("id:fail-first");
  await app.waitFor("id:usage-board-failed");
  expect(app.shows("id:usage-board-skeleton")).toBe(false);
  expect(app.texts()).toContain("没查到用量");
  await app.waitUntil(() => app.enabled("id:usage-refresh"));
  await app.press("id:usage-refresh");
  await app.waitFor("id:usage-board");
  expect(app.shows("id:usage-board-failed")).toBe(false);
  expect(app.texts()).toContain("已用38%");
});

test("the phone's page shows Back, Refresh and placeholder dials before the first answer", async () => {
  const app = await open({ width: 400, height: 800 });
  await app.waitFor("id:usage-page");
  await app.press("id:staged-phone");
  await app.waitFor("id:usage-board-skeleton");
  expect(app.shows("id:usage-page-back")).toBe(true);
  expect(app.shows("id:usage-refresh")).toBe(true);
  // The first answer: the cards, Claude's and Codex's own as placeholder dials, turning.
  await app.waitFor("id:usage-board");
  await app.waitUntil(() => app.count("id:usage-account-skeleton") === 2);
  expect(app.count("id:usage-account-loading")).toBe(3);
  await app.waitUntil(() => app.count("id:usage-account-loading") === 0, { timeout: 8000 });
  await app.waitFor("id:usage-gauges");
  expect(app.texts()).toContain("38%");
});

test("the cards go to more or fewer columns as the width moves under a divider in hand, not at the release", async () => {
  // The board is the window less the story's side column and the tab's padding (268 points):
  // 1132 holds three columns of cards, 832 two, 632 one.
  const app = await open({ width: 1400, height: 760 });
  const rows = () => app.count("id:usage-board-row");
  const codexRows = () => app.count("id:usage-agent-codex >> id:usage-board-cards");
  // Three columns: Claude's card and Codex's two share a row.
  await app.waitUntil(() => rows() === 1);
  expect(codexRows()).toBe(1);
  await app.press("id:resize-begin");
  // Two: Codex takes a row of its own, its accounts still side by side.
  await app.setViewport(1100, 760);
  await app.waitUntil(() => rows() === 2);
  expect(codexRows()).toBe(1);
  // One: Codex's accounts stack.
  await app.setViewport(900, 760);
  await app.waitUntil(() => codexRows() === 2);
  // And back out while still held.
  await app.setViewport(1400, 760);
  await app.waitUntil(() => rows() === 1);
  await app.press("id:resize-end");
  expect(rows()).toBe(1);
  expect(codexRows()).toBe(1);
});

test("Refresh asks again and the bar switches the floating ball off and on", async () => {
  const app = await open();
  await app.press("id:place-default");
  await app.press("id:usage-refresh");
  await app.waitFor("text:正在刷新…", { timeout: 2000 }).catch(() => {});
  await app.waitUntil(() => app.enabled("id:usage-refresh"));
  // The widget switch stays in the header and toggles the ball directly.
  expect(app.shows("id:usage-tab-widget")).toBe(true);
  await app.waitFor("id:usage-ball");
  await app.press("id:usage-tab-widget");
  await app.waitFor("id:usage-ball", { state: "gone" });
  expect(app.texts().some((t) => t.includes('"hidden":true'))).toBe(true);
  expect(app.storage()["real-bot-usage-widget"]).toContain('"hidden":true');
  await app.press("id:usage-tab-widget");
  await app.waitFor("id:usage-ball");
  expect(app.storage()["real-bot-usage-widget"]).toContain('"hidden":false');
  // Hiding the ball from its context menu syncs with the switch so pressing it brings the ball back.
  await app.rightClick("id:usage-ball");
  await app.waitFor("id:usage-menu-hide");
  await app.press("id:usage-menu-hide");
  await app.waitFor("id:usage-ball", { state: "gone" });
  expect(app.storage()["real-bot-usage-widget"]).toContain('"hidden":true');
  await app.press("id:usage-tab-widget");
  await app.waitFor("id:usage-ball");
});

test("pointed at, the ball opens a column of the agents, each ringed; an agent's card lists its accounts", async () => {
  const app = await open();
  await app.press("id:place-default");
  await app.waitFor("id:usage-ball");
  expect(app.shows("id:usage-column")).toBe(false);
  await app.hover("id:usage-ball");
  await app.waitFor("id:usage-column");
  expect(app.shows("id:usage-bubble-claude_code:")).toBe(true);
  expect(app.shows("id:usage-bubble-codex:")).toBe(true);
  expect(app.shows("id:usage-bubble-grok:")).toBe(true);
  // The nearly spent Codex window says so in the bubble's label, Grok has only its day.
  await app.waitFor("label:Codex 已用92%");
  await app.waitFor("label:Grok");
  await app.hover("id:usage-bubble-codex:");
  await app.waitFor("id:usage-card-codex:");
  expect(app.count("id:usage-card-codex: >> id:usage-account-plan")).toBe(2);
  expect(app.shows("id:usage-card-claude_code:")).toBe(false);
  await app.hover("id:usage-bubble-grok:");
  await app.waitFor("id:usage-card-grok:");
  await app.waitFor("id:usage-card-note");
  expect(app.shows("id:usage-card-codex:")).toBe(false);
});

test("a press pins the card open, Escape folds everything", async () => {
  const app = await open();
  await app.press("id:place-default");
  await app.press("id:usage-ball");
  await app.waitFor("id:usage-column");
  // Opened by a press: the first agent's card comes with it.
  await app.waitFor("id:usage-card-claude_code:");
  expect(app.texts().some((t) => t.includes('"open":true'))).toBe(true);
  await app.press("id:usage-bubble-codex:");
  await app.waitFor("id:usage-card-codex:");
  await app.press("id:usage-card-refresh");
  await app.keyboard.press("escape");
  await app.waitFor("id:usage-card-codex:", { state: "gone" });
  await app.waitFor("id:usage-column", { state: "gone" });
  expect(app.texts().some((t) => t.includes('"open":false'))).toBe(true);

  // The expanded card also carries an explicit Hide button so hiding does not rely on right click alone.
  await app.press("id:usage-ball");
  await app.waitFor("id:usage-card-claude_code:");
  await app.press("id:usage-card-hide");
  await app.waitFor("id:usage-ball", { state: "gone" });
  expect(app.storage()["real-bot-usage-widget"]).toContain('"hidden":true');
  expect(app.shows("id:usage-tab-widget")).toBe(true);
});

test("dragged by a side it docks there, dragged inward it floats free, and the place is remembered", async () => {
  const app = await open();
  await app.press("id:place-default");
  await app.waitFor("id:usage-ball");
  await app.drag("id:usage-ball", { x: -400, y: 200 });
  await app.waitUntil(() => app.texts().some((t) => t.includes('"dock":null')));
  expect(app.texts().some((t) => t.includes('"hidden":false'))).toBe(true);
  expect(app.storage()["real-bot-usage-widget"]).toContain('"dock":null');
  await app.drag("id:usage-ball", { x: -2000, y: 0 });
  await app.waitUntil(() => app.texts().some((t) => t.includes('"dock":"left"')));
  expect(app.storage()["real-bot-usage-widget"]).toContain('"dock":"left"');
});

test("with no agents the widget has no ball and the board says so", async () => {
  const app = await open();
  await app.press("id:no-agents");
  await app.waitFor("id:usage-board-empty");
  await app.waitFor("id:usage-ball", { state: "gone" });
  await app.press("id:show-widget");
  await app.waitFor("id:usage-card-empty");
  expect(app.shows("id:usage-empty")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("id:usage-card-empty", { state: "gone" });
});

test("the phone's page is the board in one column of dials, with Back and Refresh", async () => {
  const app = await open({ width: 400, height: 800 });
  await app.waitFor("id:usage-page");
  await app.waitFor("id:usage-gauges");
  expect(app.shows("id:usage-tab")).toBe(false);
  // A dial says the number inside the ring and "used" under it.
  expect(app.texts()).toContain("38%");
  expect(app.texts()).toContain("已用");
  expect(app.texts()).toContain("5 小时");
  expect(app.shows("id:usage-today-only")).toBe(true);
  await app.press("id:usage-refresh");
  await app.press("id:usage-page-back");
  await app.waitFor("text:back:1");
});
