/** The full session list on the runtime's own conversations: sections, the + menus, projects by directory, pins, rename, the working filter, the archived list, holds and tools. */
import { expect, test } from "nsh/test";
import { FILE_DROP_SESSION_ID } from "@real-bot/protocol";
import { copyFor } from "../src/m/copy";
import { openStory, seeded } from "./fixture";

const t = copyFor("zh");
type App = Awaited<ReturnType<typeof open>>;
const open = async (options: Parameters<typeof openStory>[1] = {}) => {
  const app = await openStory("sidebar-main", { height: 900, ...options });
  await app.waitFor(`id:session-${seeded.writerDirect}`, { timeout: 15_000 });
  return app;
};
const logText = (app: App) => app.texts().find((x) => x.startsWith("log:")) ?? "";
const logged = (app: App, line: string) => logText(app).split(" ").includes(line);
const stateText = (app: App) => app.texts().find((x) => x.startsWith("selected:")) ?? "";
/** The project directory the runtime lists (its real path, not the temp symlink the fixture was given). */
const dirOf = (app: App) => /dirs:(\S+)/.exec(stateText(app))![1]!.split("|")[0]!;
const labelOf = (dir: string) => dir.replace(/[\\/]+$/, "").split(/[\\/]/).pop()!;

/** Makes a project session in the workspace (or a sibling directory when `alt` is true); returns its id. */
async function makeProject(app: App, alt = false): Promise<string> {
  const before = logText(app);
  await app.press(alt ? "id:make-project-2" : "id:make-project");
  await app.waitUntil(() => logText(app) !== before && /made:\w+/.test(logText(app)));
  const id = [...logText(app).matchAll(/made:(\w+)/g)].pop()![1]!;
  await app.waitFor(`id:session-${id}`, { timeout: 10_000 });
  return id;
}
const cleanup = async (app: App) => {
  await app.press("id:drop-made");
  await app.waitUntil(() => logged(app, "dropped"));
};

test("the list heads itself with the mark, the switches and a search; the conversations are in their sections", async () => {
  const app = await open();
  expect(app.shows("id:brand-row")).toBe(true);
  expect(app.shows("id:working-filter")).toBe(true);
  expect(app.shows("id:focus-toggle")).toBe(true);
  expect(app.shows(`id:search-trigger >> text:${t.sidebar.searchShort}`)).toBe(true);
  expect(app.shows(`text:${t.sidebar.botsTab}`)).toBe(true);
  expect(app.shows(`text:${t.project.section}`)).toBe(true);
  expect(app.shows(`id:session-${seeded.writerDirect} >> text:Writer`)).toBe(true);
  expect(app.shows(`id:session-${seeded.group} >> text:周报小组`)).toBe(true);
  // A wide window has the footer, no floating create button and no phone's tools beside the search.
  expect(app.shows("id:sidebar-foot")).toBe(true);
  expect(app.shows("id:create-fab")).toBe(false);
  await app.press("id:search-trigger");
  await app.waitUntil(() => logged(app, "search"));
});

test("a press selects a conversation, a right-click asks for its menu, a row pulled away is handed on for dragging", async () => {
  const app = await open();
  await app.press(`id:session-${seeded.writerDirect}`);
  await app.waitUntil(() => stateText(app).includes(`selected:${seeded.writerDirect}`));
  await app.rightClick(`id:session-${seeded.group}`);
  await app.waitUntil(() => logged(app, "menu:group"));
  // A press that stays put is a press, not a drag.
  expect(logText(app).includes("drag:")).toBe(false);
  await app.drag(`id:session-${seeded.group}`, { x: 120, y: 0 });
  await app.waitUntil(() => logged(app, "drag:group") && logged(app, "drag-end:group"));
  await app.press("id:toggle-drag");
  const before = logText(app);
  await app.drag(`id:session-${seeded.writerDirect}`, { x: 120, y: 0 });
  await app.wait(200);
  expect(logText(app)).toBe(before);
});

test("the Bots section's + offers a Bot or a group", async () => {
  const app = await open();
  await app.press("id:bot-add");
  await app.waitFor("id:bot-add-menu");
  await app.press("id:bot-add-group");
  await app.waitUntil(() => logged(app, "create-group"));
  await app.waitFor("id:bot-add-menu", { state: "gone" });
  await app.press("id:bot-add");
  await app.press("id:bot-add-bot");
  await app.waitUntil(() => logged(app, "create-bot"));
});

