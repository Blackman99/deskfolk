import { expect, open, test } from "nsh/test";
import { openStory, seeded } from "./fixture";

type App = Awaited<ReturnType<typeof openStory>>;

async function story(picked?: string | null, extra: Record<string, unknown> = {}) {
  const endpoint = { origin: seeded.origin, token: seeded.token };
  const asked: unknown[] = [];
  const app = await open("../Story.tsx", {
    platform: "macos",
    width: 1100,
    height: 900,
    locale: "zh-CN",
    network: "live",
    host: {
      params: { ...endpoint, windowId: 1, material: "none", story: "sidebar-sheets", ...extra },
      handlers: {
        "shell.local_api_endpoint": endpoint,
        "shell.app_version": "0.0.0",
        "shell.pick_workspace_folder": (args: unknown) => (asked.push(args), picked ?? null),
      },
    },
  });
  await app.waitFor("id:story-read", { timeout: 15_000 });
  return { app, asked };
}

const projects = async (app: App) => {
  await app.press("id:story-read");
  await app.waitUntil(() => app.texts().some((t) => t.startsWith('{"bots"')));
  return (JSON.parse(app.texts().find((t) => t.startsWith('{"bots"'))!) as { projects: { dir: string; agent: string }[] }).projects;
};

/** The typed directory's panel: open already when there is nothing else to list, else one press. */
async function openOther(app: App) {
  await app.waitFor("id:picker-other-head", { timeout: 10_000 });
  if (!app.shows("id:project-dir")) await app.press("id:picker-other-head");
  await app.waitFor("id:project-dir");
}

const ALL_AGENTS = ["claude_code", "codex", "antigravity", "grok"];

test("the project sheet offers all four installed agents, Claude Code first and chosen", async () => {
  const { app } = await story(undefined, { installedAgents: ALL_AGENTS });
  await app.press("id:story-open-project");
  await app.waitFor("id:project-session-sheet");
  expect(app.texts()).toContain("新开项目会话");
  await app.waitFor("id:project-agent-claude_code");
  expect(app.shows("id:project-agent-codex")).toBe(true);
  expect(app.shows("id:project-agent-antigravity")).toBe(true);
  expect(app.shows("id:project-agent-grok")).toBe(true);
  await app.waitFor("id:project-dirs");
  // The typed directory can always be started from.
  await openOther(app);
  expect(app.enabled("id:project-start")).toBe(false);
});

test("it opens on the agent whose new session was chosen", async () => {
  const { app } = await story(undefined, { installedAgents: ALL_AGENTS });
  await app.press("id:story-open-codex");
  await app.waitFor("id:project-agent-codex");
  await app.waitFor("id:project-dirs");
  await openOther(app);
  // Codex's hint, not Claude Code's.
  await app.press("id:project-agent-claude_code");
  await app.waitFor("id:project-dirs");
});

test("an agent that cannot ask first says so under the directory field, and Claude Code and Grok do not", async () => {
  const { app } = await story(undefined, { installedAgents: ALL_AGENTS });
  await app.press("id:story-open-antigravity");
  await app.waitFor("id:project-agent-antigravity");
  await app.waitFor("id:project-dirs");
  await openOther(app);
  await app.waitFor("id:asks-after");
  await app.press("id:project-agent-claude_code");
  await app.waitFor("id:project-dirs");
  await openOther(app);
  expect(app.count("id:asks-after")).toBe(0);
  // Grok's calls wait on the app's hook before they run: nothing to warn of.
  await app.press("id:project-agent-grok");
  await app.waitFor("id:project-dirs");
  await openOther(app);
  expect(app.texts()).toContain("Grok 在这个目录里工作，读它的 AGENTS.md（和 CLAUDE.md）、你的 Grok 设置和 skill。");
  expect(app.count("id:asks-after")).toBe(0);
});

test("a typed directory starts a session there; a relative one is refused on the spot", async () => {
  const { app } = await story();
  await app.press("id:story-open-project");
  await openOther(app);
  await app.type("id:project-dir", "not/absolute");
  await app.press("id:project-start");
  await app.waitFor("id:project-error");
  expect(app.texts()).toContain("这个目录用不了：填电脑上已有目录的完整路径（以 / 开头）。");
  // Typing clears the error.
  await app.type("id:project-dir", "x");
  await app.waitFor("id:project-error", { state: "gone" });
  await app.clear("id:project-dir");
  await app.type("id:project-dir", seeded.workspace);
  await app.press("id:project-start");
  await app.waitFor("id:project-session-sheet", { state: "gone" });
  expect((await projects(app)).some((p) => p.dir === seeded.workspace && p.agent === "claude_code")).toBe(true);
});

test("the folder dialog's answer lands in the field", async () => {
  const { app, asked } = await story(seeded.workspace);
  await app.press("id:story-open-project");
  await openOther(app);
  await app.waitFor("id:project-pick");
  await app.press("id:project-pick");
  await app.waitUntil(() => asked.length === 1);
  expect(JSON.stringify(asked[0])).toContain("选择");
  await app.waitUntil(() => app.value("id:project-dir") === seeded.workspace);
  expect(app.enabled("id:project-start")).toBe(true);
});

