/** The header, the pane's bar, the tab labels and "elsewhere" on the fixture runtime's conversations. */
import { expect, test } from "nsh/test";
import { openStory } from "./fixture";

const open = async (options: Parameters<typeof openStory>[1] = { height: 3400 }) => {
  const app = await openStory("chat-header", options);
  await app.waitFor("id:header-direct", { timeout: 15_000 });
  return app;
};
const state = (app: Awaited<ReturnType<typeof open>>) => app.texts().find((t) => t.startsWith("settings:")) ?? "";
const log = (app: Awaited<ReturnType<typeof open>>) => app.texts().find((t) => t === "—" || /(^| \| )(create-bot|onboarding|group-settings|bar:trace)/.test(t)) ?? "";

test("a direct's header names the Bot, says its status and who is in it", async () => {
  const app = await open();
  expect(app.shows("id:header-direct >> text:Writer")).toBe(true);
  expect(app.shows("id:header-direct >> text:你 ↔ Writer")).toBe(true);
  expect(app.shows("id:header-direct >> text:空闲")).toBe(true);
  expect(app.shows("id:header-direct >> text:fixture")).toBe(true);
  // A group lists its members and has the group's own settings label; a direct has the Bot's.
  expect(app.shows("id:header-group >> text:周报小组")).toBe(true);
  expect(app.shows("id:header-group >> text:在场: 你, Writer, Editor")).toBe(true);
  expect(app.shows("id:header-group >> text:群组设置")).toBe(true);
  expect(app.shows("id:header-direct >> text:Bot 设置")).toBe(true);
});

test("pin and settings are the header's buttons and take their state from the caller", async () => {
  const app = await open();
  expect(state(app)).toContain("pinned:0");
  await app.press("id:header-direct >> id:top-pin");
  await app.waitUntil(() => state(app).includes("pinned:1"));
  expect(app.shows("id:header-direct >> text:已置顶")).toBe(true);
  await app.press("id:header-direct >> id:top-pin");
  await app.waitUntil(() => state(app).includes("pinned:0"));
  await app.press("id:header-direct >> id:top-settings");
  await app.waitUntil(() => state(app).includes("settings:on"));
  // The identity is the same button as the settings one.
  await app.press("id:header-direct >> id:top-identity");
  await app.waitUntil(() => state(app).includes("settings:off"));
});

test("the group header's settings button reaches the caller", async () => {
  const app = await open();
  await app.press("id:header-group >> id:top-settings");
  await app.waitUntil(() => log(app).includes("group-settings"));
});

test("the file drop has no actions, and with no conversation the header asks for one", async () => {
  const app = await open();
  expect(app.shows("id:header-file >> id:top-file-identity")).toBe(true);
  expect(app.count("id:header-file >> id:top-pin")).toBe(0);
  expect(app.count("id:header-file >> id:top-settings")).toBe(0);
  expect(app.shows("id:header-none >> text:选择一个会话")).toBe(true);
  expect(app.count("id:header-none >> id:top-pin")).toBe(0);
});

test("on a phone the actions fold into a sheet and back leaves the conversation", async () => {
  const app = await open({ width: 420, height: 3400 });
  expect(app.count("id:header-direct >> id:top-actions")).toBe(0);
  await app.press("id:header-direct >> id:top-more");
  await app.waitFor("id:mobile-pin");
  await app.press("id:mobile-pin");
  await app.waitUntil(() => state(app).includes("pinned:1"));
  await app.waitFor("id:mobile-pin", { state: "gone" });
  await app.press("id:header-direct >> id:top-more");
  await app.press("id:mobile-settings");
  await app.waitUntil(() => state(app).includes("settings:on"));
  expect(app.shows("id:header-direct >> id:top-back")).toBe(true);
});

