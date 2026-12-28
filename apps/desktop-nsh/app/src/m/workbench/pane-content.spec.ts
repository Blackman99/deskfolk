import { expect, test } from "bun:test";
import {
  PANE_KINDS,
  contentFromOverlay,
  contentOfTab,
  contentSessionId,
  contentToParams,
  contentsEqual,
  overlayFromContent,
  tabFor,
  type PaneContent,
} from "./pane-content.ts";
import { overlayFromFlags, overlaysEqual, type UrlOverlay } from "../session-url.ts";

const samples: PaneContent[] = [
  { kind: "chat", sessionId: "s1" },
  { kind: "chat", sessionId: "s1", side: { kind: "settings", botId: null } },
  { kind: "chat", sessionId: "s1", side: { kind: "settings", botId: "bot-1" } },
  { kind: "preview", sessionId: "s1", relpath: "work/a.md", attachmentId: null },
  { kind: "preview", sessionId: null, relpath: null, attachmentId: "att-1" },
  { kind: "preview", sessionId: "proj-1", relpath: "/work/app/src/a.ts", attachmentId: null, projectDir: "/work/app" },
  { kind: "trace", sessionId: "s1", taskId: null },
  { kind: "trace", sessionId: "s1", taskId: "task-1" },
  {
    kind: "trace",
    sessionId: "s1",
    taskId: "task-1",
    focus: { messageId: "m1", turnId: "turn-1" },
    focusNonce: 2,
  },
  { kind: "trace", sessionId: "s1", taskId: "task-1", view: "board" },
  { kind: "trace", sessionId: "s1", taskId: null, line: "m-9" },
  { kind: "roles" },
  { kind: "map", sessionId: "proj-1" },
  { kind: "map", sessionId: "g-1", taskId: "task-1" },
  { kind: "git", sessionId: "proj-1", projectDir: "/work/app" },
  { kind: "git", sessionId: "proj-1", projectDir: "/work/app", view: "github", repo: ".", worktree: "/work/app/.wt/feat" },
  { kind: "git", sessionId: "proj-1", projectDir: "/work/app", pickerNonce: 7 },
  { kind: "trace", sessionId: "s1", taskId: "task-1", view: "board", ticket: "t-3", column: "review", askNonce: 5 },
  { kind: "trace", sessionId: "s1", taskId: "task-1", view: "spec", ticket: "t-3", askNonce: 6 },
  { kind: "terminal", terminalId: "term-1", cwd: "/work/real-bot" },
  { kind: "terminal", terminalId: null },
  { kind: "workspace", selected: "work/a.md" },
  { kind: "workspace", selected: null },
  { kind: "routines" },
  { kind: "spend" },
  { kind: "usage" },
  { kind: "web", url: "" },
  { kind: "web", url: "https://example.com/docs" },
  { kind: "web", url: "https://example.com/docs", title: "Example Docs" },
  { kind: "filedrop", sessionId: "filedrop" },
  { kind: "livepage", sessionId: "s1", path: "reports/audit.page.json" },
  { kind: "livepage", sessionId: null, path: "/work/app/staging.page.json" },
  { kind: "mail", view: "unified:inbox" },
  { kind: "mail", accountId: "acc-1", view: "unified:vip", threadId: "thr_abc" },
  { kind: "mail-compose", draftId: "draft-1" },
];

test("every kind round trips through a tab", () => {
  for (const content of samples) {
    const back = contentOfTab(tabFor(content, "t1"));
    expect(back).not.toBeNull();
    expect(contentsEqual(back!, content)).toBe(true);
  }
});

test("parameters are strings only, so a layout survives storage", () => {
  for (const content of samples) {
    for (const value of Object.values(contentToParams(content))) {
      expect(typeof value).toBe("string");
    }
  }
});

test("a kind this build does not know reads as nothing rather than a blank pane", () => {
  expect(contentOfTab({ id: "t1", kind: "from-the-future", params: {} })).toBeNull();
  // And a known kind missing what it needs is equally not drawable.
  expect(contentOfTab({ id: "t1", kind: "chat", params: {} })).toBeNull();
  expect(contentOfTab({ id: "t1", kind: "trace", params: {} })).toBeNull();
  expect(contentOfTab({ id: "t1", kind: "web", params: {} })).toEqual({ kind: "web", url: "" });
  expect(contentOfTab({ id: "t1", kind: "web", params: { url: "javascript:alert(1)" } })).toBeNull();
});

