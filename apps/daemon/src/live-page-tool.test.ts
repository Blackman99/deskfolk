import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCollabTool } from "./collab-tools";
import { describeLivePageFormat } from "@real-bot/protocol/live-page-guide";
import { DESCRIBE_PAGE_TOOL, executeShowPage, SHOW_PAGE_TOOL } from "./live-page-tool";
import { createConsultDesk } from "./project-consult";
import { Store } from "./store";

const VALID_PAGE = {
  deskfolk_page: 1,
  title: "发布前盘点",
  data: {
    features: {
      rows: [
        { id: "f1", title: "多币种结算", risk: "high" },
        { id: "f2", title: "深色模式", risk: "low" },
      ],
    },
    commits: { file: "commits.jsonl", key: "sha" },
  },
  layout: {
    type: "table",
    id: "t1",
    data: "features",
    columns: [
      { field: "title", title: "功能" },
      { field: "risk", title: "风险", as: "badge" },
    ],
  },
};

function setupTempWorkspace() {
  const dir = mkdtempSync(join(tmpdir(), "deskfolk-lp-test-"));
  const workspace = join(dir, "workspace");
  const project = join(dir, "project");
  mkdirSync(join(workspace, "reports"), { recursive: true });
  mkdirSync(join(project, "reports"), { recursive: true });
  const store = new Store();
  store.patchSettingsSync({ workspace_path: workspace });
  return {
    dir,
    workspace,
    project,
    store,
    cleanup() {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe("live_pages store and show_page tool (ADR 0120)", () => {
  test("validates page + external jsonl dataset, upserts idempotently, emits events, and clears with session", async () => {
    const env = setupTempWorkspace();
    try {
      const bot = env.store.createBot({ name: "Analyst", duties: "Auditor", boundaries: "None" });
      const sessionId = bot.direct_session.id;
      const pagePath = join(env.workspace, "reports", "staging.page.json");
      writeFileSync(pagePath, JSON.stringify(VALID_PAGE));
      writeFileSync(join(env.workspace, "reports", "commits.jsonl"), '{"sha":"a1","msg":"init"}\n{"sha":"b2","msg":"fix"}\n');

      const events: Array<{ event: string }> = [];
      env.store.onCommit((e) => {
        events.push({ event: e.event });
      });

      const turn = env.store.createTurn({ sessionId, botId: bot.bot.id, triggerMessageId: env.store.insertMessage({ sessionId, kind: "user", author: "user", body: "show" }).id });
      const first = await runCollabTool(
        { store: env.store, botId: bot.bot.id, sessionId, turnId: turn.id, parentId: null },
        "show_page",
        { path: "reports/staging.page.json" },
      );
      expect(first.ok).toBe(true);
      expect(first.data?.path).toBe("reports/staging.page.json");
      expect(first.data?.title).toBe("发布前盘点");
      expect(env.store.listLivePages(sessionId)).toHaveLength(1);
      expect(events.some((e) => e.event === "live_page.upsert")).toBe(true);

      // Re-calling show_page for the same path updates the existing row in place rather than duplicating.
      const second = await runCollabTool(
        { store: env.store, botId: bot.bot.id, sessionId, turnId: turn.id, parentId: null },
        "show_page",
        { path: "reports/staging.page.json", title: "发布前盘点 v2" },
      );
      expect(second.ok).toBe(true);
      const rows = env.store.listLivePages(sessionId);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.id).toBe(String(first.data?.id));
      expect(rows[0]!.title).toBe("发布前盘点 v2");

      // Clearing the session removes its live_pages records.
      env.store.clearSessionMessages(sessionId);
      expect(env.store.listLivePages(sessionId)).toEqual([]);
    } finally {
      env.cleanup();
    }
  });

  test("rejects invalid pages, missing external datasets, and path traversal without persisting", () => {
    const env = setupTempWorkspace();
    try {
      const bot = env.store.createBot({ name: "Checker", duties: "QA", boundaries: "None" });
      const sessionId = bot.direct_session.id;

      // Missing external commits.jsonl
      writeFileSync(join(env.workspace, "reports", "missing-ds.page.json"), JSON.stringify(VALID_PAGE));
      const missingDs = executeShowPage({
        store: env.store,
        sessionId,
        rootDir: env.workspace,
        storeRelative: true,
        rawPath: "reports/missing-ds.page.json",
      });
      expect(missingDs.ok).toBe(false);
      if (!missingDs.ok) expect(missingDs.code).toBe("invalid_dataset");

      // Wrong extension
      writeFileSync(join(env.workspace, "reports", "plain.json"), "{}");
      const badExt = executeShowPage({
        store: env.store,
        sessionId,
        rootDir: env.workspace,
        storeRelative: true,
        rawPath: "reports/plain.json",
      });
      expect(badExt.ok).toBe(false);

      // Escapes workspace root
      writeFileSync(join(env.dir, "outside.page.json"), JSON.stringify(VALID_PAGE));
      const outside = executeShowPage({
        store: env.store,
        sessionId,
        rootDir: env.workspace,
        storeRelative: true,
        rawPath: "../outside.page.json",
      });
      expect(outside.ok).toBe(false);
      expect(env.store.listLivePages(sessionId)).toEqual([]);
    } finally {
      env.cleanup();
    }
  });

  test("mounts show_page on project session MCP bridge and stores canonical absolute path", async () => {
    const env = setupTempWorkspace();
    try {
      const session = env.store.createProjectSession({ dir: env.project, agent: "claude_code", configDir: null, locale: "zh" });
      const run = env.store.createAgentRun(session.id);
      writeFileSync(join(env.project, "reports", "audit.page.json"), JSON.stringify(VALID_PAGE));
      writeFileSync(join(env.project, "reports", "commits.jsonl"), '{"sha":"c1","msg":"ok"}\n');

      const desk = createConsultDesk({
        store: env.store,
        runner: () => ({ send: async () => ({ id: "r" }) }) as never,
      });
      const mounted = desk.mount(session.id, run.id);
      expect(mounted).not.toBeNull();
      expect(mounted!.bridge.tools.map((t) => t.name)).toContain(SHOW_PAGE_TOOL);

      const res = await mounted!.bridge.call(SHOW_PAGE_TOOL, { path: "reports/audit.page.json" });
      expect(res.isError).toBe(false);
      const rows = env.store.listLivePages(session.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.run_id).toBe(run.id);
      expect(rows[0]!.path.endsWith("/reports/audit.page.json")).toBe(true);
      mounted!.close();
    } finally {
      env.cleanup();
    }
  });

  test("returns reference-check warnings, covering inline and external datasets", () => {
    const env = setupTempWorkspace();
    try {
      const bot = env.store.createBot({ name: "Analyst", duties: "Auditor", boundaries: "None" });
      const page = {
        deskfolk_page: 1,
        title: "t",
        data: { features: { rows: [{ id: "f1", title: "x" }] }, commits: { file: "commits.jsonl", key: "sha" } },
        layout: {
          type: "stack",
          children: [
            { type: "table", id: "t1", data: "features", columns: [{ field: "title", title: "T" }, { field: "nope", title: "N" }] },
            { type: "list", id: "l1", data: "commits", title: "message" },
          ],
        },
      };
      writeFileSync(join(env.workspace, "reports", "w.page.json"), JSON.stringify(page));
      writeFileSync(join(env.workspace, "reports", "commits.jsonl"), '{"sha":"a1","msg":"init"}\n');
      const out = executeShowPage({ store: env.store, sessionId: bot.direct_session.id, rootDir: env.workspace, storeRelative: true, rawPath: "reports/w.page.json" });
      expect(out.ok).toBe(true);
      if (!out.ok) return;
      expect(out.warnings.map((w) => [w.code, w.at])).toEqual([
        ["unknown_field", "/layout/children/0/columns/1/field"],
        ["unknown_field", "/layout/children/1/title"],
      ]);
    } finally {
      env.cleanup();
    }
  });

  test("caps warnings at 30 and says how many were left out", () => {
    const env = setupTempWorkspace();
    try {
      const bot = env.store.createBot({ name: "Analyst", duties: "Auditor", boundaries: "None" });
      const columns = Array.from({ length: 16 }, (_, i) => ({ field: `bad${i}`, title: `c${i}` }));
      const tables = Array.from({ length: 3 }, (_, i) => ({ type: "table", id: `t${i}`, data: "d", columns }));
      writeFileSync(
        join(env.workspace, "reports", "cap.page.json"),
        JSON.stringify({ deskfolk_page: 1, title: "t", data: { d: { rows: [{ id: "1", a: 1 }] } }, layout: { type: "stack", children: tables } }),
      );
      const out = executeShowPage({ store: env.store, sessionId: bot.direct_session.id, rootDir: env.workspace, storeRelative: true, rawPath: "reports/cap.page.json" });
      expect(out.ok).toBe(true);
      if (!out.ok) return;
      expect(out.warnings.length).toBe(31);
      expect(out.warnings[30]!.code).toBe("more_warnings");
      expect(out.warnings[30]!.message).toContain("more warning");
    } finally {
      env.cleanup();
    }
  });

  test("an invalid page comes back with examples of the blocks it got wrong (at most 3 types)", async () => {
    const env = setupTempWorkspace();
    try {
      const bot = env.store.createBot({ name: "Analyst", duties: "Auditor", boundaries: "None" });
      const sessionId = bot.direct_session.id;
      const page = {
        deskfolk_page: 1,
        title: "t",
        layout: {
          type: "stack",
          children: [
            { type: "metric", label: "A" },
            { type: "metric", label: "B" },
            { type: "kv" },
            { type: "progress" },
            { type: "steps" },
          ],
        },
      };
      writeFileSync(join(env.workspace, "reports", "bad.page.json"), JSON.stringify(page));
      const out = executeShowPage({ store: env.store, sessionId, rootDir: env.workspace, storeRelative: true, rawPath: "reports/bad.page.json" });
      expect(out.ok).toBe(false);
      if (out.ok) return;
      expect(out.code).toBe("invalid_live_page");
      expect(out.examples!.length).toBeGreaterThan(0);
      expect(out.examples!.length).toBeLessThanOrEqual(3);
      const types = out.examples!.map((e) => e.type);
      expect(new Set(types).size).toBe(types.length);
      expect(types).toContain("metric");

      const turn = env.store.createTurn({ sessionId, botId: bot.bot.id, triggerMessageId: env.store.insertMessage({ sessionId, kind: "user", author: "user", body: "show" }).id });
      const res = await runCollabTool({ store: env.store, botId: bot.bot.id, sessionId, turnId: turn.id, parentId: null }, "show_page", { path: "reports/bad.page.json" });
      expect(res.ok).toBe(false);
      expect((res.data as { examples: unknown[] }).examples.length).toBeGreaterThan(0);
    } finally {
      env.cleanup();
    }
  });

  test("describe_page passes the guide through for a Bot, and the MCP bridge offers it", async () => {
    const env = setupTempWorkspace();
    try {
      const bot = env.store.createBot({ name: "Analyst", duties: "Auditor", boundaries: "None" });
      const sessionId = bot.direct_session.id;
      const turn = env.store.createTurn({ sessionId, botId: bot.bot.id, triggerMessageId: env.store.insertMessage({ sessionId, kind: "user", author: "user", body: "show" }).id });
      const expected = describeLivePageFormat({ topic: "chart", lang: env.store.settingsCached().locale === "en" ? "en" : "zh" });
      const res = await runCollabTool({ store: env.store, botId: bot.bot.id, sessionId, turnId: turn.id, parentId: null }, "describe_page", { topic: "chart" });
      expect(res.ok).toBe(true);
      expect((res.data as { guide: string }).guide).toBe(expected);

      const session = env.store.createProjectSession({ dir: env.project, agent: "claude_code", configDir: null, locale: "zh" });
      const run = env.store.createAgentRun(session.id);
      const desk = createConsultDesk({ store: env.store, runner: () => ({ send: async () => ({ id: "r" }) }) as never });
      const mounted = desk.mount(session.id, run.id)!;
      expect(mounted.bridge.tools.map((t) => t.name)).toContain(DESCRIBE_PAGE_TOOL);
      const mcp = await mounted.bridge.call(DESCRIBE_PAGE_TOOL, { topic: "chart" });
      expect(mcp.isError).toBe(false);
      // A project session reads it in the app's language too.
      expect(mcp.text).toBe(expected);
      mounted.close();
    } finally {
      env.cleanup();
    }
  });

  test("gates *.html live pages behind live_page_html_enabled, enforces size limit, and ignores <title>", () => {
    const env = setupTempWorkspace();
    try {
      const bot = env.store.createBot({ name: "Calc", duties: "Helper", boundaries: "None" });
      const sessionId = bot.direct_session.id;
      const htmlPath = join(env.workspace, "reports", "calc.html");
      writeFileSync(htmlPath, "<!doctype html><title>Spoofed Title</title><body><p>hi</p></body>");

      // Off by default
      expect(env.store.settingsCached().live_page_html_enabled).toBe(false);
      const denied = executeShowPage({
        store: env.store,
        sessionId,
        rootDir: env.workspace,
        storeRelative: true,
        rawPath: "reports/calc.html",
      });
      expect(denied.ok).toBe(false);
      if (!denied.ok) expect(denied.code).toBe("html_disabled");

      // Enable HTML live pages locally
      env.store.patchSettingsSync({ live_page_html_enabled: true });
      expect(env.store.settingsCached().live_page_html_enabled).toBe(true);

      // .htm is still rejected
      writeFileSync(join(env.workspace, "reports", "old.htm"), "<p>old</p>");
      const badHtm = executeShowPage({
        store: env.store,
        sessionId,
        rootDir: env.workspace,
        storeRelative: true,
        rawPath: "reports/old.htm",
      });
      expect(badHtm.ok).toBe(false);

      // Oversized .html is rejected
      writeFileSync(join(env.workspace, "reports", "huge.html"), "a".repeat(1024 * 1024 + 1));
      const tooBig = executeShowPage({
        store: env.store,
        sessionId,
        rootDir: env.workspace,
        storeRelative: true,
        rawPath: "reports/huge.html",
      });
      expect(tooBig.ok).toBe(false);
      if (!tooBig.ok) expect(tooBig.code).toBe("file_too_large");

      // Valid .html succeeds and uses filename (never <title>)
      const allowed = executeShowPage({
        store: env.store,
        sessionId,
        rootDir: env.workspace,
        storeRelative: true,
        rawPath: "reports/calc.html",
      });
      expect(allowed.ok).toBe(true);
      if (allowed.ok) {
        expect(allowed.record.path).toBe("reports/calc.html");
        expect(allowed.record.title).toBe("calc.html");
      }
    } finally {
      env.cleanup();
    }
  });
});
