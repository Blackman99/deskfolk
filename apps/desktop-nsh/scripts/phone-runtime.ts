/**
 * The Mac of `phone-web-e2e.ts`: an isolated runtime (a throwaway data directory, a free loopback
 * port, an in-memory keystore, the scheduler off, a model endpoint that refuses at once), seeded as
 * `ui-tests.ts` seeds its own, with remote access on the development channel
 * (`REAL_BOT_DEV_REMOTE=1` in this process's environment: credentials in a 0600 file in the data
 * directory, confirmations by stand-in, no Keychain, no Touch ID). Run as a child so the relay's
 * test certificate reaches it through `NODE_EXTRA_CA_CERTS`. Prints one JSON line (address, token,
 * data directory, the seeded ids) and runs until SIGTERM or SIGINT, then stops and removes it all.
 *
 *   REAL_BOT_DEV_REMOTE=1 NODE_EXTRA_CA_CERTS=<cert> bun apps/desktop-nsh/scripts/phone-runtime.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClaudeCodeStatus } from "@real-bot/protocol";
import { AGENT_SDK_CLAUDE_CODE_VERSION } from "../../daemon/src/claude-code/status";
import { ulid } from "../../daemon/src/ids";
import { MailCacheDb } from "../../daemon/src/mail/cache-db";
import { startRuntime } from "../../daemon/src/runtime";
import { memoryKeyStore } from "../../daemon/src/secrets";

/** The user's app, the dev instance and its web build: never these. */
export const FORBIDDEN_PORTS = new Set([17890, 17990, 17991]);

export async function freePort(): Promise<number> {
  for (;;) {
    const port = await new Promise<number>((done, fail) => {
      const server = createServer();
      server.once("error", fail);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        server.close(() => done(typeof address === "object" && address ? address.port : 0));
      });
    });
    if (port && !FORBIDDEN_PORTS.has(port)) return port;
  }
}

