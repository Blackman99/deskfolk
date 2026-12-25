/** The folded rail: its order and marks, its tooltips and their grace, the footer and the tools menu flown out beside it. */
import { expect, test } from "nsh/test";
import { copyFor } from "../src/m/copy";
import { openStory, seeded } from "./fixture";

const t = copyFor("zh");
type App = Awaited<ReturnType<typeof open>>;
const open = async (options: Parameters<typeof openStory>[1] = { height: 900 }) => {
  const app = await openStory("sidebar-rail", options);
  await app.waitFor(`id:rail-session-${seeded.group}`, { timeout: 15_000 });
  return app;
};
const log = (app: App) => app.texts().find((x) => x === "—" || /^(rail-|search|expand|menu:|drag(-end|-cancel)?:|workspace-toggle|lift|create|spend|routines|usage|roles|terminal|foot-|narrow-|archived|fab|screen)/.test(x)) ?? "";
const state = (app: App) => app.texts().find((x) => x.startsWith("selected:")) ?? "";
const rail = (id: string) => `id:rail-session-${id}`;

test("the rail lists the conversations as avatars, the file drop in a section of its own", async () => {
  const app = await open();
  expect(app.shows(rail(seeded.writerDirect))).toBe(true);
  expect(app.shows(rail(seeded.group))).toBe(true);
  expect(app.shows("id:rail-file-drop")).toBe(true);
  // The file drop, then the Bots' section: one divider. Pinning the group makes a section before them.
  expect(app.count("id:rail-divider")).toBe(1);
  await app.press("id:story-pin");
  await app.waitUntil(() => app.count("id:rail-divider") === 2);
  await app.press("id:story-pin");
  await app.waitUntil(() => app.count("id:rail-divider") === 1);
  // Hiding the group takes its avatar away.
  await app.press("id:story-hide-group");
  await app.waitFor(rail(seeded.group), { state: "gone" });
});

test("a project session is a section of its own and wears its agent's mark, with no dot while the agent is quiet", async () => {
  const app = await open();
  await app.press("id:story-extras");
  await app.waitFor("id:rail-agent");
  expect(app.count("id:rail-divider")).toBe(2);
  expect(app.shows("id:rail-session-project-story >> id:rail-agent")).toBe(true);
  expect(app.shows("id:rail-session-project-story >> id:rail-agent-busy")).toBe(false);
});

test("what waits on you is a badge with its count, and unread is another", async () => {
  const app = await open();
  expect(app.shows(`${rail(seeded.group)} >> id:rail-badge-waiting`)).toBe(true);
  expect(app.shows(`${rail(seeded.group)} >> text:2`)).toBe(true);
  expect(app.shows(`${rail(seeded.writerDirect)} >> id:rail-badge`)).toBe(true);
  expect(app.shows(`${rail(seeded.writerDirect)} >> text:4`)).toBe(true);
  expect(app.shows(`${rail(seeded.writerDirect)} >> id:rail-badge-waiting`)).toBe(false);
});

test("an avatar opens its conversation, its menu and the start of a drag; the rail's buttons expand and search", async () => {
  const app = await open();
  await app.press(rail(seeded.group));
  await app.waitUntil(() => state(app).includes(`selected:${seeded.group}`));
  expect(app.shows(`id:rail-active-${seeded.group}`)).toBe(true);
  await app.rightClick(rail(seeded.writerDirect));
  await app.waitUntil(() => log(app).includes("menu:direct"));
  // A press that stays put selected it and began nothing; pulled away, it is a drag.
  expect(log(app).startsWith("drag")).toBe(false);
  await app.drag(rail(seeded.writerDirect), { x: 90, y: 0 });
  await app.waitUntil(() => log(app).includes("drag-end:direct"));
  await app.press("id:rail-expand");
  await app.waitUntil(() => log(app).includes("expand"));
  await app.press("id:rail-search");
  await app.waitUntil(() => log(app).includes("search"));
  expect(app.shows("id:rail-tip-search")).toBe(false);
});

