/** End-to-end UI tests for FileDropPane: Chat/Browse switch, category filters, search, side pane pop-out, and mobile narrow mode. */
import { expect, test } from "nsh/test";
import { FILE_DROP_SESSION_ID } from "@real-bot/protocol";
import { openStory, seeded } from "./fixture";

type App = Awaited<ReturnType<typeof openStory>>;
const stateOf = (app: App) => app.texts().find((x) => x.startsWith("selected:")) ?? "";
const has = (app: App, part: string) => stateOf(app).split(" ").includes(part);

const open = async (options: Parameters<typeof openStory>[1] = {}) => {
  const app = await openStory("shell", { height: 820, ...options }, { elsewhere: seeded.elsewhere });
  await app.waitUntil(() => has(app, "conn:connected"), { timeout: 15_000 });
  await app.waitFor(`id:session-${seeded.writerDirect}`, { timeout: 15_000 });
  return app;
};

test("wide: filedrop switches in-place between Chat and Browse, filters categories, and pops out a right side pane", async () => {
  const app = await open({ width: 1280 });
  await app.press("id:foot-file-drop");
  await app.waitUntil(() => has(app, `selected:${FILE_DROP_SESSION_ID}`), { timeout: 10_000 });
  await app.waitFor("id:filedrop-pane", { timeout: 10_000 });
  await app.waitFor("id:filedrop-mode-switch", { timeout: 10_000 });

  // Initially in Chat mode with composer visible.
  await app.waitFor("id:composer-drop", { timeout: 10_000 });

  // Switch in-place to Browse (archive) mode.
  await app.press("id:filedrop-mode-archive");
  await app.waitFor("id:filedrop-archive", { timeout: 10_000 });
  expect(app.shows("id:composer-drop")).toBe(false);
  expect(app.shows("id:filedrop-cat-all")).toBe(true);
  expect(app.shows("id:filedrop-cat-image")).toBe(true);
  expect(app.shows("id:filedrop-cat-file")).toBe(true);
  expect(app.shows("id:filedrop-cat-link")).toBe(true);
  expect(app.shows("id:filedrop-cat-text")).toBe(true);
  expect(app.shows("id:filedrop-search-input")).toBe(true);
  expect(app.shows("id:filedrop-origin-desktop")).toBe(true);
  expect(app.shows("id:filedrop-origin-remote")).toBe(true);

  // Pop Browse out to the right side pane: main pane flips back to Chat while side pane shows Browse.
  await app.press("id:filedrop-open-side");
  await app.waitFor("id:composer-drop", { timeout: 10_000 });
  await app.waitFor("id:filedrop-archive", { timeout: 10_000 });
  expect(app.shows("id:composer-drop")).toBe(true);
  expect(app.shows("id:filedrop-archive")).toBe(true);
});

test("narrow: filedrop renders mode switch in ChatHeader and switches between Chat and Browse", async () => {
  const app = await open({ width: 390, height: 844 });
  await app.press("id:nav-files");
  await app.waitUntil(() => has(app, `selected:${FILE_DROP_SESSION_ID}`), { timeout: 10_000 });
  await app.waitFor("id:filedrop-pane", { timeout: 10_000 });
  await app.waitFor("id:filedrop-mode-switch", { timeout: 10_000 });

  // Switch to Browse and back to Chat cleanly.
  await app.press("id:filedrop-mode-archive");
  await app.waitFor("id:filedrop-archive", { timeout: 10_000 });
  await app.press("id:filedrop-mode-chat");
  await app.waitFor("id:composer-drop", { timeout: 10_000 });
});