if (import.meta.main) {
  if (process.env.REAL_BOT_DEV_REMOTE !== "1") throw new Error("start this with REAL_BOT_DEV_REMOTE=1");
  const dataDir = mkdtempSync(join(tmpdir(), "deskfolk-phone-mac-"));
  const workspace = join(dataDir, "workspace");
  mkdirSync(workspace, { recursive: true });
  const port = await freePort();
  const handle = await startRuntime({
    dataDir,
    bind: `127.0.0.1:${port}`,
    endpointKey: memoryKeyStore(),
    schedule: false,
    supervisor: "none",
    claudeDescribe: async (): Promise<ClaudeCodeStatus> => ({
      path: "/usr/local/bin/claude",
      source: "path",
      version: AGENT_SDK_CLAUDE_CODE_VERSION,
      sdk_version: AGENT_SDK_CLAUDE_CODE_VERSION,
      outdated: false,
      logged_in: true,
      auth_method: "claude.ai",
      subscription_type: "pro",
      email: "fixture@deskfolk.invalid",
      base_url_set: false,
      proxy: null,
      proxy_source: null,
      checked_at: new Date().toISOString(),
      error: null,
      accounts: [{
        config_dir: null,
        config_directory: "/Users/fixture/.claude",
        logged_in: true,
        auth_method: "claude.ai",
        subscription_type: "pro",
        email: "fixture@deskfolk.invalid",
        error: null,
        login_command: "claude auth login",
      }],
    }),
  });
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try {
      await handle.stop();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
      process.exit(0);
    }
  };
  process.once("SIGTERM", () => void stop());
  process.once("SIGINT", () => void stop());

  const api = async (method: string, path: string, body?: unknown): Promise<unknown> => {
    const res = await fetch(`${handle.origin}${path}`, {
      method,
      headers: { Authorization: `Bearer ${handle.token}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${await res.text()}`);
    return res.status === 204 ? null : res.json();
  };
  try {
    await api("PATCH", "/v1/settings", {
      workspace_path: workspace,
      endpoint_base_url: "http://127.0.0.1:9/v1",
      endpoint_api_key: "fixture-key",
      endpoint_models: ["fixture"],
      endpoint_default_model: "fixture",
      locale: "zh",
    });
    const store = handle.store;
    const writer = store.createBot({ name: "Writer", duties: "写东西、改东西", boundaries: "只在工作区里动手", model: "fixture" });
    const editor = store.createBot({ name: "Editor", duties: "审稿", boundaries: "只读", model: "fixture" });
    // History that fills more than a phone's screen, so the conversation scrolls; the reply below has
    // a code block and a table wider than the phone, each scrolling sideways in it.
    for (let n = 1; n <= 24; n++) store.postMessage(writer.direct_session.id, { body: `早先的第 ${n} 行` });
    const ask = store.postMessage(writer.direct_session.id, { body: "帮我写个摘要" });
    const turn = store.createTurn({ sessionId: writer.direct_session.id, botId: writer.bot.id, triggerMessageId: ask.id });
    store.insertMessage({
      sessionId: writer.direct_session.id,
      turnId: turn.id,
      kind: "bot",
      author: writer.bot.id,
      body:
        "好的，这是摘要：\n\n- 第一点\n- **第二点**\n\n```ts\nconst x = 1;\nexport function summarize(items: string[], options: { limit: number; separator: string }): string { return items.slice(0, options.limit).join(options.separator); }\n```\n\n" +
        "| 项目 | 负责人 | 开始 | 结束 | 状态 | 备注 |\n|---|---|---|---|---|---|\n| 周报整理 | Writer | 11-01 | 11-07 | 完成 | 第一版已经交给审稿 |\n| 摘要改写 | Editor | 11-08 | 11-14 | 进行中 | 等第二轮意见回来再合并 |\n\n收尾一行。",
    });
    // A command the turn ran, with a file's code as its output: the card under the reply paints it.
    store.recordTurnRun({
      turnId: turn.id,
      tool: "shell",
      command: "cat src/summary.ts",
      exitCode: 0,
      ok: true,
      toolCallId: "call-summary",
      durationMs: 40,
      output: 'export const limit = 3;\nexport function join(items: string[]): string {\n  return items.slice(0, limit).join(", ");\n}\n',
    });
    store.setTurnStatus(turn.id, "completed");
    // Seed both a native *.page.json live page and an opt-in *.html live page on Writer's reply
    // so the phone E2E verifies native rendering + HTML degradation over the remote relay (ADR 0120).
    mkdirSync(join(workspace, "out"), { recursive: true });
    writeFileSync(
      join(workspace, "out", "release-audit.page.json"),
      // A split over a table: on the phone it draws as cards, sorted and filtered from a sheet,
      // and a row's detail is a page of its own that Back leaves first (ADR 0120, addendum 2).
      JSON.stringify({
        deskfolk_page: 1,
        title: "发版功能盘点",
        data: {
          items: {
            rows: [
              { id: "f1", title: "多币种结算", risk: "high", owner: "林夏", age: 11 },
              { id: "f2", title: "发票导出重试", risk: "low", owner: "周舟", age: 3 },
              { id: "f3", title: "深色主题微调", risk: "low", owner: "陈默", age: 7 },
            ],
          },
          org: { rows: [{ id: "a", name: "研发部", parent: null }, { id: "b", name: "支付组", parent: "a" }] },
          releases: { rows: [{ id: "r1", name: "v3.2 发布", day: "2026-12-10" }] },
        },
        // Under the split, the blocks a phone's page has to draw too (addendum 2): a chart on a
        // Canvas, a tree, a calendar, a board, a picture read over the relay and a form.
        layout: {
          type: "stack",
          children: [
            {
          type: "split",
          list: {
            type: "table",
            id: "l1",
            data: "items",
            filters: [{ field: "risk", label: "风险" }],
            columns: [
              { field: "title", title: "功能点" },
              { field: "risk", title: "风险", as: "badge", tones: { high: "danger", low: "ok" } },
              { field: "owner", title: "负责" },
              { field: "age", title: "滞留天数", as: "number" },
            ],
          },
          detail: { type: "fields", items: [{ label: "功能点", field: "title" }, { label: "负责", field: "owner" }] },
            },
            { type: "chart", kind: "bar", data: "items", x: "title", y: ["age"], title: "滞留天数" },
            { type: "tree", id: "org", data: "org", parent: "parent", title: "name" },
            { type: "calendar", id: "cal", data: "releases", date: "day", title: "name" },
            { type: "board", id: "risk", data: "items", column: "risk", title: "title" },
            { type: "gallery", images: [{ path: "shots/a.png", caption: "一张图" }] },
            {
              type: "form",
              id: "ask",
              fields: [{ id: "note", label: "补充", input: "text" }],
              actions: [{ do: "quote_to_composer", label: "发给 Agent", template: "补充：{form.note}" }],
            },
          ],
        },
      }),
    );
    mkdirSync(join(workspace, "out", "shots"), { recursive: true });
    // A 1×1 picture, read through the relay by the gallery.
    writeFileSync(
      join(workspace, "out", "shots", "a.png"),
      Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"),
    );
    writeFileSync(join(workspace, "out", "calc.html"), "<!doctype html><title>Evil Title</title><body><p>calc</p></body>");
    store.patchSettingsSync({ live_page_html_enabled: true });
    const nativeLivePage = store.upsertLivePage({
      sessionId: writer.direct_session.id,
      path: "out/release-audit.page.json",
      title: "发版功能盘点",
      turnId: turn.id,
      runId: null,
    });
    const htmlLivePage = store.upsertLivePage({
      sessionId: writer.direct_session.id,
      path: "out/calc.html",
      title: "calc.html",
      turnId: turn.id,
      runId: null,
    });
    const group = (await api("POST", "/v1/sessions", { name: "周报小组", members: [writer.bot.id, editor.bot.id] })) as { id: string };
    // A Claude Code project session, so the projects tab draws Claude's logo; it never starts a turn.
    const claudeProject = store.createProjectSession({ dir: workspace, agent: "claude_code", configDir: null, locale: "zh" });
    // Its conversation runs to three of a phone's pages (20 lines each), with replies taller than a
    // line: reading back in it pages older lines in.
    for (let n = 1; n <= 30; n++) {
      store.postMessage(claudeProject.id, { body: `项目第 ${n} 问：看一下第 ${n} 个模块` });
      store.insertAgentLine(claudeProject.id, { kind: "bot", body: `项目第 ${n} 答：\n\n${"- 一条较长的说明，写满一行还要折到下一行，好让这一行有些高度\n".repeat(3)}` });
    }
    // Seed an integrated mail account + HTML/attachment message in INBOX so phone E2E verifies full mobile Mail over Remote E2EE (ADR 0125).
    const mailAcc = (await api("POST", "/v1/mail/accounts", {
      email: "me@example.com",
      label: "Work Mail",
      provider_preset: "custom",
      auth_kind: "password",
      imap: { host: "127.0.0.1", port: 993, tls: "tls", username: "me@example.com" },
      smtp: { host: "127.0.0.1", port: 465, tls: "tls", username: "me@example.com" },
      credential: "fixture-mail-pass",
    })) as { id: string };
    const mailFolderId = ulid();
    const mailCache = new MailCacheDb(join(dataDir, "mail.sqlite"), join(dataDir, "mail-cache"));
    try {
      mailCache.upsertFolder({
        id: mailFolderId,
        account_id: mailAcc.id,
        path: "INBOX",
        delimiter: "/",
        name: "Inbox",
        special_use: "inbox",
        uid_validity: 1,
      });
    } finally {
      mailCache.close();
    }
    const emlPath = join(dataDir, "seed-welcome.eml");
    const emlContent = [
      "From: Alice Zhang <alice@example.com>",
      "To: me@example.com",
      "Subject: Q4 Mobile Mail Launch",
      "Message-ID: <q4-mobile-mail@example.com>",
      "Date: Thu, 24 Dec 2026 12:00:00 +0000",
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="DF_MIXED"',
      "",
      "--DF_MIXED",
      'Content-Type: multipart/alternative; boundary="DF_ALT"',
      "",
      "--DF_ALT",
      'Content-Type: text/plain; charset="utf-8"',
      "",
      "Hi team, mobile mail is now live with full E2EE support.",
      "--DF_ALT",
      'Content-Type: text/html; charset="utf-8"',
      "",
      '<html><body><h2>Q4 Mobile Mail Launch</h2><p>HTML body rendered inside a <strong>zero-script</strong> sandbox.</p><img src="https://tracker.invalid/pixel.png" /></body></html>',
      "--DF_ALT--",
      "--DF_MIXED",
      'Content-Type: text/plain; name="notes.txt"',
      'Content-Disposition: attachment; filename="notes.txt"',
      "",
      "Release checklist attached.",
      "--DF_MIXED--",
      "",
    ].join("\r\n");
    writeFileSync(emlPath, emlContent);
    await api("POST", "/v1/mail/import", {
      account_id: mailAcc.id,
      folder_id: mailFolderId,
      format: "eml",
      file_path: emlPath,
    });
    const mailThreads = (await api("GET", "/v1/mail/threads?view=unified:inbox")) as { items: Array<{ thread_id: string }> };
    const mailThreadId = mailThreads.items[0]?.thread_id ?? "";
    console.log(
      JSON.stringify({
        origin: handle.origin,
        token: handle.token,
        dataDir,
        writerDirect: writer.direct_session.id,
        editorDirect: editor.direct_session.id,
        group: group.id,
        claudeProject: claudeProject.id,
        livePageNativeId: nativeLivePage.id,
        livePageHtmlId: htmlLivePage.id,
        mailAccountId: mailAcc.id,
        mailThreadId,
      }),
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    await stop();
  }
}