test("the working filter keeps what is waiting or unread, and stays pressed", async () => {
  const app = await open();
  await app.press("id:story-pin");
  await app.press("id:rail-working");
  // Both rows have something on them (an approval, unread), so both stay; the divider is the pin's.
  expect(app.shows(rail(seeded.group))).toBe(true);
  expect(app.shows(rail(seeded.writerDirect))).toBe(true);
  await app.press("id:rail-working");
});

test("a tip shows for the pointer, stays while it rests on the tip, and goes when the pointer leaves", async () => {
  const app = await open({ height: 900, clock: {} });
  const tip = `id:rail-tip-${seeded.group}`;
  await app.hover(rail(seeded.group));
  // The tip waits 200 ms for the pointer to rest. (Once a hover settled that wait before it resolved:
  // the folks' endless blinks kept the page busy, and the driver ran the clock while it waited.)
  await app.clock!.runFor(120);
  expect(app.shows(tip)).toBe(false);
  await app.clock!.runFor(100);
  expect(app.shows(tip)).toBe(true);
  // The title, then what the avatar shows: the approvals waiting.
  expect(app.shows(`${tip} >> text:周报小组`)).toBe(true);
  expect(app.shows(`${tip} >> text:${t.sidebar.statusWaitingApproval} 2`)).toBe(true);
  // Onto the tip and it stays, past the grace.
  await app.hover(tip);
  await app.clock!.runFor(400);
  expect(app.shows(tip)).toBe(true);
  await app.hover("id:rail-expand");
  await app.clock!.runFor(100);
  expect(app.shows(tip)).toBe(false);
});

test("leaving the button closes the tip only after the grace", async () => {
  const app = await open({ height: 900, clock: {} });
  const tip = `id:rail-tip-${seeded.group}`;
  await app.hover(rail(seeded.group));
  await app.clock!.runFor(250);
  expect(app.shows(tip)).toBe(true);
  await app.hover("id:rail-search");
  await app.clock!.runFor(100);
  expect(app.shows(tip)).toBe(true);
  await app.clock!.runFor(60);
  expect(app.shows(tip)).toBe(false);
});

test("a tip shows the unread count, a press closes it, and Escape dismisses it", async () => {
  const app = await open();
  const direct = `id:rail-tip-${seeded.writerDirect}`;
  await app.hover(rail(seeded.writerDirect));
  await app.wait(260);
  expect(app.shows(`${direct} >> text:${t.sidebar.unread} 4`)).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor(direct, { state: "gone" });
  await app.hover("id:rail-expand");
  await app.wait(260);
  expect(app.shows("id:rail-tip-expand")).toBe(true);
  await app.press("id:rail-expand");
  await app.waitFor("id:rail-tip-expand", { state: "gone" });
});

test("the rail's tip names the shortcut", async () => {
  const app = await open();
  await app.hover("id:rail-search");
  await app.wait(260);
  expect(app.shows(`id:rail-tip-search >> text:${t.sidebar.searchShort}`)).toBe(true);
  // The workspace is set in the fixture: its button toggles.
  await app.hover("id:rail-workspace");
  await app.wait(260);
  expect(app.shows(`id:rail-tip-workspace >> text:${t.sidebar.workspace}`)).toBe(true);
  expect(app.shows(`id:rail-tip-workspace >> text:${t.sidebar.workspaceUnset}`)).toBe(false);
  await app.press("id:rail-workspace");
  await app.waitUntil(() => state(app).includes("workspace:on"));
});

test("a control that cannot act still explains itself, and its press does nothing", async () => {
  const app = await open();
  await app.press("id:story-no-workspace");
  await app.hover("id:rail-workspace");
  await app.wait(260);
  expect(app.shows(`id:rail-tip-workspace >> text:${t.sidebar.workspace}`)).toBe(true);
  expect(app.shows(`id:rail-tip-workspace >> text:${t.sidebar.workspaceUnset}`)).toBe(true);
  // Readers hear it is disabled (a test cannot press it), and nothing was toggled.
  expect(app.enabled("id:rail-workspace")).toBe(false);
  await expect(app.press("id:rail-workspace")).rejects.toMatchObject({ code: "ERR_NSH_TEST_DISABLED" });
  expect(state(app)).toContain("workspace:off");
  expect(log(app)).not.toContain("workspace-toggle");
});