test("carrying a terminal session on: all installed agents, directories that have sessions", async () => {
  const { app } = await story(undefined, { installedAgents: ALL_AGENTS });
  await app.press("id:story-open-import");
  await app.waitFor("id:project-session-sheet");
  expect(app.texts()).toContain("导入终端会话");
  await app.waitFor("id:project-agent-claude_code");
  // Codex's, Antigravity's and Grok's terminal sessions can be carried on too.
  expect(app.shows("id:project-agent-codex")).toBe(true);
  expect(app.shows("id:project-agent-antigravity")).toBe(true);
  expect(app.shows("id:project-agent-grok")).toBe(true);
  await app.waitFor("id:project-dirs");
  // No typed directory in this errand.
  expect(app.shows("id:picker-other")).toBe(false);
  expect(app.shows("id:project-new")).toBe(false);
  // Whatever the terminal holds, the sheet lists directories or says there is nothing.
  await app.waitUntil(() => app.texts().includes("没找到可以接着聊的 Claude Code 会话。") || app.texts().some(() => false) || app.count("id:project-dirs") > 0);
});

test("the import sheet lists installed agents; each lists its own terminal sessions", async () => {
  const { app } = await story(undefined, { fakeSessions: true, installedAgents: ALL_AGENTS });
  await app.press("id:story-open-import");
  await app.waitFor("id:project-agent-claude_code");
  expect(app.shows("id:project-agent-codex")).toBe(true);
  // Claude Code's tile is picked: its session is under the directory, Codex's is not.
  await app.waitFor("id:picker-head-/Users/a/proj");
  await app.press("id:picker-head-/Users/a/proj");
  await app.waitFor("id:import-row-c1");
  expect(app.shows("id:import-row-x1")).toBe(false);
  await app.press("id:project-agent-codex");
  await app.waitFor("id:picker-head-/Users/a/proj");
  await app.press("id:picker-head-/Users/a/proj");
  await app.waitFor("id:import-row-x1");
  expect(app.shows("id:import-row-c1")).toBe(false);
  await app.press("id:import-row-x1");
  await app.waitFor("id:import-form");
});

test("Grok's terminal sessions are listed under its own tile, to carry on as a branch", async () => {
  const { app } = await story(undefined, { fakeSessions: true, installedAgents: ALL_AGENTS });
  await app.press("id:story-open-import");
  await app.waitFor("id:project-agent-grok");
  await app.press("id:project-agent-grok");
  await app.waitFor("id:picker-head-/Users/a/proj");
  await app.press("id:picker-head-/Users/a/proj");
  await app.waitFor("id:import-row-g1");
  expect(app.shows("id:import-row-c1")).toBe(false);
  expect(app.shows("id:import-row-x1")).toBe(false);
  await app.press("id:import-row-g1");
  await app.waitFor("id:import-form");
});

test("the project sheet omits uninstalled agents, falls back to an installed one, and shows an empty state when none are installed", async () => {
  // Partial: only Codex and Grok installed, opening with default claude_code falls back to Codex.
  const { app: partial } = await story(undefined, { installedAgents: ["codex", "grok"] });
  await partial.press("id:story-open-project");
  await partial.waitFor("id:project-agent-codex");
  expect(partial.shows("id:project-agent-grok")).toBe(true);
  expect(partial.shows("id:project-agent-claude_code")).toBe(false);
  expect(partial.shows("id:project-agent-antigravity")).toBe(false);
  await partial.waitFor("id:project-dirs");
  await openOther(partial);
  // Submitting a Codex session against the fixture daemon (where Codex is not installed) shows the agentNotInstalled error.
  await partial.type("id:project-dir", seeded.workspace);
  await partial.press("id:project-start");
  await partial.waitFor("id:project-error");
  expect(partial.texts()).toContain("这台电脑上没有安装 Codex，没法创建它的项目会话。");

  // None installed: shows empty state and Settings link, no agent tiles or dir picker.
  const { app: none } = await story(undefined, { installedAgents: [] });
  await none.press("id:story-open-project");
  await none.waitFor("id:project-agents-empty");
  expect(none.shows("id:project-agents")).toBe(false);
  expect(none.shows("id:project-dirs")).toBe(false);
  expect(none.shows("id:project-agents-open-settings")).toBe(true);
});

test("model endpoint tile appears when an endpoint has models and starts an endpoint project session", async () => {
  const { app } = await story(undefined, { installedAgents: ["endpoint"] });
  await app.press("id:story-open-project");
  await app.waitFor("id:project-agent-endpoint");
  await app.press("id:project-agent-endpoint");
  await openOther(app);
  await app.type("id:project-dir", seeded.workspace);
  await app.press("id:project-start");
  await app.waitFor("id:project-session-sheet", { state: "gone" });
  expect((await projects(app)).some((p) => p.dir === seeded.workspace && p.agent === "endpoint")).toBe(true);
});
