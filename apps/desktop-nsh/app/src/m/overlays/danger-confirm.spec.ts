import { expect, test } from "bun:test";
import type { SessionSummary } from "@real-bot/protocol";
import { copyFor } from "../copy.ts";
import {
  dangerCopy,
  dangerTarget,
  shouldDropConfirm,
  visibleDangerKind,
  type DangerConfirmState,
} from "./danger-confirm.ts";

const group = { kind: "group" as const };
const direct = { kind: "direct" as const };
const sessions = new Map<string, { kind: string }>([
  ["g1", group],
  ["d1", direct],
]);
const botIds = new Set(["writer"]);
const ctx = {
  selectedId: "d1" as string | null,
  sessions,
  botIds,
};

test("a group confirm stays up for the named session even when another chat is open", () => {
  const confirm: DangerConfirmState = { kind: "group", sessionId: "g1", source: "menu" };
  expect(visibleDangerKind(confirm, ctx)).toBe("group");
});

test("a group confirm hides once that session is gone", () => {
  const confirm: DangerConfirmState = { kind: "group", sessionId: "g1" };
  expect(visibleDangerKind(confirm, { ...ctx, sessions: new Map([["d1", direct]]) })).toBeNull();
});

test("a group confirm without a named session follows the open group", () => {
  expect(
    visibleDangerKind({ kind: "group" }, { ...ctx, selectedId: "g1" }),
  ).toBe("group");
  expect(visibleDangerKind({ kind: "group" }, ctx)).toBeNull();
});

test("a history confirm follows the named session, not the open one", () => {
  const confirm: DangerConfirmState = { kind: "history", sessionId: "g1", source: "menu" };
  expect(visibleDangerKind(confirm, ctx)).toBe("history");
  expect(
    visibleDangerKind(confirm, { ...ctx, sessions: new Map([["d1", direct]]) }),
  ).toBeNull();
});

test("a history confirm without a named session follows the open session", () => {
  expect(visibleDangerKind({ kind: "history" }, ctx)).toBe("history");
  expect(visibleDangerKind({ kind: "history" }, { ...ctx, selectedId: null })).toBeNull();
});

test("a bot confirm hides after that Bot leaves the roster", () => {
  expect(visibleDangerKind({ kind: "bot", botId: "writer" }, ctx)).toBe("bot");
  expect(visibleDangerKind({ kind: "bot", botId: "writer" }, { ...ctx, botIds: new Set() })).toBeNull();
});

test("closing the session drawer does not drop a sidebar-menu confirm", () => {
  expect(
    shouldDropConfirm("session-settings-closed", { kind: "group", source: "menu" }),
  ).toBe(false);
  expect(
    shouldDropConfirm("session-settings-closed", { kind: "bot", source: "menu" }),
  ).toBe(false);
  expect(
    shouldDropConfirm("session-changed", { kind: "history", source: "menu" }),
  ).toBe(false);
});

test("closing the session drawer still drops a drawer confirm", () => {
  expect(
    shouldDropConfirm("session-settings-closed", { kind: "group", source: "drawer" }),
  ).toBe(true);
  expect(shouldDropConfirm("session-settings-closed", { kind: "bot" })).toBe(true);
  expect(shouldDropConfirm("session-changed", { kind: "history", source: "drawer" })).toBe(true);
  expect(shouldDropConfirm("no-session", { kind: "group", source: "drawer" })).toBe(true);
  expect(shouldDropConfirm("settings-closed", { kind: "provider", source: "settings" })).toBe(true);
  expect(shouldDropConfirm("settings-closed", { kind: "group", source: "drawer" })).toBe(false);
});

test("dangerCopy matches the session delete / clear strings", () => {
  const t = copyFor("zh");
  expect(dangerCopy("group", t)).toEqual({
    title: t.detail.deleteGroup,
    body: t.detail.deleteGroupBody,
    confirm: t.detail.confirmDeleteGroup,
    cancel: t.detail.cancel,
    busy: t.common.deleting,
    option: t.detail.eraseQuotes,
  });
  expect(dangerCopy("bot", t).confirm).toBe(t.sidebar.confirmDelete);
  expect(dangerCopy("history", t).confirm).toBe(t.detail.confirmClearHistory);
});

test("every confirm says what it is doing while it runs: a history is cleared, the rest are deleted", () => {
  for (const locale of ["zh", "en"] as const) {
    const t = copyFor(locale);
    expect(dangerCopy("history", t).busy).toBe(t.common.clearing);
    for (const kind of ["bot", "group", "project", "skill", "memory", "provider"] as const) expect(dangerCopy(kind, t).busy).toBe(t.common.deleting);
  }
});

test("clearing a history or deleting a group offers to erase what you said there; nothing else does", () => {
  for (const locale of ["zh", "en"] as const) {
    const t = copyFor(locale);
    expect(dangerCopy("history", t).option).toBe(t.detail.eraseQuotes);
    expect(dangerCopy("group", t).option).toBe(t.detail.eraseQuotes);
    for (const kind of ["bot", "skill", "memory", "provider"] as const) expect(dangerCopy(kind, t).option).toBeUndefined();
  }
});