test("a project directory is one row with its sessions under it: fold, unfold, its + and its right-click menu", async () => {
  const app = await open();
  try {
    const id = await makeProject(app);
    const dir = dirOf(app);
    const dirHead = `id:project-dir-head:${dir}`;
    await app.waitFor(dirHead);
    expect(app.shows(`${dirHead} >> text:${labelOf(dir)}`)).toBe(true);
    expect(app.shows(`id:session-${id}`)).toBe(true);
    await app.press(dirHead);
    await app.waitFor(`id:session-${id}`, { state: "gone" });
    await app.press(dirHead);
    await app.waitFor(`id:session-${id}`);
    // The directory's + floats on hover: the same agents right there, the directory itself and a terminal.
    expect(app.shows(`id:project-dir-add:${dir}`)).toBe(false);
    await app.hover(dirHead);
    await app.waitFor(`id:project-dir-add:${dir}`);
    await app.press(`id:project-dir-add:${dir}`);
    await app.waitFor("id:project-add-menu");
    expect(app.shows("id:project-add-open-dir")).toBe(true);
    expect(app.shows("id:project-add-open-terminal")).toBe(true);
    expect(app.shows("id:project-add-import")).toBe(false);
    await app.press("id:project-add-open-dir");
    await app.waitUntil(() => logged(app, `dir:${dir}`));
    await app.waitFor("id:project-add-menu", { state: "gone" });
    // The same menu where the pointer was.
    await app.rightClick(dirHead);
    await app.waitFor("id:project-add-menu");
    await app.press("id:project-add-open-dir");
    await app.waitFor("id:project-add-menu", { state: "gone" });
    // The section's + offers carrying a terminal session on, which a directory's does not.
    await app.press("id:project-add");
    await app.waitFor("id:project-add-menu");
    expect(app.shows("id:project-add-import")).toBe(true);
    expect(app.shows("id:project-add-open-dir")).toBe(false);
    await app.keyboard.press("escape");
    await app.waitFor("id:project-add-menu", { state: "gone" });
    // Non-repo directory shows no inline git badge; once a git summary is present it shows
    // branch/ahead/dirty and clicking it opens Git directly without folding the directory.
    const gitBadge = `id:project-dir-git:${dir}`;
    expect(app.shows(gitBadge)).toBe(false);
    await app.press("id:seed-git");
    await app.waitFor(gitBadge);
    expect(app.shows(`${gitBadge} >> text:main`)).toBe(true);
    expect(app.shows(`${gitBadge} >> text:⇡6`)).toBe(true);
    expect(app.shows(`${gitBadge} >> text:+2`)).toBe(true);
    expect(app.shows(`${gitBadge} >> text:*1`)).toBe(true);
    expect(app.shows(`${gitBadge} >> id:project-dir-git-staged`)).toBe(true);
    await app.press(gitBadge);
    await app.waitUntil(() => logged(app, `git:${dir}:changes`));
    expect(app.shows(`id:session-${id}`)).toBe(true);
    // Hovering the directory floats the pill carrying both git status (including staged) and +.
    await app.hover(dirHead);
    await app.waitFor(`id:project-dir-actions:${dir}`);
    expect(app.shows(`id:project-dir-actions:${dir} >> ${gitBadge}`)).toBe(true);
    expect(app.shows(`id:project-dir-actions:${dir} >> ${gitBadge} >> text:+2`)).toBe(true);
    expect(app.shows(`id:project-dir-actions:${dir} >> id:project-dir-add:${dir}`)).toBe(true);
    // Staged-only repo shows +N without a redundant *N dirty badge.
    await app.press("id:seed-git-staged-only");
    await app.waitFor(`${gitBadge} >> id:project-dir-git-dirty`, { state: "gone" });
    expect(app.shows(`${gitBadge} >> text:+2`)).toBe(true);
    // Multi-repo parent folder opens the repo/worktree picker instead.
    await app.press("id:seed-git-multi");
    await app.waitFor(`${gitBadge} >> text:${t.git.reposCount(2)}`);
    await app.press(gitBadge);
    await app.waitUntil(() => logged(app, `git:${dir}:picker`));
  } finally {
    await cleanup(app);
  }
});