test("settings are a conversation's sidebar and the model-choice log is no pane at all", () => {
  // A layout saved when they were tabs names kinds this build no longer draws; healing drops them.
  expect(contentOfTab({ id: "t1", kind: "session-settings", params: { sessionId: "s1" } })).toBeNull();
  expect(contentOfTab({ id: "t1", kind: "route-log", params: { sessionId: "s1" } })).toBeNull();
  expect(PANE_KINDS).not.toContain("session-settings" as never);
  expect(PANE_KINDS).not.toContain("route-log" as never);
  // A side this build does not know — the log's, say — is nothing open, not a broken sidebar.
  for (const side of ["route-log", "from-the-future"]) {
    expect(contentOfTab({ id: "t1", kind: "chat", params: { sessionId: "s1", side } })).toEqual({
      kind: "chat",
      sessionId: "s1",
      side: null,
    });
  }
});

test("the kind list covers every case the union has", () => {
  const kinds = new Set(samples.map((content) => content.kind));
  expect([...kinds].sort()).toEqual([...PANE_KINDS].sort());
});

test("a pane says which conversation it belongs to, so closing it can release the history", () => {
  expect(contentSessionId({ kind: "chat", sessionId: "s1" })).toBe("s1");
  expect(contentSessionId({ kind: "chat", sessionId: "s1", side: { kind: "settings", botId: null } })).toBe("s1");
  expect(contentSessionId({ kind: "terminal", terminalId: "t" })).toBeNull();
  expect(contentSessionId({ kind: "routines" })).toBeNull();
  expect(contentSessionId({ kind: "map", sessionId: "proj-1" })).toBe("proj-1");
  expect(contentSessionId({ kind: "livepage", sessionId: "s1", path: "a.page.json" })).toBe("s1");
  expect(contentSessionId({ kind: "livepage", sessionId: null, path: "a.page.json" })).toBeNull();
});

/**
 * The device that keeps the two surfaces from drifting: for every overlay a pane can show, what
 * the pane says and what the flags say have to agree. The phone's terminal page is not one of
 * those panes, so it stays out of this table.
 */
test("a pane and the old flags describe the same overlay", () => {
  const cases: Array<{ content: PaneContent; flags: Parameters<typeof overlayFromFlags>[0] }> = [
    {
      content: { kind: "chat", sessionId: "s1", side: { kind: "settings", botId: null } },
      flags: { settingsOpen: false, sessionSettingsOpen: true, profileBotId: null, workspaceOpen: false, workspaceSelected: null },
    },
    {
      content: { kind: "chat", sessionId: "s1", side: { kind: "settings", botId: "bot-1" } },
      flags: { settingsOpen: false, sessionSettingsOpen: true, profileBotId: "bot-1", workspaceOpen: false, workspaceSelected: null },
    },
    {
      content: { kind: "workspace", selected: "work/a.md" },
      flags: { settingsOpen: false, sessionSettingsOpen: false, profileBotId: null, workspaceOpen: true, workspaceSelected: "work/a.md" },
    },
    {
      content: { kind: "trace", sessionId: "s1", taskId: "task-1" },
      flags: { settingsOpen: false, sessionSettingsOpen: false, profileBotId: null, workspaceOpen: false, workspaceSelected: null, traceOpen: true, traceTaskId: "task-1" },
    },
    {
      content: { kind: "routines" },
      flags: { settingsOpen: false, sessionSettingsOpen: false, profileBotId: null, workspaceOpen: false, workspaceSelected: null, routinesOpen: true },
    },
    {
      content: { kind: "mail", threadId: "thr_abc" },
      flags: { settingsOpen: false, sessionSettingsOpen: false, profileBotId: null, workspaceOpen: false, workspaceSelected: null, mailOpen: true, mailThreadId: "thr_abc" },
    },
    {
      content: { kind: "spend" },
      flags: { settingsOpen: false, sessionSettingsOpen: false, profileBotId: null, workspaceOpen: false, workspaceSelected: null, spendOpen: true },
    },
  ];
  for (const { content, flags } of cases) {
    expect(overlaysEqual(overlayFromContent(content), overlayFromFlags(flags))).toBe(true);
  }
});

