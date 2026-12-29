/**
 * Local & remote API routes for the integrated mail client (ADR 0125).
 * Synchronous mutations (accounts, drafts, outbox transitions, batch ops, rules, smart boxes,
 * VIPs, signatures, reminders, blocked senders, preferences) return synchronously so they participate
 * in request receipts; async network/worker operations are listed in `isNonReceiptPath`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  MAIL_PROVIDER_PRESETS,
  MAIL_UNIFIED_VIEWS,
  isMailFlagColor,
  toMailOutboxEventSummary,
  type MailBatchOp,
  type MailFlagColor,
  type MailOutboxState,
} from "@real-bot/protocol";
import { HttpError } from "../../errors";
import { emptyResponse, jsonResponse, matchPath } from "../../http";
import { isoNow, ulid } from "../../ids";
import { buildMimeMessage } from "../../mail/mime";
import { envOAuthDefaults } from "../../mail/oauth";
import { extractPkcs12, inspectX509Certificate } from "../../mail/smime";
import type { CreateMailAccountInput, PatchMailAccountInput } from "../../store/mail-accounts";
import type { CreateDraftInput, PatchDraftInput } from "../../store/mail-outbox";
import type { RouteCtx } from "../route-ctx";

export function mailRoutes(ctx: RouteCtx): Response | Promise<Response> | null {
  const { store, mail, method, path, url, input, publish } = ctx;
  if (!path.startsWith("/v1/mail")) return null;
  const body = (input.body ?? {}) as Record<string, unknown>;
  const now = isoNow();

  // Presets & Preferences -------------------------------------------------------------------
  if (method === "GET" && path === "/v1/mail/presets") {
    return jsonResponse({ items: MAIL_PROVIDER_PRESETS }, 200, null);
  }
  if (method === "GET" && path === "/v1/mail/preferences") {
    return jsonResponse(store.getMailPreferences(), 200, null);
  }
  if (method === "PATCH" && path === "/v1/mail/preferences") {
    const prefs = store.patchMailPreferences(body as Parameters<typeof store.patchMailPreferences>[0]);
    publish({ event: "mail.meta.changed", occurred_at: now, area: "preferences" });
    return jsonResponse(prefs, 200, null);
  }

  // Accounts --------------------------------------------------------------------------------
  if (method === "GET" && path === "/v1/mail/accounts") {
    return store.listMailAccountsHydrated().then((items) => jsonResponse({ items }, 200, null));
  }
  if (method === "POST" && path === "/v1/mail/accounts") {
    const oauthFlowId = typeof body.oauth_flow_id === "string" ? body.oauth_flow_id : null;
    let credential = typeof body.credential === "string" ? body.credential : undefined;
    if (oauthFlowId && !credential) {
      const consumed = mail.oauth.consumeCredential(oauthFlowId);
      if (!consumed) throw new HttpError(409, "oauth_not_ready", "OAuth authorization has not completed");
      credential = consumed;
    }
    const created = store.createMailAccountSync({ ...(body as unknown as CreateMailAccountInput), credential });
    publish({ event: "mail.account.upsert", occurred_at: now, ...created });
    return jsonResponse(created, 201, null);
  }

  const accTest = matchPath(path, "/v1/mail/accounts/:id/test");
  if (method === "POST" && accTest) {
    const account = store.getMailAccount(accTest.id!);
    const overrideSecret = typeof body.credential === "string" && body.credential.length > 0 ? body.credential : undefined;
    return mail
      .testAccount(account, overrideSecret)
      .then((res) => jsonResponse(res, 200, null))
      .catch((err) => jsonResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }, 200, null));
  }

  const accSync = matchPath(path, "/v1/mail/accounts/:id/sync");
  if (method === "POST" && accSync) {
    store.getMailAccount(accSync.id!);
    if (url.searchParams.get("wait") === "1") {
      return mail.syncAccount(accSync.id!).then((res) => jsonResponse(res, 200, null));
    }
    const started = mail.syncAccountInBackground(accSync.id!);
    return jsonResponse({ started }, 202, null);
  }

  const accMatch = matchPath(path, "/v1/mail/accounts/:id");
  if (accMatch) {
    if (method === "GET") return jsonResponse(store.getMailAccount(accMatch.id!), 200, null);
    if (method === "PATCH") {
      const oauthFlowId = typeof body.oauth_flow_id === "string" ? body.oauth_flow_id : null;
      let credential = typeof body.credential === "string" ? body.credential : undefined;
      if (oauthFlowId && !credential) {
        const consumed = mail.oauth.consumeCredential(oauthFlowId);
        if (!consumed) throw new HttpError(409, "oauth_not_ready", "OAuth authorization has not completed");
        credential = consumed;
      }
      const updated = store.patchMailAccountSync(accMatch.id!, { ...(body as unknown as PatchMailAccountInput), ...(credential !== undefined ? { credential } : {}) });
      publish({ event: "mail.account.upsert", occurred_at: now, ...updated });
      return jsonResponse(updated, 200, null);
    }
    if (method === "DELETE") {
      store.deleteMailAccountSync(accMatch.id!);
      mail.getCache().deleteAccountCache(accMatch.id!);
      publish({ event: "mail.account.removed", occurred_at: now, id: accMatch.id! });
      return emptyResponse(204, null);
    }
  }

  // OAuth2 PKCE Flows & Saved OAuth App Config ----------------------------------------------
  const buildOAuthConfigResponse = (savedGoogle: { client_id: string | null; has_client_secret: boolean }) => {
    const envGoogle = envOAuthDefaults("oauth_google");
    const envMs = envOAuthDefaults("oauth_microsoft");
    const googleFromSaved = Boolean(savedGoogle.client_id);
    const googleFromEnv = !googleFromSaved && Boolean(envGoogle.clientId);
    return {
      oauth_google: {
        configured: googleFromSaved || googleFromEnv,
        source: googleFromSaved ? ("saved" as const) : googleFromEnv ? ("env" as const) : ("none" as const),
        client_id: googleFromSaved ? savedGoogle.client_id : googleFromEnv ? envGoogle.clientId : null,
        has_client_secret: googleFromSaved ? savedGoogle.has_client_secret : Boolean(envGoogle.clientSecret),
      },
      oauth_microsoft: {
        configured: Boolean(envMs.clientId),
        source: envMs.clientId ? ("env" as const) : ("none" as const),
        client_id: envMs.clientId || null,
        has_client_secret: Boolean(envMs.clientSecret),
      },
    };
  };

  if (method === "GET" && path === "/v1/mail/oauth/config") {
    return store.getSavedGoogleOAuthAppHydrated().then((savedGoogle) =>
      jsonResponse(buildOAuthConfigResponse(savedGoogle), 200, null),
    );
  }

  if (method === "PATCH" && path === "/v1/mail/oauth/config") {
    const provider = body.provider ?? "oauth_google";
    if (provider !== "oauth_google") {
      throw new HttpError(422, "invalid_args", "only oauth_google saved config is supported");
    }
    const clientId = "client_id" in body ? (typeof body.client_id === "string" ? body.client_id : null) : undefined;
    const clientSecret = "client_secret" in body ? (typeof body.client_secret === "string" ? body.client_secret : null) : undefined;
    const saved = store.setSavedGoogleOAuthAppSync({ client_id: clientId, client_secret: clientSecret });
    publish({ event: "mail.meta.changed", occurred_at: now, area: "preferences" });
    return jsonResponse(buildOAuthConfigResponse(saved), 200, null);
  }

  if (method === "POST" && path === "/v1/mail/oauth/start") {
    const provider = body.provider;
    if (provider !== "oauth_google" && provider !== "oauth_microsoft") {
      throw new HttpError(422, "invalid_args", "provider must be oauth_google or oauth_microsoft");
    }
    const explicitClientId = typeof body.client_id === "string" && body.client_id.trim() ? body.client_id.trim() : undefined;
    const explicitClientSecret = typeof body.client_secret === "string" && body.client_secret.trim() ? body.client_secret.trim() : undefined;
    const loginHint = typeof body.login_hint === "string" ? body.login_hint : undefined;
    return (async () => {
      let resolvedClientId = explicitClientId;
      let resolvedClientSecret = explicitClientSecret;
      if (provider === "oauth_google" && (!resolvedClientId || !resolvedClientSecret)) {
        const saved = await store.getSavedGoogleOAuthAppHydrated();
        if (!resolvedClientId && saved.client_id) resolvedClientId = saved.client_id;
        if (!resolvedClientSecret && saved.has_client_secret && (!explicitClientId || explicitClientId === saved.client_id)) {
          resolvedClientSecret = (await store.getSavedGoogleOAuthSecret()) ?? undefined;
        }
      }
      try {
        const flow = mail.oauth.start({
          provider,
          clientId: resolvedClientId,
          clientSecret: resolvedClientSecret,
          loginHint,
        });
        return jsonResponse({ id: flow.id, auth_url: flow.authUrl, status: flow.status, expires_at: flow.expiresAt }, 200, null);
      } catch (err) {
        throw new HttpError(422, "oauth_config_missing", err instanceof Error ? err.message : String(err));
      }
    })();
  }
  const oauthStatus = matchPath(path, "/v1/mail/oauth/status/:id");
  if (method === "GET" && oauthStatus) {
    const flow = mail.oauth.get(oauthStatus.id!);
    if (!flow) throw new HttpError(404, "not_found", "OAuth flow not found");
    return jsonResponse(
      { id: flow.id, status: flow.status, email: flow.email ?? null, name: flow.name ?? null, error: flow.error ?? null },
      200,
      null,
    );
  }
  const oauthCancel = matchPath(path, "/v1/mail/oauth/cancel/:id");
  if (method === "POST" && oauthCancel) {
    mail.oauth.cancel(oauthCancel.id!);
    return jsonResponse({ ok: true }, 200, null);
  }

  // Folders ---------------------------------------------------------------------------------
  if (method === "GET" && path === "/v1/mail/folders") {
    const accountId = url.searchParams.get("account_id") ?? undefined;
    return jsonResponse({ items: mail.getCache().listFolders(accountId) }, 200, null);
  }
  if (method === "POST" && path === "/v1/mail/folders") {
    const accountId = String(body.account_id ?? "");
    const folderPath = String(body.path ?? "").trim();
    if (!accountId || !folderPath) throw new HttpError(422, "invalid_args", "account_id and path are required");
    const account = store.getMailAccount(accountId);
    return store.getMailAccountCredential(accountId).then(async (secret) => {
      if (!secret) throw new HttpError(409, "auth_required", "account credentials missing");
      await mail.callWorker({ cmd: "create_folder", account, secret, path: folderPath });
      const created = mail.getCache().upsertFolder({
        id: ulid(),
        account_id: accountId,
        path: folderPath,
        delimiter: "/",
        name: folderPath.split("/").at(-1) ?? folderPath,
        special_use: "custom",
        uid_validity: null,
      });
      publish({ event: "mail.folder.changed", occurred_at: isoNow(), account_id: accountId, folder_ids: [created.id] });
      return jsonResponse(created, 201, null);
    });
  }
  const folderMatch = matchPath(path, "/v1/mail/folders/:id");
  if (folderMatch && (method === "PATCH" || method === "DELETE")) {
    const folder = mail.getCache().getFolder(folderMatch.id!);
    if (!folder) throw new HttpError(404, "not_found", "folder not found");
    const account = store.getMailAccount(folder.account_id);
    return store.getMailAccountCredential(folder.account_id).then(async (secret) => {
      if (!secret) throw new HttpError(409, "auth_required", "account credentials missing");
      if (method === "PATCH") {
        const newPath = String(body.path ?? "").trim();
        if (!newPath) throw new HttpError(422, "invalid_args", "new path is required");
        await mail.callWorker({ cmd: "rename_folder", account, secret, oldPath: folder.path, newPath });
        mail.getCache().db.run("UPDATE folders SET path = ?, name = ? WHERE id = ?", [newPath, newPath.split(folder.delimiter).at(-1) ?? newPath, folder.id]);
        publish({ event: "mail.folder.changed", occurred_at: isoNow(), account_id: folder.account_id, folder_ids: [folder.id] });
        return jsonResponse(mail.getCache().getFolder(folder.id), 200, null);
      }
      await mail.callWorker({ cmd: "delete_folder", account, secret, path: folder.path });
      mail.getCache().clearFolderMessages(folder.id);
      mail.getCache().db.run("DELETE FROM folders WHERE id = ?", [folder.id]);
      publish({ event: "mail.folder.changed", occurred_at: isoNow(), account_id: folder.account_id, folder_ids: [folder.id] });
      return emptyResponse(204, null);
    });
  }

  // Threads & Messages ----------------------------------------------------------------------
  const vipSet = () => new Set(store.listMailVips().map((v) => v.email.toLowerCase()));
  const reminderMap = () => new Map(store.listMailReminders().map((r) => [r.message_id, r.remind_at]));
  const trustedImgSet = () => new Set(store.listTrustedMailImageSenders().map((s) => s.toLowerCase()));

  if (method === "GET" && path === "/v1/mail/threads") {
    const view = url.searchParams.get("view") ?? "unified:inbox";
    const accountId = url.searchParams.get("account_id") ?? undefined;
    const folderId = url.searchParams.get("folder_id") ?? undefined;
    const smartId = url.searchParams.get("smart_mailbox_id") ?? undefined;
    const flagParam = url.searchParams.get("flag_color");
    const smart = smartId ? store.listMailSmartMailboxes().find((s) => s.id === smartId) : undefined;
    const items = mail.getCache().listThreads({
      view: smart ? undefined : view,
      accountId,
      folderId,
      smartFilter: smart?.filter,
      vipEmails: vipSet(),
      reminderMap: reminderMap(),
      onlyUnread: url.searchParams.get("unread") === "1",
      onlyFlagged: url.searchParams.get("flagged") === "1",
      onlyWithAttachments: url.searchParams.get("has_attachment") === "1",
      flagColor: isMailFlagColor(flagParam) ? (flagParam as MailFlagColor) : undefined,
      limit: Number(url.searchParams.get("limit") ?? 80),
      offset: Number(url.searchParams.get("offset") ?? 0),
    });
    return jsonResponse({ items }, 200, null);
  }

  const threadMatch = matchPath(path, "/v1/mail/threads/:id");
  if (method === "GET" && threadMatch) {
    store.markMailNotificationsRead(threadMatch.id!);
    const prefs = store.getMailPreferences();
    const messages = mail.getCache().getThreadMessages(threadMatch.id!, vipSet(), reminderMap(), trustedImgSet(), prefs.block_remote_images);
    return jsonResponse({ thread_id: threadMatch.id!, messages }, 200, null);
  }

  const msgLoadRemote = matchPath(path, "/v1/mail/messages/:id/load-remote-images");
  if (method === "POST" && msgLoadRemote) {
    return mail.callWorker({ cmd: "load_remote_images", messageId: msgLoadRemote.id! }).then((res) => jsonResponse(res, 200, null));
  }

  const msgFetchBody = matchPath(path, "/v1/mail/messages/:id/fetch-body");
  if (method === "POST" && msgFetchBody) {
    const rec = mail.getCache().getMessageByIdRaw(msgFetchBody.id!);
    if (!rec) throw new HttpError(404, "not_found", "message not found");
    return mail.fetchMessageBody(rec.id).then(() => {
      const prefs = store.getMailPreferences();
      return jsonResponse(mail.getCache().getMessageDetail(rec.id, vipSet(), reminderMap(), trustedImgSet(), prefs.block_remote_images), 200, null);
    });
  }

  const msgExport = matchPath(path, "/v1/mail/messages/:id/export.eml");
  if (method === "GET" && msgExport) {
    const prefs = store.getMailPreferences();
    const detail = mail.getCache().getMessageDetail(msgExport.id!, vipSet(), reminderMap(), trustedImgSet(), prefs.block_remote_images);
    if (!detail) throw new HttpError(404, "not_found", "message not found");
    const eml = buildMimeMessage({
      from: detail.from[0] ?? { name: "", address: "unknown@deskfolk.local" },
      to: detail.to,
      cc: detail.cc,
      subject: detail.subject,
      textBody: detail.text_body,
      htmlBody: detail.html_body,
      messageId: detail.message_id,
      date: new Date(detail.date_ms),
    });
    return new Response(Buffer.from(eml), {
      status: 200,
      headers: {
        "Content-Type": "message/rfc822",
        "Content-Disposition": `attachment; filename="${encodeURIComponent(detail.subject || detail.id)}.eml"`,
      },
    });
  }

  if (method === "POST" && path === "/v1/mail/messages/mark-all-read") {
    const view = typeof body.view === "string" && body.view.length > 0 ? body.view : undefined;
    const accountId = typeof body.account_id === "string" && body.account_id.length > 0 ? body.account_id : undefined;
    const folderId = typeof body.folder_id === "string" && body.folder_id.length > 0 ? body.folder_id : undefined;
    const smartId = typeof body.smart_mailbox_id === "string" && body.smart_mailbox_id.length > 0 ? body.smart_mailbox_id : undefined;
    const flagParam = typeof body.flag_color === "string" ? body.flag_color : undefined;
    if (!view && !accountId && !folderId && !smartId) {
      throw new HttpError(422, "invalid_args", "view, account_id, folder_id, or smart_mailbox_id is required");
    }
    if (view && !(MAIL_UNIFIED_VIEWS as readonly string[]).includes(view)) {
      throw new HttpError(422, "invalid_args", `unknown mail view: ${view}`);
    }
    if (flagParam !== undefined && !isMailFlagColor(flagParam)) {
      throw new HttpError(422, "invalid_args", `unknown flag color: ${flagParam}`);
    }
    const smart = smartId ? store.listMailSmartMailboxes().find((s) => s.id === smartId) : undefined;
    if (smartId && !smart) {
      throw new HttpError(404, "not_found", "smart mailbox not found");
    }
    const accounts = store.listMailAccounts();
    const accountSet = new Set(accounts.map((a) => a.id));
    const enabledAccountIds =
      !accountId && !folderId && accounts.length > 0
        ? accounts.filter((a) => a.enabled).map((a) => a.id)
        : undefined;

    const unread = mail.getCache().listUnreadMessageSnapshots({
      view: smart ? undefined : view,
      accountId,
      accountIds: enabledAccountIds,
      folderId,
      smartFilter: smart?.filter,
      vipEmails: vipSet(),
      reminderMap: reminderMap(),
      flagColor: isMailFlagColor(flagParam) ? (flagParam as MailFlagColor) : undefined,
    });
    if (!unread.length) {
      return jsonResponse({ ok: true, count: 0 }, 200, null);
    }

    const byAccountFolder = new Map<
      string,
      {
        accountId: string;
        folderId: string;
        folderPath: string;
        uidValidity: number | null;
        messageIds: string[];
        remoteItems: Array<{ id: string; uid: number }>;
      }
    >();
    const touchedFolders = new Map<string, Set<string>>();
    const touchedThreads = new Set<string>();
    for (const row of unread) {
      if (row.thread_id) touchedThreads.add(row.thread_id);
      const key = `${row.account_id}:${row.folder_id}`;
      const grp = byAccountFolder.get(key) ?? {
        accountId: row.account_id,
        folderId: row.folder_id,
        folderPath: row.folder_path,
        uidValidity: row.uid_validity,
        messageIds: [],
        remoteItems: [],
      };
      grp.messageIds.push(row.id);
      if (row.uid > 0) grp.remoteItems.push({ id: row.id, uid: row.uid });
      byAccountFolder.set(key, grp);
      const fset = touchedFolders.get(row.account_id) ?? new Set<string>();
      fset.add(row.folder_id);
      touchedFolders.set(row.account_id, fset);
    }

    const markReadOp: MailBatchOp = { op: "mark_read" };
    for (const grp of byAccountFolder.values()) {
      mail.getCache().applyLocalFlags(grp.messageIds, { is_unread: false });
      if (grp.remoteItems.length > 0 && accountSet.has(grp.accountId)) {
        const chunkSize = 500;
        for (let i = 0; i < grp.remoteItems.length; i += chunkSize) {
          const chunk = grp.remoteItems.slice(i, i + chunkSize);
          store.enqueueMailPendingOp(
            grp.accountId,
            chunk.map((c) => c.id),
            markReadOp,
            {
              source_folder_path: grp.folderPath,
              uid_validity: grp.uidValidity,
              uids: chunk.map((c) => c.uid),
            },
          );
        }
      }
    }
    for (const threadId of touchedThreads) {
      store.markMailNotificationsRead(threadId);
    }
    for (const [accId, fset] of touchedFolders.entries()) {
      publish({ event: "mail.folder.changed", occurred_at: now, account_id: accId, folder_ids: [...fset] });
    }
    void mail.flushPendingOps().catch(() => undefined);
    return jsonResponse({ ok: true, count: unread.length }, 200, null);
  }

  const msgMatch = matchPath(path, "/v1/mail/messages/:id");
  if (method === "GET" && msgMatch) {
    const prefs = store.getMailPreferences();
    const detail = mail.getCache().getMessageDetail(msgMatch.id!, vipSet(), reminderMap(), trustedImgSet(), prefs.block_remote_images);
    if (!detail) throw new HttpError(404, "not_found", "message not found");
    return jsonResponse(detail, 200, null);
  }

  if (method === "POST" && path === "/v1/mail/messages/batch") {
    const messageIds = Array.isArray(body.message_ids) ? body.message_ids.filter((x): x is string => typeof x === "string") : [];
    const op = body.op as MailBatchOp | undefined;
    if (!messageIds.length || !op || typeof op.op !== "string") {
      throw new HttpError(422, "invalid_args", "message_ids and op are required");
    }
    // Snapshot source folder path, UIDVALIDITY, and real UIDs BEFORE applying optimistic local moves/deletes.
    const byAccountFolder = new Map<
      string,
      { accountId: string; folderId: string; folderPath: string; uidValidity: number | null; messageIds: string[]; uids: number[] }
    >();
    const touchedFolders = new Map<string, Set<string>>();
    const touchedThreads = new Set<string>();
    for (const id of messageIds) {
      const snap = mail.getCache().getMessageSnapshot(id);
      if (!snap) continue;
      const raw = mail.getCache().getMessageByIdRaw(id);
      if (raw?.thread_id) touchedThreads.add(raw.thread_id);
      const key = `${snap.account_id}:${snap.folder_id}`;
      const grp = byAccountFolder.get(key) ?? {
        accountId: snap.account_id,
        folderId: snap.folder_id,
        folderPath: snap.folder_path,
        uidValidity: snap.uid_validity,
        messageIds: [],
        uids: [],
      };
      grp.messageIds.push(id);
      if (snap.uid > 0) grp.uids.push(snap.uid);
      byAccountFolder.set(key, grp);
      const fset = touchedFolders.get(snap.account_id) ?? new Set<string>();
      fset.add(snap.folder_id);
      touchedFolders.set(snap.account_id, fset);
    }
    for (const grp of byAccountFolder.values()) {
      applyOptimisticBatchOp(mail.getCache(), grp.accountId, grp.messageIds, op);
      if (op.op !== "mute_thread" && grp.uids.length > 0) {
        store.enqueueMailPendingOp(grp.accountId, grp.messageIds, op, {
          source_folder_path: grp.folderPath,
          uid_validity: grp.uidValidity,
          uids: grp.uids,
        });
      }
    }
    if (
      op.op === "mark_read" ||
      op.op === "archive" ||
      op.op === "move_trash" ||
      op.op === "mark_junk" ||
      op.op === "delete_forever"
    ) {
      for (const threadId of touchedThreads) {
        store.markMailNotificationsRead(threadId);
      }
    }
    for (const [accountId, fset] of touchedFolders.entries()) {
      publish({ event: "mail.folder.changed", occurred_at: now, account_id: accountId, folder_ids: [...fset] });
    }
    void mail.flushPendingOps().catch(() => undefined);
    return jsonResponse({ ok: true, count: messageIds.length }, 200, null);
  }

  // Attachments -----------------------------------------------------------------------------
  const attMatch = matchPath(path, "/v1/mail/attachments/:id");
  if (method === "GET" && attMatch) {
    const att = mail.getCache().getAttachmentRecord(attMatch.id!);
    if (!att || !att.local_path || !existsSync(att.local_path)) {
      throw new HttpError(404, "not_found", "attachment not cached");
    }
    return new Response(Bun.file(att.local_path), {
      status: 200,
      headers: {
        "Content-Type": att.mime_type || "application/octet-stream",
        "Content-Disposition": `attachment; filename="${encodeURIComponent(att.filename)}"`,
      },
    });
  }

  // Search & Contacts -----------------------------------------------------------------------
  if (method === "GET" && path === "/v1/mail/search") {
    const q = url.searchParams.get("q") ?? "";
    const accountId = url.searchParams.get("account_id") ?? undefined;
    const limit = Number(url.searchParams.get("limit") ?? 80);
    const items = mail.getCache().searchMessages(q, { accountId, limit, vipEmails: vipSet(), reminderMap: reminderMap() });
    return jsonResponse({ items }, 200, null);
  }
  if (method === "GET" && path === "/v1/mail/contacts") {
    const q = url.searchParams.get("q") ?? "";
    return jsonResponse({ items: mail.getCache().suggestContacts(q, 20) }, 200, null);
  }

  // Outbox & Drafts -------------------------------------------------------------------------
  if (method === "GET" && path === "/v1/mail/outbox") {
    const accountId = url.searchParams.get("account_id") ?? undefined;
    const stateParam = url.searchParams.get("states");
    const states = stateParam ? (stateParam.split(",") as MailOutboxState[]) : undefined;
    return jsonResponse({ items: store.listMailOutbox({ account_id: accountId, states }) }, 200, null);
  }
  if (method === "POST" && path === "/v1/mail/drafts") {
    const item = store.createMailDraft(body as unknown as CreateDraftInput);
    publish({ event: "mail.outbox.upsert", occurred_at: now, ...toMailOutboxEventSummary(item) });
    return jsonResponse(item, 201, null);
  }
  const draftSend = matchPath(path, "/v1/mail/drafts/:id/send");
  if (method === "POST" && draftSend) {
    const item = store.submitMailDraft(draftSend.id!, {
      scheduled_at: typeof body.scheduled_at === "string" ? body.scheduled_at : null,
      skip_undo: body.skip_undo === true,
    });
    publish({ event: "mail.outbox.upsert", occurred_at: now, ...toMailOutboxEventSummary(item) });
    if (item.state === "queued") void mail.tick().catch(() => undefined);
    return jsonResponse(item, 200, null);
  }
  const draftMatch = matchPath(path, "/v1/mail/drafts/:id");
  if (draftMatch) {
    if (method === "GET") return jsonResponse(store.getMailOutboxItem(draftMatch.id!), 200, null);
    if (method === "PATCH") {
      const item = store.patchMailDraft(draftMatch.id!, body as unknown as PatchDraftInput);
      publish({ event: "mail.outbox.upsert", occurred_at: now, ...toMailOutboxEventSummary(item) });
      return jsonResponse(item, 200, null);
    }
    if (method === "DELETE") {
      store.deleteMailOutboxItem(draftMatch.id!);
      publish({ event: "mail.outbox.removed", occurred_at: now, id: draftMatch.id! });
      return emptyResponse(204, null);
    }
  }
  const outboxUndo = matchPath(path, "/v1/mail/outbox/:id/undo");
  if (method === "POST" && outboxUndo) {
    const item = store.undoMailSend(outboxUndo.id!);
    publish({ event: "mail.outbox.upsert", occurred_at: now, ...toMailOutboxEventSummary(item) });
    return jsonResponse(item, 200, null);
  }
  const outboxResched = matchPath(path, "/v1/mail/outbox/:id/reschedule");
  if (method === "POST" && outboxResched) {
    const item = store.rescheduleMailOutbox(outboxResched.id!, String(body.scheduled_at ?? ""));
    publish({ event: "mail.outbox.upsert", occurred_at: now, ...toMailOutboxEventSummary(item) });
    return jsonResponse(item, 200, null);
  }
  const outboxRetry = matchPath(path, "/v1/mail/outbox/:id/retry");
  if (method === "POST" && outboxRetry) {
    // Your own press: sending again a mail that may have gone out is yours to decide.
    const item = store.retryMailOutbox(outboxRetry.id!, { forceAmbiguous: true });
    publish({ event: "mail.outbox.upsert", occurred_at: now, ...toMailOutboxEventSummary(item) });
    void mail.tick().catch(() => undefined);
    return jsonResponse(item, 200, null);
  }

  // Rules, Smart Mailboxes, VIPs, Signatures, Reminders, Blocked, Trusted Images -----------
  if (path === "/v1/mail/rules") {
    if (method === "GET") return jsonResponse({ items: store.listMailRules() }, 200, null);
    if (method === "POST") {
      const rule = store.upsertMailRule(body as Parameters<typeof store.upsertMailRule>[0]);
      publish({ event: "mail.meta.changed", occurred_at: now, area: "rules" });
      return jsonResponse(rule, 201, null);
    }
  }
  const ruleMatch = matchPath(path, "/v1/mail/rules/:id");
  if (ruleMatch && method === "DELETE") {
    store.deleteMailRule(ruleMatch.id!);
    publish({ event: "mail.meta.changed", occurred_at: now, area: "rules" });
    return emptyResponse(204, null);
  }

  if (path === "/v1/mail/smart-mailboxes") {
    if (method === "GET") return jsonResponse({ items: store.listMailSmartMailboxes() }, 200, null);
    if (method === "POST") {
      const box = store.upsertMailSmartMailbox(body as Parameters<typeof store.upsertMailSmartMailbox>[0]);
      publish({ event: "mail.meta.changed", occurred_at: now, area: "smart_mailboxes" });
      return jsonResponse(box, 201, null);
    }
  }
  const smartMatch = matchPath(path, "/v1/mail/smart-mailboxes/:id");
  if (smartMatch && method === "DELETE") {
    store.deleteMailSmartMailbox(smartMatch.id!);
    publish({ event: "mail.meta.changed", occurred_at: now, area: "smart_mailboxes" });
    return emptyResponse(204, null);
  }

  if (path === "/v1/mail/vips") {
    if (method === "GET") return jsonResponse({ items: store.listMailVips() }, 200, null);
    if (method === "POST") {
      const vip = store.addMailVip(String(body.email ?? ""), String(body.name ?? ""));
      publish({ event: "mail.meta.changed", occurred_at: now, area: "vips" });
      return jsonResponse(vip, 201, null);
    }
  }
  const vipMatch = matchPath(path, "/v1/mail/vips/:id");
  if (vipMatch && method === "DELETE") {
    store.deleteMailVip(decodeURIComponent(vipMatch.id!));
    publish({ event: "mail.meta.changed", occurred_at: now, area: "vips" });
    return emptyResponse(204, null);
  }

  if (path === "/v1/mail/signatures") {
    if (method === "GET") return jsonResponse({ items: store.listMailSignatures() }, 200, null);
    if (method === "POST") {
      const sig = store.upsertMailSignature(body as Parameters<typeof store.upsertMailSignature>[0]);
      publish({ event: "mail.meta.changed", occurred_at: now, area: "signatures" });
      return jsonResponse(sig, 201, null);
    }
  }
  const sigMatch = matchPath(path, "/v1/mail/signatures/:id");
  if (sigMatch && method === "DELETE") {
    store.deleteMailSignature(sigMatch.id!);
    publish({ event: "mail.meta.changed", occurred_at: now, area: "signatures" });
    return emptyResponse(204, null);
  }

  if (path === "/v1/mail/reminders") {
    if (method === "GET") return jsonResponse({ items: store.listMailReminders() }, 200, null);
    if (method === "POST") {
      const rem = store.createMailReminder(body as Parameters<typeof store.createMailReminder>[0]);
      publish({ event: "mail.meta.changed", occurred_at: now, area: "reminders" });
      return jsonResponse(rem, 201, null);
    }
  }
  const remMatch = matchPath(path, "/v1/mail/reminders/:id");
  if (remMatch && method === "PATCH") {
    const rem = store.updateMailReminderStatus(
      remMatch.id!,
      (body.status as "pending" | "triggered" | "done" | "dismissed") ?? "done",
      typeof body.remind_at === "string" ? body.remind_at : undefined,
    );
    publish({ event: "mail.meta.changed", occurred_at: now, area: "reminders" });
    return jsonResponse(rem, 200, null);
  }

  if (path === "/v1/mail/blocked-senders") {
    if (method === "GET") return jsonResponse({ items: store.listBlockedMailSenders() }, 200, null);
    if (method === "POST") {
      const b = store.addBlockedMailSender(String(body.pattern ?? ""), body.action === "trash" ? "trash" : "junk");
      publish({ event: "mail.meta.changed", occurred_at: now, area: "blocked" });
      return jsonResponse(b, 201, null);
    }
  }
  const blkMatch = matchPath(path, "/v1/mail/blocked-senders/:id");
  if (blkMatch && method === "DELETE") {
    store.deleteBlockedMailSender(blkMatch.id!);
    publish({ event: "mail.meta.changed", occurred_at: now, area: "blocked" });
    return emptyResponse(204, null);
  }

  if (path === "/v1/mail/trusted-image-senders") {
    if (method === "GET") return jsonResponse({ items: store.listTrustedMailImageSenders() }, 200, null);
    if (method === "POST") {
      store.addTrustedMailImageSender(String(body.pattern ?? ""));
      return jsonResponse({ ok: true }, 201, null);
    }
    if (method === "DELETE") {
      store.removeTrustedMailImageSender(String(body.pattern ?? url.searchParams.get("pattern") ?? ""));
      return emptyResponse(204, null);
    }
  }

  // S/MIME Certificates ---------------------------------------------------------------------
  if (path === "/v1/mail/smime/certs") {
    if (method === "GET") return jsonResponse({ items: store.listMailSmimeCerts() }, 200, null);
    if (method === "POST") {
      const kind = body.kind === "identity" ? "identity" : "peer";
      const fileBase64 = typeof body.data_base64 === "string" ? body.data_base64 : "";
      const filePath = typeof body.file_path === "string" ? body.file_path.trim() : "";
      let rawBytes: Uint8Array;
      if (fileBase64) {
        rawBytes = new Uint8Array(Buffer.from(fileBase64, "base64"));
      } else if (filePath && existsSync(filePath)) {
        rawBytes = new Uint8Array(readFileSync(filePath));
      } else {
        throw new HttpError(422, "invalid_args", "data_base64 or existing file_path is required");
      }
      const passphrase = typeof body.passphrase === "string" ? body.passphrase : "";
      return (async () => {
        if (kind === "identity") {
          const { cert } = extractPkcs12(rawBytes, passphrase);
          const id = ulid();
          const dataDir = ctx.options.dataDir ?? "/tmp";
          const smimeDir = join(dataDir, "mail-smime");
          mkdirSync(smimeDir, { recursive: true, mode: 0o700 });
          const rel = join("mail-smime", `${id}.p12`);
          writeFileSync(join(dataDir, rel), rawBytes, { mode: 0o600 });
          const saved = await store.upsertMailSmimeCert({
            id,
            kind: "identity",
            email: cert.email || String(body.email ?? ""),
            subject: cert.subject,
            issuer: cert.issuer,
            fingerprint: cert.fingerprint,
            pem_cert: cert.pemCert,
            p12_relpath: rel,
            not_before: cert.notBefore,
            not_after: cert.notAfter,
            has_private_key: true,
            trusted: true,
            passphrase,
          });
          publish({ event: "mail.meta.changed", occurred_at: isoNow(), area: "smime" });
          return jsonResponse(saved, 201, null);
        }
        const cert = inspectX509Certificate(rawBytes);
        const saved = await store.upsertMailSmimeCert({
          kind: "peer",
          email: cert.email || String(body.email ?? ""),
          subject: cert.subject,
          issuer: cert.issuer,
          fingerprint: cert.fingerprint,
          pem_cert: cert.pemCert,
          not_before: cert.notBefore,
          not_after: cert.notAfter,
          has_private_key: false,
          trusted: true,
        });
        publish({ event: "mail.meta.changed", occurred_at: isoNow(), area: "smime" });
        return jsonResponse(saved, 201, null);
      })();
    }
  }
  const certTrust = matchPath(path, "/v1/mail/smime/certs/:id/trust");
  if (certTrust && method === "PATCH") {
    const saved = store.setMailSmimeCertTrusted(certTrust.id!, body.trusted !== false);
    publish({ event: "mail.meta.changed", occurred_at: now, area: "smime" });
    return jsonResponse(saved, 200, null);
  }
  if (method === "POST" && path === "/v1/mail/smime/check-recipients") {
    const emails = Array.isArray(body.emails) ? body.emails.filter((e): e is string => typeof e === "string") : [];
    const found = store.findPeerSmimeCertsByEmails(emails);
    return jsonResponse(
      {
        ready: emails.every((e) => found.has(e.trim().toLowerCase())),
        missing: emails.filter((e) => !found.has(e.trim().toLowerCase())),
      },
      200,
      null,
    );
  }
  const certMatch = matchPath(path, "/v1/mail/smime/certs/:id");
  if (certMatch && method === "DELETE") {
    store.deleteMailSmimeCertSync(certMatch.id!);
    publish({ event: "mail.meta.changed", occurred_at: now, area: "smime" });
    return emptyResponse(204, null);
  }

  // Import (.mbox / .eml) -------------------------------------------------------------------
  if (method === "POST" && path === "/v1/mail/import") {
    const accountId = String(body.account_id ?? "");
    const folderId = String(body.folder_id ?? "");
    const format = body.format === "mbox" ? "mbox" : "eml";
    const filePath = String(body.file_path ?? "");
    if (!accountId || !filePath || !existsSync(filePath)) {
      throw new HttpError(422, "invalid_args", "valid account_id and existing file_path are required");
    }
    return mail.callWorker({ cmd: "import_file", accountId, folderId, format, filePath }).then((res) => jsonResponse(res, 200, null));
  }

  return null;
}

function applyOptimisticBatchOp(cache: ReturnType<RouteCtx["mail"]["getCache"]>, accountId: string, messageIds: string[], op: MailBatchOp): void {
  switch (op.op) {
    case "mark_read": cache.applyLocalFlags(messageIds, { is_unread: false }); break;
    case "mark_unread": cache.applyLocalFlags(messageIds, { is_unread: true }); break;
    case "set_flag": cache.applyLocalFlags(messageIds, { is_flagged: true, flag_color: op.color }); break;
    case "clear_flag": cache.applyLocalFlags(messageIds, { is_flagged: false, flag_color: null }); break;
    case "mute_thread": cache.applyLocalFlags(messageIds, { is_muted: op.muted }); break;
    case "delete_forever": cache.deleteLocalMessages(messageIds); break;
    case "move_folder": {
      const f = cache.getFolder(op.target_folder_id);
      if (f) cache.moveLocalMessages(messageIds, f.id, f.special_use);
      break;
    }
    case "archive":
    case "mark_junk":
    case "move_trash": {
      const role = op.op === "archive" ? "archive" : op.op === "mark_junk" ? "junk" : "trash";
      const f = cache.listFolders(accountId).find((x) => x.special_use === role);
      if (f) cache.moveLocalMessages(messageIds, f.id, f.special_use);
      break;
    }
  }
}