test("a pinned project session moves to the band and leaves its directory; renaming it stands it under the directory again as a name field", async () => {
  const app = await open();
  try {
    const id = await makeProject(app);
    await app.press("id:pin-project");
    await app.waitFor(`id:pinned-${id}`);
    await app.waitFor(`id:session-${id}`, { state: "gone" });
    await app.press("id:rename-project");
    await app.waitFor("id:project-rename-field");
    await app.type("id:project-rename-field", "新名字");
    await app.submit("id:project-rename-field");
    await app.waitFor("id:project-rename-field", { state: "gone" });
    await app.waitUntil(() => logged(app, "rename:新名字"));
  } finally {
    await cleanup(app);
  }
});

test("a project session's name field: Escape leaves the name as it was", async () => {
  const app = await open();
  try {
    const id = await makeProject(app);
    await app.press("id:rename-project");
    await app.waitFor("id:project-rename-field");
    await app.type("id:project-rename-field", "不保存");
    await app.keyboard.press("escape");
    await app.waitFor("id:project-rename-field", { state: "gone" });
    await app.waitUntil(() => logged(app, "rename:none"));
    expect(app.shows(`id:session-${id}`)).toBe(true);
  } finally {
    await cleanup(app);
  }
});

test("the working filter lists what a Bot works in and drops the rest; and keeps what is unread", async () => {
  const app = await open();
  try {
    await app.press("id:toggle-work");
    await app.press("id:working-filter");
    await app.waitUntil(() => app.shows(`id:session-${seeded.group}`));
    expect(app.shows(`id:session-${seeded.group} >> text:${t.sidebar.statusRunning}`)).toBe(true);
    // Once its turn ends it leaves; Writer's direct stays, it has something unread, and the project section goes.
    expect(app.shows(`text:${t.project.section}`)).toBe(false);
    await app.press("id:toggle-work");
    await app.waitFor(`id:session-${seeded.group}`, { state: "gone" });
    expect(app.shows(`id:session-${seeded.writerDirect}`)).toBe(true);
    await app.press("id:working-filter");
    await app.waitFor(`id:session-${seeded.group}`);
  } finally {
    await app.press("id:toggle-work").catch(() => {});
  }
});

test("the archived list is part of the list on a wide window, with its own heading and a way back", async () => {
  const app = await open();
  try {
    await app.press("id:make-group");
    await app.waitUntil(() => /made:\w+/.test(logText(app)));
    await app.press("id:archive-made");
    await app.waitUntil(() => logged(app, "archived"));
    await app.press("id:show-archived");
    await app.waitFor("id:archived-ghead");
    expect(app.shows(`id:archived-ghead >> text:${t.sidebar.archivedSessions}`)).toBe(true);
    expect(app.shows("id:working-filter")).toBe(false);
    expect(app.shows(`id:session-${seeded.group}`)).toBe(false);
    await app.press("id:back-to-sessions");
    await app.waitFor("id:archived-ghead", { state: "gone" });
    await app.waitFor(`id:session-${seeded.group}`);
  } finally {
    await cleanup(app);
  }
});

test("a stop waiting to be lifted is a bar above the list", async () => {
  const app = await open();
  expect(app.shows("id:holds-bar")).toBe(false);
  await app.press("id:toggle-hold");
  await app.waitFor("id:holds-bar");
  expect(app.shows("id:hold-lift-hold-main")).toBe(true);
  await app.press("id:toggle-hold");
  await app.waitFor("id:holds-bar", { state: "gone" });
});

test("the collapse button is there only when the list can be put away", async () => {
  const app = await open();
  expect(app.shows("id:side-collapse")).toBe(true);
  await app.press("id:side-collapse");
  await app.waitUntil(() => logged(app, "collapse"));
  await app.press("id:toggle-collapse");
  await app.waitFor("id:side-collapse", { state: "gone" });
});

test("the footer's tools menu opens, and Roles replaces the list with its page", async () => {
  const app = await open();
  await app.press("id:tools-toggle");
  await app.waitFor("id:sidebar-tools-menu");
  expect(stateText(app)).toContain("tools:on");
  await app.press("id:tools-roles");
  await app.waitUntil(() => stateText(app).includes("page:roles"));
  await app.waitFor("id:search-trigger", { state: "gone" });
  await app.press("id:foot-settings");
  await app.waitUntil(() => logged(app, "settings"));
});

test("the footer's workspace, file drop and the focus switch act", async () => {
  const app = await open();
  await app.press("id:foot-workspace");
  await app.waitUntil(() => logged(app, "workspace"));
  expect(app.shows("id:foot-file-drop")).toBe(true);
  await app.press("id:foot-file-drop");
  await app.waitUntil(() => stateText(app).includes(`selected:${FILE_DROP_SESSION_ID}`));
  await app.press("id:focus-toggle");
  await app.press("id:focus-toggle");
});