test("on a phone a project session's context usage sits at the header's right and opens its figures", async () => {
  const app = await open({ width: 390, height: 3400 });
  expect(app.count("id:header-project >> id:top-context")).toBe(0);
  await app.press("id:header-context-normal");
  await app.waitFor("id:header-project >> id:top-context", { timeout: 5_000 });
  expect(app.shows("id:header-project >> id:top-context-ring")).toBe(true);
  expect(app.shows("id:header-project >> id:top-context >> text:34%")).toBe(true);
  expect(app.shows("label:上下文占用：68k / 200k tokens（34%）")).toBe(true);
  const normalColor = app.spanStyle("id:header-project >> id:top-context >> text:34%").color;

  await app.press("id:header-project >> id:top-context");
  await app.waitFor("id:context-sheet", { timeout: 5_000 });
  expect(app.shows("id:context-used >> text:68k tokens")).toBe(true);
  expect(app.shows("id:context-window >> text:200k tokens")).toBe(true);
  expect(app.shows("id:context-left >> text:132k tokens")).toBe(true);
  expect(app.shows("id:context-model >> text:claude-opus-4-6")).toBe(true);
  expect(app.count("id:context-window-unknown")).toBe(0);
  await app.press("id:context-sheet >> id:bottom-sheet-close");
  await app.waitFor("id:context-sheet", { state: "gone", timeout: 5_000 });

  await app.press("id:header-context-high");
  await app.waitUntil(() => app.shows("id:header-project >> id:top-context >> text:92%"), { timeout: 5_000 });
  expect(app.spanStyle("id:header-project >> id:top-context >> text:92%").color).not.toBe(normalColor);

  // A model that does not say its window: the count beside a dashed ring, and the sheet says why there is no more.
  await app.press("id:header-context-nolimit");
  await app.waitUntil(() => app.shows("id:header-project >> id:top-context >> text:42.3k"), { timeout: 5_000 });
  await app.press("id:header-project >> id:top-context");
  await app.waitFor("id:context-window-unknown", { timeout: 5_000 });
  expect(app.shows("id:context-used >> text:42.3k tokens")).toBe(true);
  expect(app.shows("id:context-window >> text:未知")).toBe(true);
  expect(app.count("id:context-left")).toBe(0);
  expect(app.count("id:context-model")).toBe(0);
  await app.press("id:context-sheet >> id:bottom-sheet-close");
  await app.waitFor("id:context-sheet", { state: "gone", timeout: 5_000 });

  await app.press("id:header-context-clear");
  await app.waitFor("id:header-project >> id:top-context", { state: "gone", timeout: 5_000 });
});

test("on a phone the context sheet stays up and follows the figures a run reports while it is open", async () => {
  const app = await open({ width: 390, height: 3400 });
  await app.press("id:header-context-rising");
  await app.waitFor("id:header-project >> id:top-context >> text:34%", { timeout: 5_000 });
  await app.press("id:header-project >> id:top-context");
  await app.waitFor("id:context-used >> text:68k tokens", { timeout: 5_000 });
  // The run reports again (the session a new summary): the same sheet, the new figures.
  await app.waitFor("id:context-used >> text:184k tokens", { timeout: 5_000 });
  expect(app.shows("id:context-sheet")).toBe(true);
  expect(app.shows("id:context-left >> text:16k tokens")).toBe(true);
  expect(app.shows("id:context-figures >> text:92%")).toBe(true);
  expect(app.count("id:context-sheet")).toBe(1);
  // Then a model with no window: the rows that need one go, the note comes.
  await app.waitFor("id:context-window >> text:未知", { timeout: 5_000 });
  expect(app.shows("id:context-sheet")).toBe(true);
  expect(app.shows("id:context-used >> text:42.3k tokens")).toBe(true);
  expect(app.count("id:context-left")).toBe(0);
  expect(app.count("id:context-model")).toBe(0);
  expect(app.shows("id:context-window-unknown")).toBe(true);
  await app.press("id:context-sheet >> id:bottom-sheet-close");
  await app.waitFor("id:context-sheet", { state: "gone", timeout: 5_000 });
});

test("on a desktop the header has no context button: the composer's ring stays beside Send", async () => {
  const app = await open();
  await app.press("id:header-context-normal");
  expect(app.shows("id:header-project >> text:Claude Code · ~/my-projects/real-bot")).toBe(true);
  expect(app.count("id:header-project >> id:top-context")).toBe(0);
});

test("a pane's bar names the conversation and runs the tab's actions", async () => {
  const app = await open();
  expect(app.shows("id:bar-direct >> id:bar-title")).toBe(true);
  expect(app.shows("id:bar-direct >> text:Writer")).toBe(true);
  expect(app.shows("id:bar-direct >> text:fixture")).toBe(true);
  await app.press("id:bar-direct >> id:bar-action-pin");
  await app.waitUntil(() => state(app).includes("pinned:1"));
  await app.press("id:bar-direct >> id:bar-action-settings");
  await app.waitUntil(() => state(app).includes("settings:on"));
  // The identity opens the settings too.
  await app.press("id:bar-direct >> id:bar-identity");
  await app.waitUntil(() => state(app).includes("settings:off"));
  await app.press("id:bar-direct >> id:bar-action-trace");
  await app.waitUntil(() => log(app).includes("bar:trace"));
  // The flow's action carries its word.
  expect(app.shows("id:bar-direct >> text:经过")).toBe(true);
});