test("what was never in the URL stays out of it", () => {
  expect(overlayFromContent({ kind: "chat", sessionId: "s1" })).toEqual({ kind: "none" });
  // A desktop tab is one shell. The phone's page is the only terminal the URL carries.
  expect(overlayFromContent({ kind: "terminal", terminalId: "t" })).toEqual({ kind: "none" });
  expect(overlayFromContent(null)).toEqual({ kind: "none" });
});

test("a deep link becomes the pane it asks for", () => {
  const cases: Array<[UrlOverlay, string | null, PaneContent | null]> = [
    [{ kind: "session" }, "s1", { kind: "chat", sessionId: "s1", side: { kind: "settings", botId: null } }],
    [{ kind: "bot", botId: "bot-1" }, "s1", { kind: "chat", sessionId: "s1", side: { kind: "settings", botId: "bot-1" } }],
    [
      { kind: "trace", taskId: "task-1" },
      "s1",
      { kind: "trace", sessionId: "s1", taskId: "task-1", focus: null, focusNonce: null },
    ],
    [{ kind: "workspace", selected: null }, null, { kind: "workspace", selected: null }],
    [{ kind: "routines" }, null, { kind: "routines" }],
    [{ kind: "mail" }, null, { kind: "mail" }],
    [{ kind: "mail", threadId: "thr_abc" }, null, { kind: "mail", threadId: "thr_abc" }],
    [{ kind: "spend" }, null, { kind: "spend" }],
    // The phone's terminal page is not a desktop tab, so a link to it names no pane.
    [{ kind: "terminal" }, null, null],
    // Settings stays a modal on the desktop, so it is not a pane at all.
    [{ kind: "settings" }, "s1", null],
    [{ kind: "none" }, "s1", null],
    // A link about a conversation with no conversation to hand names nothing.
    [{ kind: "session" }, null, null],
  ];
  for (const [overlay, sessionId, expected] of cases) {
    expect(contentFromOverlay(overlay, sessionId)).toEqual(expected);
  }
});

test("round tripping an overlay through a pane keeps what the URL carried", () => {
  const overlays: UrlOverlay[] = [
    { kind: "session" },
    { kind: "bot", botId: "bot-1" },
    { kind: "trace", taskId: "task-1" },
    { kind: "workspace", selected: "work/a.md" },
    { kind: "routines" },
    { kind: "mail" },
    { kind: "mail", threadId: "thr_abc" },
    { kind: "spend" },
  ];
  for (const overlay of overlays) {
    const content = contentFromOverlay(overlay, "s1")!;
    expect(overlaysEqual(overlayFromContent(content), overlay)).toBe(true);
  }
});

test("each view of a job's flow is its own tab, and a flow tab saved before views is the trace", () => {
  const board = tabFor({ kind: "trace", sessionId: "s1", taskId: "task-1", view: "board" }, "t1");
  expect(board.params).toEqual({ sessionId: "s1", taskId: "task-1", view: "board" });
  // The trace is what every flow tab was, so it is not written and a saved layout reads the same.
  const trace = tabFor({ kind: "trace", sessionId: "s1", taskId: "task-1", view: "trace" }, "t2");
  expect(trace.params).toEqual({ sessionId: "s1", taskId: "task-1" });
  expect(contentOfTab({ id: "t3", kind: "trace", params: { sessionId: "s1", taskId: "task-1" } })).toMatchObject({
    view: "trace",
  });
  expect(contentOfTab({ id: "t4", kind: "trace", params: { sessionId: "s1", view: "sideways" } })).toMatchObject({
    view: "trace",
  });
});

test("what one view asks of another rides on the tab, and a column this build does not know is dropped", () => {
  const asked = contentOfTab({
    id: "t1",
    kind: "trace",
    params: { sessionId: "s1", taskId: "task-1", view: "board", askTicket: "t-3", askColumn: "review", askNonce: "7" },
  });
  expect(asked).toMatchObject({ view: "board", ticket: "t-3", column: "review", askNonce: 7 });
  const odd = contentOfTab({
    id: "t2",
    kind: "trace",
    params: { sessionId: "s1", view: "board", askColumn: "someday", askNonce: "x" },
  });
  expect(odd).toMatchObject({ column: null, askNonce: null });
});