test("footer buttons share the list row hover style (same row-hover wash, transparent border, no hover shadow)", async () => {
  const app = await open();
  const row = `id:session-${seeded.group}`;
  await app.hover(row);
  const rowHover = app.viewStyle(row);
  expect(rowHover?.backgroundColor).toBeTruthy();

  for (const id of ["id:foot-workspace", "id:foot-file-drop", "id:tools-toggle", "id:foot-settings"]) {
    await app.hover(id);
    const style = app.viewStyle(id);
    expect(style?.backgroundColor).toBe(rowHover?.backgroundColor);
    expect(style?.borderColors ?? null).toEqual(rowHover?.borderColors ?? null);
    expect(style?.boxShadow ?? null).toBeNull();
  }
});

test("live strip mirrors working sessions without moving them, collapses cleanly, and top-level sections fold and unfold", async () => {
  const app = await open();
  try {
    expect(app.shows("id:live-strip")).toBe(false);
    await app.press("id:toggle-work");
    await app.waitFor(`id:live-${seeded.group}`);
    expect(app.shows(`id:live-${seeded.group} >> text:周报小组`)).toBe(true);
    expect(app.shows("id:live-strip-count")).toBe(true);
    // Collapsing the live strip hides its rows while keeping the header & count, and persists.
    await app.press("id:live-strip-toggle");
    await app.waitFor(`id:live-${seeded.group}`, { state: "gone" });
    expect(app.shows("id:live-strip")).toBe(true);
    expect(app.shows("id:live-strip-count")).toBe(true);
    expect(app.storage()["real-bot-sidebar-folded-sections"]).toContain("live");
    await app.press("id:live-strip-toggle");
    await app.waitFor(`id:live-${seeded.group}`);
    await app.press(`id:live-${seeded.group}`);
    await app.waitUntil(() => stateText(app).includes(`selected:${seeded.group}`));
    // Folding Bots hides its rows, shows the live indicator on the heading, and disables the section resizer.
    await app.press("id:section-toggle:bots");
    await app.waitFor(`id:session-${seeded.group}`, { state: "gone" });
    expect(app.shows("id:section-live:bots")).toBe(true);
    expect(app.shows("id:sidebar-sections-resizer")).toBe(false);
    await app.press("id:section-toggle:bots");
    await app.waitFor(`id:session-${seeded.group}`);
    await app.waitFor("id:sidebar-sections-resizer");
    await app.press("id:toggle-work");
    await app.waitFor("id:live-strip", { state: "gone" });
  } finally {
    if (app.shows("id:live-strip")) await app.press("id:toggle-work").catch(() => {});
  }
});