test("a project session's delete confirm has its own words and stays bound to that session (ADR 0095)", () => {
  const sessions = new Map([["proj-1", { kind: "project" }], ["g1", { kind: "group" }]]);
  expect(visibleDangerKind({ kind: "project", sessionId: "proj-1", source: "menu" }, { selectedId: null, sessions, botIds: new Set() })).toBe("project");
  expect(visibleDangerKind({ kind: "project", sessionId: "g1", source: "menu" }, { selectedId: null, sessions, botIds: new Set() })).toBeNull();
  const t = copyFor("zh");
  expect(dangerCopy("project", t).title).toBe(t.project.deleteTitle);
});

test("dangerTarget names what is about to be deleted or cleared for every kind", () => {
  const t = copyFor("zh");
  const sessionRow = (partial: Pick<SessionSummary, "id" | "kind" | "name"> & Partial<SessionSummary>): SessionSummary => ({
    origin_session_id: null,
    origin_message_id: null,
    created_at: "2026-10-01T00:00:00.000Z",
    updated_at: "2026-10-01T00:00:00.000Z",
    participants: [],
    ...partial,
  });
  const grp = sessionRow({ id: "g1", kind: "group", name: "产品评审群" });
  const dm = sessionRow({ id: "d1", kind: "direct", name: null });
  const proj = sessionRow({ id: "p1", kind: "project", name: "修复登录超时", project_dir: "/work/real-bot", project_agent: "codex" });
  const targetCtx = {
    selectedId: "d1" as string | null,
    sessions: new Map([
      [grp.id, grp],
      [dm.id, dm],
      [proj.id, proj],
    ]),
    bots: new Map([
      ["writer", { name: "Writer" }],
      ["coder", { name: "Coder", runner: "claude_code" as const }],
    ]),
    providers: new Map([
      ["prov-1", { name: "OpenAI", base_url: "https://api.openai.com/v1" }],
      ["prov-2", { name: "本地端点", base_url: null }],
    ]),
    titleOf: (s: SessionSummary) => (s.id === "d1" ? "Writer" : (s.name ?? "新会话")),
    projectAgentName: (agent: keyof typeof t.project.agentNames) => t.project.agentNames[agent],
  };

  expect(dangerTarget({ kind: "bot", botId: "writer" }, targetCtx)).toEqual({ target: "Writer" });
  expect(dangerTarget({ kind: "bot", botId: "coder" }, targetCtx)).toEqual({ target: "Coder", targetAgent: "claude_code" });
  expect(dangerTarget({ kind: "group", sessionId: "g1" }, targetCtx)).toEqual({ target: "产品评审群" });
  expect(dangerTarget({ kind: "project", sessionId: "p1" }, targetCtx)).toEqual({
    target: "修复登录超时",
    targetDetail: "Codex · real-bot",
    targetAgent: "codex",
  });
  expect(dangerTarget({ kind: "history" }, targetCtx)).toEqual({ target: "Writer" });
  expect(dangerTarget({ kind: "history", sessionId: "g1" }, targetCtx)).toEqual({ target: "产品评审群" });
  expect(dangerTarget({ kind: "history", sessionId: "p1" }, targetCtx)).toEqual({
    target: "修复登录超时",
    targetDetail: "Codex · real-bot",
    targetAgent: "codex",
  });
  expect(dangerTarget({ kind: "provider", providerId: "prov-1" }, targetCtx)).toEqual({
    target: "OpenAI",
    targetDetail: "https://api.openai.com/v1",
  });
  expect(dangerTarget({ kind: "provider", providerId: "prov-2" }, targetCtx)).toEqual({ target: "本地端点" });
  expect(dangerTarget({ kind: "skill", target: "代码评审" }, targetCtx)).toEqual({ target: "代码评审" });
  expect(dangerTarget({ kind: "memory", target: "回复偏好" }, targetCtx)).toEqual({ target: "回复偏好" });
  expect(dangerTarget(null, targetCtx)).toBeUndefined();
});

test("dangerCopy includes target details and uses specific titles for bot and provider deletes", () => {
  for (const locale of ["zh", "en"] as const) {
    const t = copyFor(locale);
    const botCopy = dangerCopy("bot", t, { target: "Writer" });
    expect(botCopy.title).toBe(t.sidebar.deleteTitle);
    expect(botCopy.target).toBe("Writer");
    expect(botCopy.targetDetail).toBeUndefined();

    const providerCopy = dangerCopy("provider", t, { target: "OpenAI", targetDetail: "https://api.openai.com/v1" });
    expect(providerCopy.title).toBe(t.settings.providerDeleteTitle);
    expect(providerCopy.target).toBe("OpenAI");
    expect(providerCopy.targetDetail).toBe("https://api.openai.com/v1");
    expect(providerCopy.targetAgent).toBeUndefined();

    const projectCopy = dangerCopy("project", t, {
      target: "修复登录超时",
      targetDetail: "Antigravity · real-bot",
      targetAgent: "antigravity",
    });
    expect(projectCopy.title).toBe(t.project.deleteTitle);
    expect(projectCopy.target).toBe("修复登录超时");
    expect(projectCopy.targetDetail).toBe("Antigravity · real-bot");
    expect(projectCopy.targetAgent).toBe("antigravity");
  }
});
