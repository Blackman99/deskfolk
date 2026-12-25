import { describe, expect, test } from "bun:test";
import { MAIL_OAUTH_GOOGLE_SECRET_KEYCHAIN_NAME } from "@real-bot/protocol";
import { createLocalApi } from "./local-api";
import { compressUidSet } from "./mail/imap-client";
import { extractProfileFromIdToken } from "./mail/oauth";
import { memoryKeyStore } from "./secrets";
import { Store } from "./store";
import { validateBusiness } from "./remote/routes";
import { isoPlus, ulid } from "./ids";

describe("mail local API routes & remote whitelist (ADR 0125)", () => {
  test("supports full CRUD for accounts, drafts, undo/scheduled send, rules, smart boxes, VIPs, signatures, reminders, and preferences", async () => {
    const store = new Store({ filename: ":memory:", endpointKey: memoryKeyStore() });
    const api = createLocalApi({ store, token: "test-token", schedule: false });
    const req = (method: string, path: string, body?: unknown) =>
      api.dispatchBusiness(
        new Request(`http://127.0.0.1:17890${path}`, {
          method,
          headers: body !== undefined ? { "Content-Type": "application/json" } : {},
          body: body !== undefined ? JSON.stringify(body) : undefined,
        }),
        { deviceId: "local", requestId: ulid(), requireRevision: false },
      );

    try {
      const presetsRes = await req("GET", "/v1/mail/presets");
      expect(presetsRes.status).toBe(200);
      const presets = (await presetsRes.json()) as { items: Array<{ id: string }> };
      expect(presets.items.some((p) => p.id === "icloud")).toBe(true);
      expect(presets.items.some((p) => p.id === "outlook")).toBe(true);
      expect(presets.items.some((p) => p.id === "gmail")).toBe(true);
      expect(presets.items.some((p) => p.id === "163")).toBe(true);

      const accRes = await req("POST", "/v1/mail/accounts", {
        email: "alice@163.com",
        provider_preset: "163",
        credential: "auth-code-xyz",
      });
      expect(accRes.status).toBe(201);
      const acc = (await accRes.json()) as { id: string; requires_imap_id: boolean; has_credential: boolean };
      expect(acc.requires_imap_id).toBe(true);
      expect(acc.has_credential).toBe(true);

      const prefRes = await req("PATCH", "/v1/mail/preferences", { undo_send_seconds: 20, block_remote_images: true });
      expect(prefRes.status).toBe(200);
      expect(((await prefRes.json()) as { undo_send_seconds: number }).undo_send_seconds).toBe(20);

      const draftRes = await req("POST", "/v1/mail/drafts", {
        account_id: acc.id,
        to: [{ name: "Bob", address: "bob@example.com" }],
        subject: "Plan review",
        text_body: "Looks good",
      });
      expect(draftRes.status).toBe(201);
      const draft = (await draftRes.json()) as { id: string; state: string };
      expect(draft.state).toBe("draft");

      const sendRes = await req("POST", `/v1/mail/drafts/${draft.id}/send`, {});
      expect(sendRes.status).toBe(200);
      expect(((await sendRes.json()) as { state: string }).state).toBe("undo_wait");

      const undoRes = await req("POST", `/v1/mail/outbox/${draft.id}/undo`, {});
      expect(undoRes.status).toBe(200);
      expect(((await undoRes.json()) as { state: string }).state).toBe("draft");

      // Sent, but no telling whether it arrived: 「发送」 on its row is your own decision to send again.
      const lost = (await (await req("POST", "/v1/mail/drafts", { account_id: acc.id, to: [{ name: "", address: "bob@example.com" }], subject: "Again", text_body: "x" })).json()) as { id: string };
      store.db.run("UPDATE mail_outbox SET state = 'ambiguous_verify' WHERE id = ?", [lost.id]);
      expect((await req("POST", `/v1/mail/outbox/${lost.id}/retry`, {})).status).toBe(200);

      const future = isoPlus(new Date().toISOString(), 120_000);
      const schedRes = await req("POST", `/v1/mail/drafts/${draft.id}/send`, { scheduled_at: future });
      expect(schedRes.status).toBe(200);
      expect(((await schedRes.json()) as { state: string }).state).toBe("scheduled");

      const vipRes = await req("POST", "/v1/mail/vips", { email: "boss@corp.com", name: "Boss" });
      expect(vipRes.status).toBe(201);

      const smartRes = await req("POST", "/v1/mail/smart-mailboxes", {
        name: "Unread VIP",
        filter: {
          match: "all",
          conditions: [
            { field: "is_vip", op: "is_true" },
            { field: "is_unread", op: "is_true" },
          ],
        },
      });
      expect(smartRes.status).toBe(201);

      const ruleRes = await req("POST", "/v1/mail/rules", {
        name: "Auto-flag receipts",
        filter: { match: "any", conditions: [{ field: "subject", op: "contains", value: "receipt" }] },
        actions: [{ type: "set_flag", color: "green" }, { type: "mark_read" }],
      });
      expect(ruleRes.status).toBe(201);

      const sigRes = await req("POST", "/v1/mail/signatures", {
        account_id: acc.id,
        name: "Work",
        text_body: "--\nAlice",
        html_body: "<p>Alice</p>",
        is_default: true,
      });
      expect(sigRes.status).toBe(201);

      const remRes = await req("POST", "/v1/mail/reminders", {
        account_id: acc.id,
        message_id: "m_1",
        thread_id: "thr_1",
        subject: "Follow up",
        from_label: "Boss",
        remind_at: future,
      });
      expect(remRes.status).toBe(201);

      const blkRes = await req("POST", "/v1/mail/blocked-senders", { pattern: "@spam.example", action: "junk" });
      expect(blkRes.status).toBe(201);

      const smimeCheck = await req("POST", "/v1/mail/smime/check-recipients", { emails: ["bob@example.com"] });
      expect(smimeCheck.status).toBe(200);
      expect(await smimeCheck.json()).toEqual({ ready: false, missing: ["bob@example.com"] });

      const delRes = await req("DELETE", `/v1/mail/accounts/${acc.id}`);
      expect(delRes.status).toBe(204);
    } finally {
      await api.mail.close();
      store.close();
    }
  });

  test("persists Google OAuth desktop app config in DB + Keychain and uses it for one-click OAuth start", async () => {
    const keys = memoryKeyStore();
    const store = new Store({ filename: ":memory:", endpointKey: keys });
    const api = createLocalApi({ store, token: "test-token", schedule: false });
    const req = (method: string, path: string, body?: unknown) =>
      api.dispatchBusiness(
        new Request(`http://127.0.0.1:17890${path}`, {
          method,
          headers: body !== undefined ? { "Content-Type": "application/json" } : {},
          body: body !== undefined ? JSON.stringify(body) : undefined,
        }),
        { deviceId: "local", requestId: ulid(), requireRevision: false },
      );

    try {
      const initialRes = await req("GET", "/v1/mail/oauth/config");
      expect(initialRes.status).toBe(200);
      const initial = (await initialRes.json()) as { oauth_google: { configured: boolean; source: string; client_id: string | null; has_client_secret: boolean } };
      expect(initial.oauth_google.source === "none" || initial.oauth_google.source === "env").toBe(true);

      const saveRes = await req("PATCH", "/v1/mail/oauth/config", {
        provider: "oauth_google",
        client_id: "123456.apps.googleusercontent.com",
        client_secret: "GOCSPX-test-secret",
      });
      expect(saveRes.status).toBe(200);
      const saved = (await saveRes.json()) as { oauth_google: { configured: boolean; source: string; client_id: string | null; has_client_secret: boolean } };
      expect(saved.oauth_google).toEqual({
        configured: true,
        source: "saved",
        client_id: "123456.apps.googleusercontent.com",
        has_client_secret: true,
      });
      expect(await keys.get(MAIL_OAUTH_GOOGLE_SECRET_KEYCHAIN_NAME)).toBe("GOCSPX-test-secret");

      // Starting Google OAuth without passing client_id picks up the saved config automatically
      // and asks Google to show the account picker (`select_account consent`) for multi-account setups.
      const startRes = await req("POST", "/v1/mail/oauth/start", { provider: "oauth_google" });
      expect(startRes.status).toBe(200);
      const flow = (await startRes.json()) as { id: string; auth_url: string; status: string };
      expect(flow.status).toBe("pending");
      expect(flow.auth_url).toContain("https://accounts.google.com/o/oauth2/v2/auth");
      expect(flow.auth_url).toContain("client_id=123456.apps.googleusercontent.com");
      expect(flow.auth_url).toContain("openid");
      expect(new URL(flow.auth_url).searchParams.get("prompt")).toBe("select_account consent");

      // Reconnecting a specific account passes login_hint and skips the account chooser.
      const reconnectRes = await req("POST", "/v1/mail/oauth/start", { provider: "oauth_google", login_hint: "second@gmail.com" });
      expect(reconnectRes.status).toBe(200);
      const reconnectFlow = (await reconnectRes.json()) as { id: string; auth_url: string };
      expect(new URL(reconnectFlow.auth_url).searchParams.get("login_hint")).toBe("second@gmail.com");
      expect(new URL(reconnectFlow.auth_url).searchParams.get("prompt")).toBe("consent");
      await req("POST", `/v1/mail/oauth/cancel/${reconnectFlow.id}`, {});

      const cancelRes = await req("POST", `/v1/mail/oauth/cancel/${flow.id}`, {});
      expect(cancelRes.status).toBe(200);
      const statusRes = await req("GET", `/v1/mail/oauth/status/${flow.id}`);
      expect(statusRes.status).toBe(200);
      expect(((await statusRes.json()) as { status: string }).status).toBe("failed");

      // Clearing client_id clears the Keychain secret as well.
      const clearRes = await req("PATCH", "/v1/mail/oauth/config", {
        provider: "oauth_google",
        client_id: null,
      });
      expect(clearRes.status).toBe(200);
      expect(await keys.get(MAIL_OAUTH_GOOGLE_SECRET_KEYCHAIN_NAME)).toBeNull();
    } finally {
      await api.mail.close();
      store.close();
    }
  });

  test("extractProfileFromIdToken parses email and display name", () => {
    const header = Buffer.from(JSON.stringify({ alg: "RS256" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify({ email: "alice@gmail.com", name: "Alice Chen" })).toString("base64url");
    expect(extractProfileFromIdToken(`${header}.${payload}.sig`)).toEqual({
      email: "alice@gmail.com",
      name: "Alice Chen",
    });
  });

  test("delivers mail notifications through desktop scheduler, keeps Dock badge clean, and resolves click to mail thread", async () => {
    const store = new Store({ filename: ":memory:", endpointKey: memoryKeyStore() });
    const api = createLocalApi({ store, token: "test-token", schedule: false, policyV1: true });
    const req = (method: string, path: string, body?: unknown) =>
      api.dispatchBusiness(
        new Request(`http://127.0.0.1:17890${path}`, {
          method,
          headers: body !== undefined ? { "Content-Type": "application/json" } : {},
          body: body !== undefined ? JSON.stringify(body) : undefined,
        }),
        { deviceId: "local", requestId: ulid(), requireRevision: false },
      );

    try {
      // Enable desktop notifications with reply_excerpt preview.
      store.updateNotificationDevice("desktop", { if_revision: 0, enabled: true, preview: "reply_excerpt" });
      expect(store.getNotificationPolicy().categories.mail).toBe(true);

      const accRes = await req("POST", "/v1/mail/accounts", {
        email: "notify@163.com",
        provider_preset: "163",
        notify_mode: "all",
        credential: "secret",
      });
      expect(accRes.status).toBe(201);
      const acc = (await accRes.json()) as { id: string; notify_mode: string };
      expect(acc.notify_mode).toBe("all");

      // Create a due mail reminder in the past; supervisor.tick() triggers a `mail` notification.
      const past = new Date(Date.now() - 60_000).toISOString();
      store.createMailReminder({
        account_id: acc.id,
        message_id: "m_rem_1",
        thread_id: "thr_notify_1",
        subject: "Quarterly report ready",
        from_label: "Alice",
        remind_at: past,
      });
      await api.mail.tick();

      // ADR 0125 Decision 5: unread mail notifications do NOT inflate Dock badge attention_count.
      expect(store.getNotificationSummary().attention_count).toBe(0);
      expect(store.getNotificationSummary().unread_count).toBe(1);

      // Desktop claim delivers the mail notification after the 2s batching window.
      const claimRes = await req("POST", "/v1/notifications/desktop/claim", { owner_id: "owner-123456789012", permission: "granted" });
      // Age the created_at past BATCHING_WINDOW_MS so immediate claim succeeds deterministically.
      store.db.run(`UPDATE notifications SET created_at = ? WHERE kind = 'mail'`, [new Date(Date.now() - 5_000).toISOString()]);
      expect(claimRes.status).toBe(204);

      const claimedRes = await req("POST", "/v1/notifications/desktop/claim", { owner_id: "owner-123456789012", permission: "granted" });
      expect(claimedRes.status).toBe(200);
      const claimed = (await claimedRes.json()) as {
        click_ref: string;
        title: string;
        body: string;
        identifier: string;
      };
      expect(claimed.title).toContain("Alice");
      expect(claimed.body).toContain("Quarterly report ready");
      expect(claimed.identifier).toBe("mail:thr_notify_1");

      // Clicking the notification resolves to the mail thread target.
      const clickRes = await req("GET", `/v1/notifications/desktop/click/${claimed.click_ref}`);
      expect(clickRes.status).toBe(200);
      expect(await clickRes.json()).toEqual({
        open_inbox: false,
        target: { mail_account_id: acc.id, mail_thread_id: "thr_notify_1" },
      });

      // Opening the thread marks its mail notifications read and desktop reconcile removes its banner.
      const threadRes = await req("GET", "/v1/mail/threads/thr_notify_1");
      expect(threadRes.status).toBe(200);
      expect(store.getNotificationSummary().unread_count).toBe(0);
      const recRes = await req("POST", "/v1/notifications/desktop/reconcile", { identifiers: ["mail:thr_notify_1"] });
      expect(recRes.status).toBe(200);
      expect(await recRes.json()).toEqual({ remove_identifiers: ["mail:thr_notify_1"] });

      // Toggling `categories.mail` off via PATCH /v1/notification-policy suppresses future mail alerts.
      const policy = store.getNotificationPolicy();
      const patchRes = await req("PATCH", "/v1/notification-policy", {
        if_revision: policy.revision,
        categories: { mail: false },
      });
      expect(patchRes.status).toBe(200);
      expect(((await patchRes.json()) as { categories: { mail: boolean } }).categories.mail).toBe(false);
    } finally {
      await api.mail.close();
      store.close();
    }
  });

  test("mark-all-read clears unread across All Inboxes, per-account Inbox, individual category folders, and Smart Mailboxes", async () => {
    const store = new Store({ filename: ":memory:", endpointKey: memoryKeyStore() });
    const api = createLocalApi({ store, token: "test-token", schedule: false });
    const req = (method: string, path: string, body?: unknown) =>
      api.dispatchBusiness(
        new Request(`http://127.0.0.1:17890${path}`, {
          method,
          headers: body !== undefined ? { "Content-Type": "application/json" } : {},
          body: body !== undefined ? JSON.stringify(body) : undefined,
        }),
        { deviceId: "local", requestId: ulid(), requireRevision: false },
      );

    try {
      const a1 = (await (await req("POST", "/v1/mail/accounts", { email: "work@example.com", label: "Work", provider_preset: "gmail", credential: "pw1" })).json()) as { id: string };
      const a2 = (await (await req("POST", "/v1/mail/accounts", { email: "home@example.com", label: "Home", provider_preset: "icloud", credential: "pw2" })).json()) as { id: string };
      const a3 = (await (await req("POST", "/v1/mail/accounts", { email: "off@example.com", label: "Disabled", provider_preset: "qq", enabled: false, credential: "pw3" })).json()) as { id: string };

      const cache = api.mail.getCache();
      const f1Inbox = cache.upsertFolder({ id: ulid(), account_id: a1.id, path: "INBOX", delimiter: "/", name: "Inbox", special_use: "inbox", uid_validity: 10 });
      const f1Promo = cache.upsertFolder({ id: ulid(), account_id: a1.id, path: "INBOX/Promotions", delimiter: "/", name: "Promotions", special_use: "custom", uid_validity: 11 });
      const f2Inbox = cache.upsertFolder({ id: ulid(), account_id: a2.id, path: "INBOX", delimiter: "/", name: "Inbox", special_use: "inbox", uid_validity: 20 });
      const f2Junk = cache.upsertFolder({ id: ulid(), account_id: a2.id, path: "Junk", delimiter: "/", name: "Junk", special_use: "junk", uid_validity: 21 });
      const f3Inbox = cache.upsertFolder({ id: ulid(), account_id: a3.id, path: "INBOX", delimiter: "/", name: "Inbox", special_use: "inbox", uid_validity: 30 });

      const seedMsg = (accountId: string, folderId: string, folderRole: "inbox" | "custom" | "junk", uid: number, subject: string, isUnread = true) => {
        const id = ulid();
        cache.upsertMessage({
          id,
          account_id: accountId,
          folder_id: folderId,
          folder_role: folderRole,
          uid,
          message_id: `<${id}@example.com>`,
          thread_id: `thr_${id}`,
          from: [{ name: "Sender", address: "sender@example.com" }],
          to: [{ name: "Me", address: "me@example.com" }],
          cc: [],
          bcc: [],
          reply_to: [],
          subject,
          snippet: subject,
          date_ms: Date.now() - uid * 1000,
          size: 128,
          is_unread: isUnread,
          is_flagged: false,
          flag_color: null,
          is_answered: false,
          is_forwarded: false,
          is_muted: false,
          has_attachments: false,
          smime_state: "none",
          text_body: subject,
          html_body: null,
          has_remote_images: false,
          raw_headers: [],
          body_fetched: true,
        });
        return id;
      };

      seedMsg(a1.id, f1Inbox.id, "inbox", 101, "Work inbox 1");
      seedMsg(a1.id, f1Inbox.id, "inbox", 102, "Work inbox 2");
      seedMsg(a1.id, f1Inbox.id, "inbox", 103, "Work inbox already read", false);
      seedMsg(a1.id, f1Promo.id, "custom", 201, "Promo deal 1");
      seedMsg(a1.id, f1Promo.id, "custom", 202, "Promo deal 2");
      seedMsg(a2.id, f2Inbox.id, "inbox", 301, "Home inbox 1");
      seedMsg(a2.id, f2Junk.id, "junk", 401, "Spam 1");
      seedMsg(a3.id, f3Inbox.id, "inbox", 501, "Disabled account inbox");

      // Validation errors
      expect((await req("POST", "/v1/mail/messages/mark-all-read", {})).status).toBe(422);
      expect((await req("POST", "/v1/mail/messages/mark-all-read", { view: "unified:bogus" })).status).toBe(422);
      expect((await req("POST", "/v1/mail/messages/mark-all-read", { smart_mailbox_id: ulid() })).status).toBe(404);

      // 1. Mark all read in a single account's custom category folder
      const promoRes = await req("POST", "/v1/mail/messages/mark-all-read", { account_id: a1.id, folder_id: f1Promo.id });
      expect(promoRes.status).toBe(200);
      expect(await promoRes.json()).toEqual({ ok: true, count: 2 });
      expect(cache.getFolder(f1Promo.id)?.unread_count).toBe(0);
      expect(cache.getFolder(f1Inbox.id)?.unread_count).toBe(2);
      expect(cache.getFolder(f2Inbox.id)?.unread_count).toBe(1);

      // 2. Mark all read in a single account's Inbox (unified:inbox + account_id)
      const workInboxRes = await req("POST", "/v1/mail/messages/mark-all-read", { view: "unified:inbox", account_id: a1.id });
      expect(workInboxRes.status).toBe(200);
      expect(await workInboxRes.json()).toEqual({ ok: true, count: 2 });
      expect(cache.getFolder(f1Inbox.id)?.unread_count).toBe(0);
      expect(cache.getFolder(f2Inbox.id)?.unread_count).toBe(1);

      // Pending IMAP ops were enqueued for Work's folders with the exact UIDs
      const pendingWork = store.listMailPendingOps(a1.id);
      expect(pendingWork.length).toBe(2);
      expect(pendingWork.map((p) => p.uids.sort((x, y) => x - y))).toEqual([
        [201, 202],
        [101, 102],
      ]);

      // 3. Mark all read in All Inboxes (unified:inbox): clears enabled accounts' inboxes, skips disabled accounts & Junk
      seedMsg(a1.id, f1Inbox.id, "inbox", 104, "Work inbox new");
      const allInboxRes = await req("POST", "/v1/mail/messages/mark-all-read", { view: "unified:inbox" });
      expect(allInboxRes.status).toBe(200);
      expect(await allInboxRes.json()).toEqual({ ok: true, count: 2 });
      expect(cache.getFolder(f1Inbox.id)?.unread_count).toBe(0);
      expect(cache.getFolder(f2Inbox.id)?.unread_count).toBe(0);
      expect(cache.getFolder(f2Junk.id)?.unread_count).toBe(1);
      expect(cache.getFolder(f3Inbox.id)?.unread_count).toBe(1);

      // Repeating when already 0 unread returns count 0 cleanly
      const noopRes = await req("POST", "/v1/mail/messages/mark-all-read", { view: "unified:inbox" });
      expect(noopRes.status).toBe(200);
      expect(await noopRes.json()).toEqual({ ok: true, count: 0 });

      // UID range compaction helper
      expect(compressUidSet([10, 1, 2, 3, 5, 7, 8, 9, 3])).toBe("1:3,5,7:10");
      expect(compressUidSet([])).toBe("");
    } finally {
      await api.mail.close();
      store.close();
    }
  });

  test("remote route whitelist admits complete mobile mail routes while rejecting malformed payloads", () => {
    expect(() =>
      validateBusiness({
        method: "GET",
        path: "/v1/mail/threads",
        query: { view: "unified:inbox", unread: "1" },
      } as never),
    ).not.toThrow();

    expect(() =>
      validateBusiness({
        method: "POST",
        path: "/v1/mail/accounts",
        body: { email: "x@y.com" },
      } as never),
    ).not.toThrow();

    expect(() =>
      validateBusiness({
        method: "POST",
        path: "/v1/mail/accounts",
        body: { label: "missing-email" },
      } as never),
    ).toThrow();

    expect(() =>
      validateBusiness({
        method: "PUT",
        path: `/v1/mail/accounts/${ulid()}/grants`,
        body: { surface: "bot", can_read: false, send_without_card: false },
      } as never),
    ).not.toThrow();

    expect(() =>
      validateBusiness({
        method: "POST",
        path: `/v1/mail/action-requests/${ulid()}/approve`,
        body: { content_sha256: "abc123" },
      } as never),
    ).not.toThrow();
  });

  test("mail grants API enforces desktop-only widening, remote tighten-only, and hash-verified action-request approval (ADR 0126)", async () => {
    const store = new Store({ filename: ":memory:", endpointKey: memoryKeyStore() });
    const api = createLocalApi({ store, token: "test-token", schedule: false });
    const call = (deviceId: string, method: string, path: string, body?: unknown) =>
      api.dispatchBusiness(
        new Request(`http://127.0.0.1:17890${path}`, {
          method,
          headers: body !== undefined ? { "Content-Type": "application/json" } : {},
          body: body !== undefined ? JSON.stringify(body) : undefined,
        }),
        { deviceId, requestId: ulid(), requireRevision: false },
      );

    try {
      const accRes = await call("local", "POST", "/v1/mail/accounts", {
        email: "ops@company.com",
        provider_preset: "custom",
        imap: { host: "imap.company.com", port: 993, tls: "tls", username: "ops@company.com" },
        smtp: { host: "smtp.company.com", port: 465, tls: "tls", username: "ops@company.com" },
        credential: "pw",
      });
      const acc = (await accRes.json()) as { id: string };

      // Desktop grants read + compose + auto-send allowlist
      const grantRes = await call("local", "PUT", `/v1/mail/accounts/${acc.id}/grants`, {
        surface: "project",
        can_read: true,
        can_compose: true,
        scope_mode: "selected",
        scope_ids: ["/repo/a", "/repo/b"],
        send_without_card: true,
        send_allowlist: ["@company.com"],
        send_hourly_limit: 15,
      });
      expect(grantRes.status).toBe(200);

      // Remote phone CANNOT widen or add allowlist entry (403 remote_tighten_only)
      const badRemote = await call("phone_1", "PUT", `/v1/mail/accounts/${acc.id}/grants`, {
        surface: "project",
        can_manage: true,
      });
      expect(badRemote.status).toBe(403);

      // Remote phone CAN tighten / revoke
      const okRemote = await call("phone_1", "PUT", `/v1/mail/accounts/${acc.id}/grants`, {
        surface: "project",
        send_without_card: false,
        scope_ids: ["/repo/a"],
      });
      expect(okRemote.status).toBe(200);
      const tightened = (await okRemote.json()) as { send_without_card: boolean; scope_ids: string[] };
      expect(tightened.send_without_card).toBe(false);
      expect(tightened.scope_ids).toEqual(["/repo/a"]);

      // Create draft + pending action request -> approve via HTTP with matching SHA-256
      const draftRes = await call("local", "POST", "/v1/mail/drafts", {
        account_id: acc.id,
        to: [{ name: "", address: "team@company.com" }],
        subject: "Deploy done",
        text_body: "All checks green",
      });
      const draft = (await draftRes.json()) as { id: string };
      const { computeDraftSendHash } = await import("./store/mail-action-requests");
      const sha = computeDraftSendHash(store.getMailOutboxItem(draft.id), { op: "send", scheduled_at: null });
      const pending = store.createMailActionRequest({
        account_id: acc.id,
        action_kind: "send",
        draft_id: draft.id,
        payload: { op: "send", draft_id: draft.id, scheduled_at: null },
        content_sha256: sha,
        source_surface: "project",
        source_session_id: "sess_1",
        source_actor_id: "/repo/a",
        summary: "Send Deploy done",
      });

      const listReqs = await call("local", "GET", "/v1/mail/action-requests?status=pending");
      expect(listReqs.status).toBe(200);
      expect(((await listReqs.json()) as { items: Array<{ id: string }> }).items.some((r) => r.id === pending.id)).toBe(true);

      // Wrong SHA fails with 409 (non-receipt route throws HttpError caught by api.fetch)
      await expect(
        call("local", "POST", `/v1/mail/action-requests/${pending.id}/approve`, {
          content_sha256: "000000000000",
        }),
      ).rejects.toMatchObject({ status: 409, code: "hash_mismatch" });

      // Correct SHA succeeds and submits draft
      const okApprove = await call("local", "POST", `/v1/mail/action-requests/${pending.id}/approve`, {
        content_sha256: sha,
      });
      expect(okApprove.status).toBe(200);
      expect(store.getMailOutboxItem(draft.id).state).toBe("undo_wait");
    } finally {
      await api.mail.close();
      store.close();
    }
  });
});