test("Bots and Projects sections drag-resize their ratio, persist it, and scroll independently within their own panes", async () => {
  const SPLIT_KEY = "real-bot-sidebar-section-split";
  const app = await open({ height: 640 });
  try {
    await app.waitFor("id:sidebar-sections-resizer");

    // Drag down -> Bots pane grows and ratio persists > 0.55.
    await app.drag("id:sidebar-sections-resizer", { y: 100 });
    const grownRatio = Number(app.storage()[SPLIT_KEY]);
    expect(grownRatio).toBeGreaterThan(0.55);

    // Drag up -> Bots pane shrinks and ratio persists < 0.45.
    await app.drag("id:sidebar-sections-resizer", { y: -200 });
    const shrunkRatio = Number(app.storage()[SPLIT_KEY]);
    expect(shrunkRatio).toBeLessThan(0.45);

    // Extreme drag down clamps within the upper bound (never starves Projects).
    await app.drag("id:sidebar-sections-resizer", { y: 800 });
    const maxRatio = Number(app.storage()[SPLIT_KEY]);
    expect(maxRatio).toBeGreaterThan(0.75);
    expect(maxRatio).toBeLessThanOrEqual(0.88);
    expect(app.shows("id:ghead:projects")).toBe(true);

    // Extreme drag up clamps within the lower bound (never starves Bots).
    await app.drag("id:sidebar-sections-resizer", { y: -800 });
    const minRatio = Number(app.storage()[SPLIT_KEY]);
    expect(minRatio).toBeGreaterThanOrEqual(0.12);
    expect(minRatio).toBeLessThan(0.3);
    expect(app.shows("id:ghead:bots")).toBe(true);

    // Folding Projects hides the resizer and lets Bots expand; unfolding restores it.
    await app.press("id:section-toggle:projects");
    await app.waitFor("id:sidebar-sections-resizer", { state: "gone" });
    await app.press("id:section-toggle:projects");
    await app.waitFor("id:sidebar-sections-resizer");

    // Reopening restores the persisted ratio (a small drag starts from 0.30, not 0.50).
    const reopened = await open({ height: 640, storage: { [SPLIT_KEY]: "0.3000" } });
    try {
      await reopened.waitFor("id:sidebar-sections-resizer");
      await reopened.drag("id:sidebar-sections-resizer", { y: 20 });
      const shifted = Number(reopened.storage()[SPLIT_KEY]);
      expect(shifted).toBeGreaterThan(0.31);
      expect(shifted).toBeLessThan(0.42);

      // Overflowing Bots scrolls within bots-session-list without moving Projects;
      // shrinking Projects and overflowing it scrolls within projects-session-list without moving Bots.
      const projectIds: string[] = [];
      for (let i = 0; i < 6; i++) projectIds.push(await makeProject(reopened));
      for (let i = 0; i < 8; i++) {
        const before = logText(reopened);
        await reopened.press("id:make-group");
        await reopened.waitUntil(() => logText(reopened) !== before && /made:\w+/.test(logText(reopened)));
      }
      await reopened.scroll("id:bots-session-list", 240);
      await reopened.wait(100);
      expect(reopened.shows("id:ghead:bots")).toBe(true);
      expect(reopened.shows("id:ghead:projects")).toBe(true);
      expect(reopened.shows(`id:session-${projectIds[projectIds.length - 1]}`)).toBe(true);

      // Drag the splitter down so Projects has a compact height and overflows its own pane.
      await reopened.drag("id:sidebar-sections-resizer", { y: 200 });
      await reopened.scroll("id:projects-session-list", 80);
      await reopened.wait(100);
      expect(reopened.shows("id:ghead:bots")).toBe(true);
      expect(reopened.shows("id:ghead:projects")).toBe(true);
    } finally {
      await cleanup(reopened);
    }
  } finally {
    await cleanup(app);
  }
});

test("Bot rows, project directories and project sessions can be drag-reordered inside the sidebar", async () => {
  const app = await open();
  try {
    await app.press("id:reset-order");
    await app.waitUntil(() => stateText(app).includes("orderBots:-"));

    // 1. Reorder Bot rows: drag the first Bot row ("周报小组") below the second ("Writer").
    const textsBefore = app.texts();
    const idxGroupBefore = textsBefore.indexOf("周报小组");
    const idxWriterBefore = textsBefore.indexOf("Writer");
    expect(idxGroupBefore).toBeGreaterThan(-1);
    expect(idxWriterBefore).toBeGreaterThan(-1);
    const firstBot = idxGroupBefore < idxWriterBefore ? seeded.group : seeded.writerDirect;
    const firstLabel = idxGroupBefore < idxWriterBefore ? "周报小组" : "Writer";
    const secondLabel = firstLabel === "周报小组" ? "Writer" : "周报小组";

    await app.dragAndHold(`id:session-${firstBot}`, { x: 0, y: 72 });
    await app.waitFor("id:sidebar-drag-ghost");
    await app.waitFor("id:sidebar-drop-line");
    expect(Math.abs((app.viewStyle(`id:session-${firstBot}`)?.opacity ?? 1) - 0.45)).toBeLessThan(0.02);
    await app.drop();
    await app.waitFor("id:sidebar-drag-ghost", { state: "gone" });
    await app.waitFor("id:sidebar-drop-line", { state: "gone" });
    await app.waitUntil(() => {
      const texts = app.texts();
      return texts.indexOf(secondLabel) < texts.indexOf(firstLabel);
    });
    expect(app.storage()["real-bot-sidebar-order"]).toBeTruthy();

    // 2. Escape cancels an in-progress reorder without changing order.
    const orderAfterBot = stateText(app);
    const secondBot = firstBot === seeded.group ? seeded.writerDirect : seeded.group;
    await app.dragAndHold(`id:session-${secondBot}`, { x: 0, y: 72 });
    await app.waitFor("id:sidebar-drop-line");
    await app.keyboard.press("escape");
    await app.waitFor("id:sidebar-drop-line", { state: "gone" });
    await app.drop();
    expect(stateText(app)).toBe(orderAfterBot);

    // 3. Reorder project sessions within a directory.
    const p1 = await makeProject(app, false);
    const p2 = await makeProject(app, false);
    const dir = dirOf(app);
    // p2 is newer so it starts above p1; drag p2 down past p1.
    await app.drag(`id:session-${p2}`, { x: 0, y: 48 });
    await app.waitUntil(() => stateText(app).includes(`orderProj:${dir}=${p1},${p2}`));

    // 4. Reorder project directories.
    const pAlt = await makeProject(app, true);
    await app.waitFor(`id:session-${pAlt}`);
    const dirs = /dirs:(\S+)/.exec(stateText(app))![1]!.split("|");
    expect(dirs.length).toBe(2);
    const d0 = dirs[0]!;
    const d1 = dirs[1]!;
    const l0 = labelOf(d0);
    const l1 = labelOf(d1);
    const dirTextsBefore = app.texts();
    const topDir = dirTextsBefore.indexOf(l0) < dirTextsBefore.indexOf(l1) ? d0 : d1;
    const botDir = topDir === d0 ? d1 : d0;
    const topLabel = labelOf(topDir);
    const botLabel = labelOf(botDir);
    // Drag top directory past the bottom directory's block.
    await app.drag(`id:project-dir-head:${topDir}`, { x: 0, y: 120 });
    await app.waitUntil(() => {
      const texts = app.texts();
      return texts.indexOf(botLabel) < texts.indexOf(topLabel);
    });
    expect(stateText(app)).toContain(`orderDirs:${botDir}|${topDir}`);
    // Dragging the directory must not have collapsed it.
    expect(app.shows(`id:session-${pAlt}`)).toBe(true);
  } finally {
    await app.press("id:reset-order").catch(() => {});
    await cleanup(app);
  }
});