test("the rail's tools open a menu out to the side that closes on Escape, a press elsewhere and a choice", async () => {
  const app = await open();
  await app.press("id:rail-tools");
  await app.waitFor("id:sidebar-tools-menu");
  expect(app.count("id:tools-routines")).toBe(1);
  expect(app.shows("id:tools-usage")).toBe(true);
  expect(app.shows("id:tools-roles")).toBe(true);
  expect(app.shows("id:tools-screen")).toBe(false);
  expect(app.shows("id:tools-workspace")).toBe(false);
  await app.keyboard.press("escape");
  await app.waitFor("id:sidebar-tools-menu", { state: "gone" });
  await app.press("id:rail-tools");
  await app.waitFor("id:sidebar-tools-menu");
  await app.press("id:story-pin");
  await app.waitFor("id:sidebar-tools-menu", { state: "gone" });
  // Each opening waits for the menu, as the first two do: right after a close it can show a few
  // frames after the press settles (on Windows' runners it was not there yet).
  await app.press("id:rail-tools");
  await app.waitFor("id:sidebar-tools-menu");
  await app.press("id:tools-spend");
  await app.waitUntil(() => log(app).includes("rail-spend"));
  await app.waitFor("id:sidebar-tools-menu", { state: "gone" });
  await app.press("id:rail-tools");
  await app.waitFor("id:sidebar-tools-menu");
  // 终端 is a level of its own: its press opens it, and only its rows act.
  await app.press("id:tools-terminal");
  await app.waitFor("id:tools-terminal-menu");
  expect(log(app)).not.toContain("rail-terminal");
  await app.press("id:tools-terminal-new");
  await app.waitUntil(() => log(app).includes("rail-terminal"));
  await app.waitFor("id:sidebar-tools-menu", { state: "gone" });
  await app.press("id:rail-tools");
  await app.waitFor("id:sidebar-tools-menu");
  await app.press("id:tools-archived");
  await app.waitUntil(() => log(app).includes("rail-archived"));
});

test("on the workbench 终端 opens a level beside it: a new terminal, then the ones no tab shows to reattach", async () => {
  const app = await open();
  await app.press("id:rail-tools");
  await app.waitFor("id:sidebar-tools-menu");
  expect(app.shows(`id:tools-terminal >> text:${t.terminal.title}`)).toBe(true);
  expect(app.shows("id:tools-terminal-menu")).toBe(false);
  // Pointed at, it opens; pointing at another row closes it again, the menu staying.
  await app.hover("id:tools-terminal");
  await app.waitFor("id:tools-terminal-menu");
  expect(app.shows(`id:tools-terminal-new >> text:${t.terminal.newTab}`)).toBe(true);
  expect(app.texts()).toContain(t.pane.runningTerminals);
  expect(app.count("id:tools-reattach")).toBe(2);
  expect(app.shows("id:tools-reattach >> text:workspace")).toBe(true);
  expect(app.shows("id:tools-reattach >> text:real-bot · 已结束")).toBe(true);
  await app.hover("id:tools-spend");
  await app.waitFor("id:tools-terminal-menu", { state: "gone" });
  expect(app.shows("id:sidebar-tools-menu")).toBe(true);
  // Escape closes the level first, then the menu.
  await app.press("id:tools-terminal");
  await app.waitFor("id:tools-terminal-menu");
  await app.keyboard.press("escape");
  await app.waitFor("id:tools-terminal-menu", { state: "gone" });
  expect(app.shows("id:sidebar-tools-menu")).toBe(true);
  // A row reattaches and closes it all; that one has a tab now, so it is no longer offered.
  await app.press("id:tools-terminal");
  await app.press("id:tools-reattach >> text:workspace");
  await app.waitUntil(() => log(app).includes("rail-reattach:term-a"));
  await app.waitFor("id:sidebar-tools-menu", { state: "gone" });
  await app.press("id:rail-tools");
  await app.waitFor("id:sidebar-tools-menu");
  await app.press("id:tools-terminal");
  await app.waitFor("id:tools-terminal-menu");
  expect(app.count("id:tools-reattach")).toBe(1);
  await app.press("id:tools-reattach");
  await app.waitUntil(() => log(app).includes("rail-reattach:term-b"));
  // None left: the level says so, under its new terminal.
  await app.press("id:rail-tools");
  await app.waitFor("id:sidebar-tools-menu");
  await app.press("id:tools-terminal");
  await app.waitFor("id:tools-terminal-none");
  expect(app.count("id:tools-reattach")).toBe(0);
  expect(app.shows("id:tools-terminal-new")).toBe(true);
});