test("a project session's bar and tab say the agent and the directory", async () => {
  const app = await open();
  expect(app.shows("id:bar-project >> text:Claude Code · ~/my-projects/real-bot")).toBe(true);
  expect(app.shows("id:tab-project >> text:Deskfolk")).toBe(true);
  expect(app.shows("id:tab-file >> id:tab-file-mark")).toBe(true);
  expect(app.shows("id:tab-direct >> text:Writer")).toBe(true);
  expect(app.shows("id:tab-group >> text:周报小组")).toBe(true);
});

test("a project session's bar git pill mirrors the sidebar git status badge", async () => {
  const app = await open();
  const pill = "id:bar-project >> id:bar-git-branch";
  await app.press("id:bar-git-seed-status");
  await app.waitFor(pill, { timeout: 5_000 });
  expect(app.shows(`${pill} >> text:main`)).toBe(true);
  expect(app.shows(`${pill} >> text:⇡8`)).toBe(true);
  expect(app.shows(`${pill} >> text:⇣2`)).toBe(true);
  expect(app.shows(`${pill} >> text:+2`)).toBe(true);
  expect(app.shows(`${pill} >> text:*3`)).toBe(true);
  expect(app.shows(`${pill} >> id:bar-git-status-branch`)).toBe(true);
  expect(app.shows(`${pill} >> id:bar-git-status-ahead`)).toBe(true);
  expect(app.shows(`${pill} >> id:bar-git-status-behind`)).toBe(true);
  expect(app.shows(`${pill} >> id:bar-git-status-staged`)).toBe(true);
  expect(app.shows(`${pill} >> id:bar-git-status-dirty`)).toBe(true);
  const normalBranchColor = app.spanStyle(`${pill} >> text:main`).color;
  const normalDirtyColor = app.spanStyle(`${pill} >> text:*3`).color;

  await app.press("id:bar-git-seed-conflict");
  await app.waitFor(`${pill} >> text:9f8e7d6`, { timeout: 5_000 });
  expect(app.shows(`${pill} >> text:*2`)).toBe(true);
  expect(app.count(`${pill} >> id:bar-git-status-ahead`)).toBe(0);
  expect(app.count(`${pill} >> id:bar-git-status-behind`)).toBe(0);
  expect(app.count(`${pill} >> id:bar-git-status-staged`)).toBe(0);
  expect(app.spanStyle(`${pill} >> text:9f8e7d6`).color).not.toBe(normalBranchColor);
  expect(app.spanStyle(`${pill} >> text:*2`).color).not.toBe(normalDirtyColor);

  await app.press("id:bar-git-seed-multi");
  await app.waitFor(`${pill} >> text:2 个仓库`, { timeout: 5_000 });
  expect(app.count(`${pill} >> id:bar-git-status-dirty`)).toBe(0);

  await app.press("id:bar-git-seed-clear");
  await app.waitFor(pill, { state: "gone", timeout: 5_000 });
});

test("a Bot that works in another conversation is said on the direct, and only then", async () => {
  const app = await open();
  expect(app.count("id:elsewhere")).toBe(0);
  expect(app.count("id:header-direct >> id:top-elsewhere")).toBe(0);
  await app.press("id:toggle-elsewhere");
  await app.waitUntil(() => state(app).includes("elsewhere:on"));
  await app.waitFor("id:header-direct >> id:top-elsewhere", { timeout: 10_000 });
  await app.waitFor("id:elsewhere");
  // Status shows in the header's subtitle rather than a duplicate dot on the avatar; the tab keeps its dot.
  expect(app.shows("id:header-direct >> id:top-status >> text:思考中")).toBe(true);
  expect(app.count("id:header-direct >> id:top-status-dot")).toBe(0);
  expect(app.count("id:bar-direct >> id:avatar-status-dot")).toBe(0);
  expect(app.shows("id:tab-direct >> id:avatar-status-dot")).toBe(true);
  await app.press("id:toggle-elsewhere");
  await app.waitFor("id:header-direct >> id:top-elsewhere", { state: "gone" });
});
