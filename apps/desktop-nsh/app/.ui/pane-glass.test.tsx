/**
 * Glass content (ADR 0106, `content_glass`) reaches every pane, not only conversations: spending,
 * usage, the calendar and roles paint their own ground while the cards are solid, and leave it to the
 * docked pane's glass card once glass content is on. The window says it has material (`material:
 * "glass"`), as the macOS shell does.
 */
import { expect, test } from "nsh/test";
import { openApp, seeded } from "./fixture";

type App = Awaited<ReturnType<typeof openApp>>;
/** A tab's ×, by its name (`pane.closeTab`). */
const CLOSE_TAB = "label:关闭标签页";
const clear = (value: string | undefined) => /^(transparent|#00000000)$/.test(value ?? "transparent");

const PANES = [
  { open: "id:wb-new-pane-spend", root: "id:spend-view", solid: "#f7f9f9ff" },
  { open: "id:wb-new-pane-usage", root: "id:usage-tab", solid: "#f7f9f9ff" },
  { open: "id:wb-new-pane-routines", root: "id:routine-calendar", solid: "#ffffffff" },
  { open: "id:wb-new-pane-roles", root: "id:roles-page", solid: "#ffffffff" },
  { open: "id:wb-new-pane-mail", root: "id:mail-pane", solid: "#ffffffff" },
];

/** Opens each pane from the empty pane, checks its ground, and puts it away again. */
async function eachPane(app: App, check: (ground: string | undefined, solid: string) => boolean): Promise<void> {
  for (const pane of PANES) {
    await app.waitFor(pane.open, { timeout: 10_000 });
    await app.press(pane.open);
    await app.waitFor(pane.root, { timeout: 10_000 });
    await app.waitUntil(() => check(app.viewStyle(pane.root).backgroundColor, pane.solid), { timeout: 8000 });
    await app.press(CLOSE_TAB);
    await app.waitFor(pane.root, { state: "gone", timeout: 10_000 });
  }
}

async function interfaceSettings(app: App, run: () => Promise<void>): Promise<void> {
  await app.press("id:foot-settings");
  await app.waitFor("id:settings-tab-interface", { timeout: 10_000 });
  await app.press("id:settings-tab-interface");
  await app.waitFor("id:interface-tab", { timeout: 10_000 });
  await run();
  await app.press("id:settings-close");
  await app.waitFor("id:settings-modal", { state: "gone" });
}

test("spending, usage, the calendar and roles leave their ground to a glass card, and keep it when solid", async () => {
  const app = await openApp({}, { material: "glass" });
  await app.waitFor(`id:session-${seeded.writerDirect}`, { timeout: 15_000 });
  try {
    await eachPane(app, (ground, solid) => ground === solid);
    await interfaceSettings(app, async () => {
      await app.waitFor("id:behaviour-content_glass-clear");
      await app.press("id:behaviour-content_glass-clear");
    });
    await eachPane(app, (ground) => clear(ground));
  } finally {
    await interfaceSettings(app, async () => {
      await app.waitFor("id:behaviour-content_glass-default");
      await app.press("id:behaviour-content_glass-default");
    });
  }
});