test("without a workbench the tools name pages and a new terminal is the runtime's own", async () => {
  const app = await open();
  await app.press("id:story-no-workbench");
  await app.waitUntil(() => state(app).includes("bench:off"));
  await app.press("id:rail-tools");
  await app.waitFor("id:sidebar-tools-menu");
  expect(app.shows(`id:tools-terminal >> text:${t.terminal.title}`)).toBe(true);
  expect(app.shows(`id:tools-routines >> text:${t.calendar.open}`)).toBe(true);
  // A page reattaches by itself: 终端 opens it, with no level of its own.
  await app.press("id:tools-terminal");
  expect(app.shows("id:tools-terminal-menu")).toBe(false);
  await app.waitFor("id:sidebar-tools-menu", { state: "gone" });
  expect(log(app)).not.toContain("rail-terminal");
});

test("settings press reaches the caller", async () => {
  const app = await open();
  await app.press("id:rail-settings");
  await app.waitUntil(() => log(app).includes("rail-settings"));
  await app.waitUntil(() => state(app).includes("settings:on"));
});

test("rail footer buttons share the rail item hover style (same row-hover wash, transparent border, no hover shadow)", async () => {
  const app = await open();
  const row = rail(seeded.group);
  await app.hover(row);
  const rowHover = app.viewStyle(row);
  expect(rowHover?.backgroundColor).toBeTruthy();

  for (const id of ["id:rail-workspace", "id:rail-tools", "id:rail-settings"]) {
    await app.hover(id);
    const style = app.viewStyle(id);
    expect(style?.backgroundColor).toBe(rowHover?.backgroundColor);
    expect(style?.borderColors ?? null).toEqual(rowHover?.borderColors ?? null);
    expect(style?.boxShadow ?? null).toBeNull();
  }
});

test("unread mail surfaces a badge on the folded rail Tools button, its tooltip, and its flyout Mail row", async () => {
  const app = await open();
  expect(app.shows("id:rail-tools-unread")).toBe(false);

  await app.press("id:story-mail-unread");
  await app.waitFor("id:rail-tools-unread");
  expect(app.shows("id:rail-tools-unread >> text:3")).toBe(true);

  await app.hover("id:rail-tools");
  await app.wait(260);
  expect(app.shows(`id:rail-tip-tools >> text:${t.mail.title} · ${t.sidebar.unread} 3`)).toBe(true);

  await app.press("id:rail-tools");
  await app.waitFor("id:sidebar-tools-menu");
  expect(app.shows("id:tools-mail >> id:tools-mail-unread >> text:3")).toBe(true);
  await app.press("id:tools-mail");
  await app.waitUntil(() => log(app).includes("rail-mail"));
  await app.waitFor("id:sidebar-tools-menu", { state: "gone" });

  await app.press("id:story-mail-unread");
  await app.waitUntil(() => app.shows("id:rail-tools-unread >> text:99+"));
  await app.press("id:story-mail-unread");
  await app.waitFor("id:rail-tools-unread", { state: "gone" });
});
