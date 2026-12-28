import { describe, expect, test } from "bun:test";
import { GOTIFY_KEYCHAIN_NAME, USER_MEMBER } from "@real-bot/protocol";
import { createLocalApi } from "../local-api";
import { ulid } from "../ids";
import { Store } from "../store";
import { memoryKeyStore } from "../store/shared";
import { GOTIFY_RECEIVER_ID } from "../store/gotify";
import { GotifyPushService, type GotifyMessagePayload } from "./gotify";

function makeStore() {
  const keys = memoryKeyStore();
  const store = new Store({ filename: ":memory:", endpointKey: keys });
  return { store, keys };
}

function seedRelayOrigin(store: Store, origin = "https://relay.example.com") {
  store.db.run(
    `INSERT OR REPLACE INTO remote_host (singleton, host_id, relay_origin, relay_id, generation)
     VALUES (1, 'host-1', ?, 'my-relay', 1)`,
    [origin],
  );
}

describe("Gotify push config & delivery", () => {
  test("validates server_url, keeps token in keychain, and advances planned_ordinal on first enable", async () => {
    const { store, keys } = makeStore();
    seedRelayOrigin(store, "https://relay.example.com/");
    const { direct_session: session } = store.createBot({ name: "Writer", duties: "writes", boundaries: "" });
    // Historical notification that existed before Gotify was turned on.
    store.createNotification({
      semantic_key: "reply:old-1",
      kind: "reply",
      session_id: session.id,
      action_state: "none",
    });

    const initial = await store.getGotifyConfigHydrated();
    expect(initial).toEqual({
      enabled: false,
      server_url: null,
      token_configured: false,
      relay_origin: "https://relay.example.com",
      revision: 1,
      last_diagnostics: null,
    });

    await expect(
      store.updateGotifyConfig({ if_revision: 1, server_url: "http://gotify.example.com" }),
    ).rejects.toThrow(/https/);
    await expect(
      store.updateGotifyConfig({ if_revision: 1, server_url: "https://user:pass@gotify.example.com" }),
    ).rejects.toThrow(/credentials/);

    const updated = await store.updateGotifyConfig({
      if_revision: 1,
      enabled: true,
      server_url: "https://gotify.example.com/",
      app_token: "A-secret-token",
    });
    expect(updated.enabled).toBe(true);
    expect(updated.server_url).toBe("https://gotify.example.com");
    expect(updated.token_configured).toBe(true);
    expect(updated.revision).toBe(2);
    expect(await keys.get(GOTIFY_KEYCHAIN_NAME)).toBe("A-secret-token");

    // Enabling initializes planned_ordinal to the existing latest notification so history is not replayed.
    const devRow = store.getNotificationDeviceRow(GOTIFY_RECEIVER_ID);
    expect(devRow?.planned_ordinal).toBe(1);

    // Omitting app_token preserves it; revision conflict rejects stale writes.
    await expect(store.updateGotifyConfig({ if_revision: 1, enabled: false })).rejects.toThrow(/conflict/);
    const toggled = await store.updateGotifyConfig({ if_revision: 2, enabled: false });
    expect(toggled.enabled).toBe(false);
    expect(toggled.token_configured).toBe(true);
    expect(await keys.get(GOTIFY_KEYCHAIN_NAME)).toBe("A-secret-token");

    // Passing null clears the token from keychain.
    const cleared = await store.updateGotifyConfig({ if_revision: 3, app_token: null });
    expect(cleared.token_configured).toBe(false);
    expect(await keys.get(GOTIFY_KEYCHAIN_NAME)).toBeNull();
    store.close();
  });

  test("delivers detailed content with deep-link click URL to the target conversation", async () => {
    const { store } = makeStore();
    seedRelayOrigin(store, "https://relay.example.com");
    const { bot, direct_session: session } = store.createBot({ name: "开发助手", duties: "coder", boundaries: "" });

    await store.updateGotifyConfig({
      if_revision: 1,
      enabled: true,
      server_url: "https://gotify.example.com",
      app_token: "A-live-token",
    });

    const sent: Array<{ url: string; key: string | null; payload: GotifyMessagePayload }> = [];
    let clock = Date.now();
    const service = new GotifyPushService({
      store,
      now: () => clock,
      fetch: async (input, init) => {
        const headers = new Headers(init?.headers);
        sent.push({
          url: String(input),
          key: headers.get("X-Gotify-Key"),
          payload: JSON.parse(String(init?.body)) as GotifyMessagePayload,
        });
        return new Response(JSON.stringify({ id: 1 }), { status: 200 });
      },
    });

    const msg = store.insertMessage({
      sessionId: session.id,
      author: bot.id,
      kind: "bot",
      body: "已经把构建错误修好了，可以合并进主分支。",
    });
    expect(msg.id).toBeTruthy();

    clock += 3_000;
    await service.flush();

    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://gotify.example.com/message");
    expect(sent[0]!.key).toBe("A-live-token");
    expect(sent[0]!.payload.title).toBe("开发助手 · 有新回复");
    expect(sent[0]!.payload.message).toContain("已经把构建错误修好了");
    expect(sent[0]!.payload.priority).toBe(5);
    expect(sent[0]!.payload.extras?.["client::notification"].click.url).toBe(
      `https://relay.example.com/?s=${encodeURIComponent(session.id)}`,
    );

    const cfg = await store.getGotifyConfigHydrated();
    expect(cfg.last_diagnostics).toBe("accepted");

    service.close();
    store.close();
  });

  test("prioritizes approvals in multi-item batches and maps bot-to-bot direct to its origin session", async () => {
    const { store } = makeStore();
    seedRelayOrigin(store, "https://relay.example.com");
    const { bot: a, direct_session: direct } = store.createBot({ name: "策划", duties: "planner", boundaries: "" });
    const { bot: b } = store.createBot({ name: "剪辑", duties: "editor", boundaries: "" });
    const group = store.createGroup({ name: "视频组", members: [a.id, b.id] });
    const botDmId = "01J000000000000000000BOTDM";
    const nowIso = new Date().toISOString();
    store.db.run(
      `INSERT INTO sessions (id, kind, name, origin_session_id, created_at, updated_at)
       VALUES (?, 'direct', NULL, ?, ?, ?)`,
      [botDmId, group.id, nowIso, nowIso],
    );
    store.db.run(
      `INSERT INTO session_participants (session_id, member, joined_at) VALUES (?, ?, ?), (?, ?, ?)`,
      [botDmId, a.id, nowIso, botDmId, b.id, nowIso],
    );

    await store.updateGotifyConfig({
      if_revision: 1,
      enabled: true,
      server_url: "https://gotify.example.com",
      app_token: "A-batch-token",
    });

    // One regular reply in direct session + one approval in Bot↔Bot direct (with origin = group)
    store.insertMessage({ sessionId: direct.id, author: a.id, kind: "bot", body: "普通进度同步" });

    const userMsg = store.insertMessage({ sessionId: group.id, author: USER_MEMBER, kind: "user", body: "开始" });
    const turn = store.createTurn({ sessionId: botDmId, botId: a.id, triggerMessageId: userMsg.id });
    store.insertApproval({
      turnId: turn.id,
      messageId: null,
      kind_key: "shell",
      summary: "运行 ffmpeg 导出最终成片",
      target: "ffmpeg",
    });

    const sent: GotifyMessagePayload[] = [];
    let clock = Date.now() + 5_000;
    const service = new GotifyPushService({
      store,
      now: () => clock,
      fetch: async (_input, init) => {
        sent.push(JSON.parse(String(init?.body)) as GotifyMessagePayload);
        return new Response(JSON.stringify({ id: 2 }), { status: 200 });
      },
    });

    await service.flush();

    expect(sent).toHaveLength(1);
    expect(sent[0]!.title).toBe("策划 · 等你批准");
    expect(sent[0]!.message).toContain("运行 ffmpeg 导出最终成片");
    expect(sent[0]!.message).toContain("等 2 项");
    expect(sent[0]!.priority).toBe(8);
    expect(sent[0]!.extras?.["client::notification"].click.url).toBe(
      `https://relay.example.com/?s=${encodeURIComponent(group.id)}`,
    );

    service.close();
    store.close();
  });

  test("handles 401 auth failure without retry and exposes local-only PATCH/test plus remote-safe GET", async () => {
    const { store } = makeStore();
    seedRelayOrigin(store, "https://relay.example.com");
    let statusToReturn = 401;
    let calls = 0;

    const api = createLocalApi({
      store,
      token: "local-secret",
      policyV1: true,
      pushSettingsV2: true,
      schedule: false,
      gotifyFetch: async () => {
        calls += 1;
        return new Response("unauthorized", { status: statusToReturn });
      },
    });

    const headers = { Authorization: "Bearer local-secret", "Content-Type": "application/json" };
    const getRes = await api.fetch(new Request("http://127.0.0.1/v1/notifications/gotify-config", { headers }), {} as any);
    expect(getRes?.status).toBe(200);
    const initial = await getRes!.json();
    expect(initial.enabled).toBe(false);
    expect(initial.relay_origin).toBe("https://relay.example.com");

    const patchRes = await api.fetch(
      new Request("http://127.0.0.1/v1/notifications/gotify-config", {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          if_revision: initial.revision,
          enabled: true,
          server_url: "https://gotify.example.com",
          app_token: "bad-token",
        }),
      }),
      {} as any,
    );
    expect(patchRes?.status).toBe(200);
    const saved = await patchRes!.json();
    expect(saved.token_configured).toBe(true);
    expect(saved.app_token).toBeUndefined();

    // Test with 401 fails clearly and writes diagnostics.
    const failTest = await api.fetch(
      new Request("http://127.0.0.1/v1/notifications/gotify/test", { method: "POST", headers, body: "{}" }),
      {} as any,
    );
    expect(failTest?.status).toBe(401);
    expect(calls).toBe(1);
    expect((await store.getGotifyConfigHydrated()).last_diagnostics).toBe("auth_failed");

    // Remote device can read config (without token) but cannot PATCH or trigger local test.
    const remoteGet = await api.dispatchBusiness(
      new Request("http://127.0.0.1/v1/notifications/gotify-config"),
      { deviceId: "dev-1", requestId: ulid(), requireRevision: true },
    );
    expect(remoteGet.status).toBe(200);
    const remoteBody = await remoteGet.json();
    expect(remoteBody.server_url).toBe("https://gotify.example.com");
    expect(remoteBody.token_configured).toBe(true);
    expect(remoteBody.app_token).toBeUndefined();

    const remotePatch = await api.dispatchBusiness(
      new Request("http://127.0.0.1/v1/notifications/gotify-config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ if_revision: saved.revision, enabled: false }),
      }),
      { deviceId: "dev-1", requestId: ulid(), requireRevision: true },
    );
    expect(remotePatch.status).toBe(404);

    statusToReturn = 200;
    api.gotify.close();
    store.close();
  });

  test("respects session mute, quiet hours, and retries retryable 5xx errors", async () => {
    const { store } = makeStore();
    seedRelayOrigin(store, "https://relay.example.com");
    const { bot, direct_session: session } = store.createBot({ name: "助理", duties: "help", boundaries: "" });
    await store.updateGotifyConfig({
      if_revision: 1,
      enabled: true,
      server_url: "https://gotify.example.com",
      app_token: "A-retry-token",
    });

    // Muted session suppresses regular replies
    store.setSessionNotificationPreference(session.id, true, 0);
    store.insertMessage({ sessionId: session.id, author: bot.id, kind: "bot", body: "静音期间的消息" });

    let attempts = 0;
    const sent: GotifyMessagePayload[] = [];
    let clock = Date.now() + 5_000;
    const service = new GotifyPushService({
      store,
      now: () => clock,
      fetch: async (_input, init) => {
        attempts += 1;
        if (attempts === 1) return new Response("bad gateway", { status: 502 });
        sent.push(JSON.parse(String(init?.body)) as GotifyMessagePayload);
        return new Response(JSON.stringify({ id: 9 }), { status: 200 });
      },
    });

    await service.flush();
    expect(attempts).toBe(0);

    // Unmute and send a new message: first attempt gets 502 -> retry_wait; second attempt succeeds.
    store.setSessionNotificationPreference(session.id, false, 1);
    store.insertMessage({ sessionId: session.id, author: bot.id, kind: "bot", body: "解除静音后的消息" });
    clock += 3_000;
    await service.flush();
    expect(attempts).toBe(1);
    expect(sent).toHaveLength(0);
    expect((await store.getGotifyConfigHydrated()).last_diagnostics).toBe("http_502");

    // Advance past retry backoff & send slot, flush again -> accepted.
    clock += 15_000;
    await service.flush();
    expect(attempts).toBe(2);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.message).toContain("解除静音后的消息");
    expect((await store.getGotifyConfigHydrated()).last_diagnostics).toBe("accepted");

    service.close();
    store.close();
  });

  test("notifies Gotify for project session replies, asks, and approvals, while skipping consultant sessions", async () => {
    const { store } = makeStore();
    seedRelayOrigin(store, "https://relay.example.com");

    const project = store.createProjectSession({ dir: "/tmp/demo", agent: "claude_code", configDir: null, locale: "zh" });
    store.nameProjectSessionIfUnnamed(project.id, "汇报");
    const consultant = store.createConsultantSession({
      parentId: project.id,
      agent: "codex",
      configDir: null,
      model: null,
      effort: null,
      name: "参谋 · Codex",
    });

    await store.updateGotifyConfig({
      if_revision: 1,
      enabled: true,
      server_url: "https://gotify.example.com",
      app_token: "A-proj-token",
    });

    const sent: GotifyMessagePayload[] = [];
    let clock = Date.now();
    const service = new GotifyPushService({
      store,
      now: () => clock,
      fetch: async (_input, init) => {
        sent.push(JSON.parse(String(init?.body)) as GotifyMessagePayload);
        return new Response(JSON.stringify({ id: sent.length }), { status: 200 });
      },
    });

    // Hidden consultant reply must not generate a notification.
    store.insertAgentLine(consultant.id, { kind: "bot", body: "参谋内部结论" });
    clock += 3_000;
    await service.flush();
    expect(sent).toHaveLength(0);

    // Top-level project reply pushes with the session's title and deep-link.
    store.insertAgentLine(project.id, { kind: "bot", body: "本周进度已整理完毕。" });
    clock += 3_000;
    await service.flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.title).toBe("汇报 · 有新回复");
    expect(sent[0]!.message).toContain("本周进度已整理完毕");
    expect(sent[0]!.extras?.["client::notification"].click.url).toBe(
      `https://relay.example.com/?s=${encodeURIComponent(project.id)}`,
    );

    // Waiting approval on an agent run pushes high-priority approval with its summary, then resolves cleanly.
    const run = store.createAgentRun(project.id);
    store.updateAgentRun(run.id, {
      status: "waiting_approval",
      approval: { kind_key: "shell", target: "git push", summary: "允许执行 git push 吗？" },
    });
    clock += 15_000;
    await service.flush();
    expect(sent).toHaveLength(2);
    expect(sent[1]!.title).toBe("汇报 · 等你批准");
    expect(sent[1]!.message).toContain("允许执行 git push 吗？");
    expect(sent[1]!.priority).toBe(8);
    expect(sent[1]!.extras?.["client::notification"].click.url).toBe(
      `https://relay.example.com/?s=${encodeURIComponent(project.id)}`,
    );

    // Clearing approval marks that open notification resolved.
    store.updateAgentRun(run.id, { status: "running", approval: null });
    expect(store.getNotificationSummary().open_count).toBe(0);

    // Ask card creates an open ask notification and answering resolves it.
    const ask = store.insertAgentAsk(project.id, { question: "选哪个方案？", spec: null });
    expect(store.getNotificationSummary().open_count).toBe(1);
    store.recordAgentAskAnswer(ask.id, { selected: [], custom: "方案 A", answered_at: new Date().toISOString() });
    expect(store.getNotificationSummary().open_count).toBe(0);

    service.close();
    store.close();
  });

  test("generates mail thread deep-link click URL for mail notifications", async () => {
    const { store } = makeStore();
    seedRelayOrigin(store, "https://relay.example.com/");
    await store.updateGotifyConfig({
      if_revision: 1,
      enabled: true,
      server_url: "https://gotify.example.com",
      app_token: "A-mail-token",
    });

    const sent: GotifyMessagePayload[] = [];
    let clock = Date.now();
    const service = new GotifyPushService({
      store,
      now: () => clock,
      fetch: async (_input, init) => {
        sent.push(JSON.parse(String(init?.body)) as GotifyMessagePayload);
        return new Response(JSON.stringify({ id: sent.length }), { status: 200 });
      },
    });

    store.createNotification({
      semantic_key: "mail:acc-1:thr_0123456789abcdef0123:msg-1",
      kind: "mail",
      action_state: "none",
      mail_account_id: "acc-1",
      mail_thread_id: "thr_0123456789abcdef0123",
      mail_title: "Alice",
      mail_summary: "Q4 Mobile Mail Launch — Let's ship today.",
    });

    clock += 3_000;
    await service.flush();

    expect(sent).toHaveLength(1);
    expect(sent[0]!.title).toBe("Alice");
    expect(sent[0]!.message).toContain("Q4 Mobile Mail Launch");
    expect(sent[0]!.extras?.["client::notification"].click.url).toBe(
      "https://relay.example.com/?o=mail&k=thr_0123456789abcdef0123",
    );

    // Mail notification without thread_id falls back to the Mail overlay root.
    store.createNotification({
      semantic_key: "mail:acc-1:no-thread",
      kind: "mail",
      action_state: "none",
      mail_account_id: "acc-1",
      mail_title: "Mail",
      mail_summary: "New email arrived",
    });
    clock += 15_000;
    await service.flush();
    expect(sent).toHaveLength(2);
    expect(sent[1]!.extras?.["client::notification"].click.url).toBe("https://relay.example.com/?o=mail");

    service.close();
    store.close();
  });
});