test("in-progress sessions with unread output show unread badges in live strip, project rows, and folded headers", async () => {
  const app = await open();
  try {
    const p1 = await makeProject(app, false);
    const dir = dirOf(app);
    await app.press("id:toggle-work");
    await app.press("id:toggle-unread");
    await app.waitFor(`id:live-${seeded.group} >> id:unread-dot`);

    // Live strip shows unread counts on both bot and project rows alongside their live status.
    expect(app.shows(`id:live-${seeded.group} >> id:unread-dot >> text:3`)).toBe(true);
    expect(app.shows(`id:live-${p1} >> id:unread-dot >> text:2`)).toBe(true);

    // Desktop project row keeps its unread badge visible while its run is live.
    expect(app.shows(`id:session-${p1} >> id:row-status`)).toBe(true);
    expect(app.shows(`id:session-${p1} >> id:unread-dot >> text:2`)).toBe(true);

    // Collapsing the live strip surfaces total unread on its header.
    await app.press("id:live-strip-toggle");
    await app.waitFor("id:live-strip-unread");
    expect(app.shows("id:live-strip-unread >> text:5")).toBe(true);
    await app.press("id:live-strip-toggle");
    await app.waitFor(`id:live-${seeded.group}`);

    // Folding a project directory surfaces unread alongside the live dot.
    await app.press(`id:project-dir-head:${dir}`);
    await app.waitFor(`id:session-${p1}`, { state: "gone" });
    expect(app.shows("id:project-dir-live")).toBe(true);
    expect(app.shows("id:project-dir-unread >> text:2")).toBe(true);
    await app.press(`id:project-dir-head:${dir}`);
    await app.waitFor(`id:session-${p1}`);

    // Folding top-level sections surfaces unread counts alongside live dots (group 3 + seeded writerDirect 1 = 4).
    await app.press("id:section-toggle:bots");
    await app.waitFor("id:section-unread:bots");
    expect(app.shows("id:section-unread:bots >> text:4")).toBe(true);
    await app.press("id:section-toggle:bots");
    await app.waitFor(`id:session-${seeded.group}`);

    await app.press("id:section-toggle:projects");
    await app.waitFor("id:section-unread:projects");
    expect(app.shows("id:section-unread:projects >> text:2")).toBe(true);
    await app.press("id:section-toggle:projects");
    await app.waitFor(`id:session-${p1}`);
  } finally {
    await app.press("id:toggle-unread").catch(() => {});
    await app.press("id:toggle-work").catch(() => {});
    await cleanup(app);
  }
});
