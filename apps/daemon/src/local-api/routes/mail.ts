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
  type MailActionRequestStatus,
  type MailBatchOp,
  type MailFlagColor,
  type MailGrantSurface,
  type MailOutboxState,
} from "@real-bot/protocol";
import { HttpError } from "../../errors";
import { emptyResponse, jsonResponse, matchPath } from "../../http";
import { isoNow, ulid } from "../../ids";
import { executeApprovedMailActionRequest } from "../../mail-tools";
import { buildMimeMessage } from "../../mail/mime";
import { envOAuthDefaults } from "../../mail/oauth";
import { createMailService } from "../../mail/service";
import { extractPkcs12, inspectX509Certificate } from "../../mail/smime";
import type { CreateMailAccountInput, PatchMailAccountInput } from "../../store/mail-accounts";
import type { UpsertMailAgentGrantInput } from "../../store/mail-grants";
import type { CreateDraftInput, PatchDraftInput } from "../../store/mail-outbox";
import type { RouteCtx } from "../route-ctx";

export function mailRoutes(ctx: RouteCtx): Response | Promise<Response> | null {
  const { store, mail, method, path, url, input, publish } = ctx;
  if (!path.startsWith("/v1/mail")) return null;
  const svc = createMailService({ store, mail, publish });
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

  const isRemote = Boolean(ctx.scope?.deviceId && ctx.scope.deviceId !== "local");

  const accMatch = matchPath(path, "/v1/mail/accounts/:id");
  if (accMatch) {
    if (method === "GET") return jsonResponse(store.getMailAccount(accMatch.id!), 200, null);
    if (method === "PATCH") {
      if (isRemote && ("bot_access" in body || "allowed_bot_ids" in body)) {
        const prev = store.getMailAccount(accMatch.id!);
        const rank = (lvl: string) => (lvl === "draft" ? 2 : lvl === "read" ? 1 : 0);
        if (typeof body.bot_access === "string" && rank(body.bot_access) > rank(prev.bot_access)) {
          throw new HttpError(403, "remote_tighten_only", "Widening bot_access requires desktop Settings");
        }
      }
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
    return jsonResponse({ items: svc.listFolders(accountId) }, 200, null);
  }
  if (method === "POST" && path === "/v1/mail/folders") {
    const accountId = String(body.account_id ?? "");
    const folderPath = String(body.path ?? "").trim();
    if (!accountId || !folderPath) throw new HttpError(422, "invalid_args", "account_id and path are required");
    return svc.createFolder(accountId, folderPath).then((created) => jsonResponse(created, 201, null));
  }
  const folderMatch = matchPath(path, "/v1/mail/folders/:id");
  if (folderMatch && (method === "PATCH" || method === "DELETE")) {
    if (method === "PATCH") {
      const newPath = String(body.path ?? "").trim();
      if (!newPath) throw new HttpError(422, "invalid_args", "new path is required");
      return svc.renameFolder(folderMatch.id!, newPath).then((updated) => jsonResponse(updated, 200, null));
    }
    return svc.deleteFolder(folderMatch.id!).then(() => emptyResponse(204, null));
  }

  // Threads & Messages ----------------------------------------------------------------------
  if (method === "GET" && path === "/v1/mail/threads") {
    const flagParam = url.searchParams.get("flag_color");
    const items = svc.listThreads({
      view: url.searchParams.get("view") ?? "unified:inbox",
      accountId: url.searchParams.get("account_id") ?? undefined,
      folderId: url.searchParams.get("folder_id") ?? undefined,
      smartMailboxId: url.searchParams.get("smart_mailbox_id") ?? undefined,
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
    const messages = svc.getThreadMessages(threadMatch.id!, { markReadNotifs: true });
    return jsonResponse({ thread_id: threadMatch.id!, messages }, 200, null);
  }

  const msgLoadRemote = matchPath(path, "/v1/mail/messages/:id/load-remote-images");
  if (method === "POST" && msgLoadRemote) {
    return mail.callWorker({ cmd: "load_remote_images", messageId: msgLoadRemote.id! }).then((res) => jsonResponse(res, 200, null));
  }

  const msgFetchBody = matchPath(path, "/v1/mail/messages/:id/fetch-body");
  if (method === "POST" && msgFetchBody) {
    return svc.fetchMessageBody(msgFetchBody.id!).then((detail) => jsonResponse(detail, 200, null));
  }

  const msgExport = matchPath(path, "/v1/mail/messages/:id/export.eml");
  if (method === "GET" && msgExport) {
    const detail = svc.getMessageDetail(msgExport.id!);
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
      vipEmails: svc.vipSet(),
      reminderMap: svc.reminderMap(),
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
    const detail = svc.getMessageDetail(msgMatch.id!);
    if (!detail) throw new HttpError(404, "not_found", "message not found");
    return jsonResponse(detail, 200, null);
  }

  if (method === "POST" && path === "/v1/mail/messages/batch") {
    const messageIds = Array.isArray(body.message_ids) ? body.message_ids.filter((x): x is string => typeof x === "string") : [];
    const op = body.op as MailBatchOp | undefined;
    if (!messageIds.length || !op || typeof op.op !== "string") {
      throw new HttpError(422, "invalid_args", "message_ids and op are required");
    }
    return jsonResponse(svc.applyBatchOp(messageIds, op), 200, null);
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
    return jsonResponse({ items: svc.searchMessages(q, { accountId, limit }) }, 200, null);
  }
  if (method === "GET" && path === "/v1/mail/contacts") {
    const q = url.searchParams.get("q") ?? "";
    return jsonResponse({ items: svc.suggestContacts(q, 20) }, 200, null);
  }

  // Outbox & Drafts -------------------------------------------------------------------------
  if (method === "GET" && path === "/v1/mail/outbox") {
    const accountId = url.searchParams.get("account_id") ?? undefined;
    const stateParam = url.searchParams.get("states");
    const states = stateParam ? (stateParam.split(",") as MailOutboxState[]) : undefined;
    return jsonResponse({ items: svc.listOutbox({ account_id: accountId, states }) }, 200, null);
  }
  if (method === "POST" && path === "/v1/mail/drafts") {
    return jsonResponse(svc.createDraft({ ...(body as unknown as CreateDraftInput), drafted_by: null }), 201, null);
  }
  const draftSend = matchPath(path, "/v1/mail/drafts/:id/send");
  if (method === "POST" && draftSend) {
    const item = svc.submitDraft(draftSend.id!, {
      scheduled_at: typeof body.scheduled_at === "string" ? body.scheduled_at : null,
      skip_undo: body.skip_undo === true,
    });
    return jsonResponse(item, 200, null);
  }
  const draftMatch = matchPath(path, "/v1/mail/drafts/:id");
  if (draftMatch) {
    if (method === "GET") return jsonResponse(store.getMailOutboxItem(draftMatch.id!), 200, null);
    if (method === "PATCH") return jsonResponse(svc.patchDraft(draftMatch.id!, body as unknown as PatchDraftInput), 200, null);
    if (method === "DELETE") {
      svc.deleteDraft(draftMatch.id!);
      return emptyResponse(204, null);
    }
  }
  const outboxUndo = matchPath(path, "/v1/mail/outbox/:id/undo");
  if (method === "POST" && outboxUndo) {
    return jsonResponse(svc.undoSend(outboxUndo.id!), 200, null);
  }
  const outboxResched = matchPath(path, "/v1/mail/outbox/:id/reschedule");
  if (method === "POST" && outboxResched) {
    return jsonResponse(svc.rescheduleOutbox(outboxResched.id!, String(body.scheduled_at ?? "")), 200, null);
  }
  const outboxRetry = matchPath(path, "/v1/mail/outbox/:id/retry");
  if (method === "POST" && outboxRetry) {
    // Your own press: sending again a mail that may have gone out is yours to decide.
    return jsonResponse(svc.retryOutbox(outboxRetry.id!, { forceAmbiguous: true }), 200, null);
  }

  // Rules, Smart Mailboxes, VIPs, Signatures, Reminders, Blocked, Trusted Images -----------
  if (path === "/v1/mail/rules") {
    if (method === "GET") return jsonResponse({ items: store.listMailRules() }, 200, null);
    if (method === "POST") return jsonResponse(svc.upsertRule(body as Parameters<typeof store.upsertMailRule>[0]), 201, null);
  }
  const ruleMatch = matchPath(path, "/v1/mail/rules/:id");
  if (ruleMatch && method === "DELETE") {
    svc.deleteRule(ruleMatch.id!);
    return emptyResponse(204, null);
  }

  if (path === "/v1/mail/smart-mailboxes") {
    if (method === "GET") return jsonResponse({ items: store.listMailSmartMailboxes() }, 200, null);
    if (method === "POST") return jsonResponse(svc.upsertSmartMailbox(body as Parameters<typeof store.upsertMailSmartMailbox>[0]), 201, null);
  }
  const smartMatch = matchPath(path, "/v1/mail/smart-mailboxes/:id");
  if (smartMatch && method === "DELETE") {
    svc.deleteSmartMailbox(smartMatch.id!);
    return emptyResponse(204, null);
  }

  if (path === "/v1/mail/vips") {
    if (method === "GET") return jsonResponse({ items: store.listMailVips() }, 200, null);
    if (method === "POST") return jsonResponse(svc.addVip(String(body.email ?? ""), String(body.name ?? "")), 201, null);
  }
  const vipMatch = matchPath(path, "/v1/mail/vips/:id");
  if (vipMatch && method === "DELETE") {
    svc.deleteVip(decodeURIComponent(vipMatch.id!));
    return emptyResponse(204, null);
  }

  if (path === "/v1/mail/signatures") {
    if (method === "GET") return jsonResponse({ items: store.listMailSignatures() }, 200, null);
    if (method === "POST") return jsonResponse(svc.upsertSignature(body as Parameters<typeof store.upsertMailSignature>[0]), 201, null);
  }
  const sigMatch = matchPath(path, "/v1/mail/signatures/:id");
  if (sigMatch && method === "DELETE") {
    svc.deleteSignature(sigMatch.id!);
    return emptyResponse(204, null);
  }

  if (path === "/v1/mail/reminders") {
    if (method === "GET") return jsonResponse({ items: store.listMailReminders() }, 200, null);
    if (method === "POST") return jsonResponse(svc.createReminder(body as Parameters<typeof store.createMailReminder>[0]), 201, null);
  }
  const remMatch = matchPath(path, "/v1/mail/reminders/:id");
  if (remMatch && method === "PATCH") {
    const rem = svc.updateReminderStatus(
      remMatch.id!,
      (body.status as "pending" | "triggered" | "done" | "dismissed") ?? "done",
      typeof body.remind_at === "string" ? body.remind_at : undefined,
    );
    return jsonResponse(rem, 200, null);
  }

  if (path === "/v1/mail/blocked-senders") {
    if (method === "GET") return jsonResponse({ items: store.listBlockedMailSenders() }, 200, null);
    if (method === "POST") return jsonResponse(svc.addBlockedSender(String(body.pattern ?? ""), body.action === "trash" ? "trash" : "junk"), 201, null);
  }
  const blkMatch = matchPath(path, "/v1/mail/blocked-senders/:id");
  if (blkMatch && method === "DELETE") {
    svc.deleteBlockedSender(blkMatch.id!);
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

  // Agent Grants (Bot & Project-session per-account authorization, ADR 0126) ----------------
  if (method === "GET" && path === "/v1/mail/grants") {
    const accountId = url.searchParams.get("account_id") ?? undefined;
    return jsonResponse({ items: store.listMailAgentGrants(accountId) }, 200, null);
  }
  const accGrantsMatch = matchPath(path, "/v1/mail/accounts/:id/grants");
  if (accGrantsMatch) {
    if (method === "GET") {
      return jsonResponse({ items: store.listMailAgentGrants(accGrantsMatch.id!) }, 200, null);
    }
    if (method === "PUT" || method === "PATCH") {
      const grantInput: UpsertMailAgentGrantInput = {
        account_id: accGrantsMatch.id!,
        surface: body.surface as MailGrantSurface,
        ...(typeof body.can_read === "boolean" ? { can_read: body.can_read } : {}),
        ...(typeof body.can_compose === "boolean" ? { can_compose: body.can_compose } : {}),
        ...(typeof body.can_organize === "boolean" ? { can_organize: body.can_organize } : {}),
        ...(typeof body.can_manage === "boolean" ? { can_manage: body.can_manage } : {}),
        ...(body.scope_mode !== undefined ? { scope_mode: body.scope_mode as UpsertMailAgentGrantInput["scope_mode"] } : {}),
        ...(Array.isArray(body.scope_ids) ? { scope_ids: body.scope_ids as string[] } : {}),
        ...(typeof body.send_without_card === "boolean" ? { send_without_card: body.send_without_card } : {}),
        ...(Array.isArray(body.send_allowlist) ? { send_allowlist: body.send_allowlist as string[] } : {}),
        ...(typeof body.send_hourly_limit === "number" ? { send_hourly_limit: body.send_hourly_limit } : {}),
        ...(typeof body.allow_ungated_agents === "boolean" ? { allow_ungated_agents: body.allow_ungated_agents } : {}),
      };
      const saved = store.upsertMailAgentGrant(grantInput, { tightenOnly: isRemote });
      publish({ event: "mail.meta.changed", occurred_at: now, area: "preferences" });
      return jsonResponse(saved, 200, null);
    }
  }

  // Durable Content-Hashed Mail Action Approval Requests (ADR 0126) -------------------------
  if (method === "GET" && path === "/v1/mail/action-requests") {
    const statusParam = url.searchParams.get("status") as MailActionRequestStatus | null;
    const accountId = url.searchParams.get("account_id") ?? undefined;
    const items = store.listMailActionRequests({
      status: statusParam ?? undefined,
      account_id: accountId,
    });
    return jsonResponse({ items }, 200, null);
  }
  const reqApprove = matchPath(path, "/v1/mail/action-requests/:id/approve");
  if (method === "POST" && reqApprove) {
    const expectedSha = typeof body.content_sha256 === "string" && body.content_sha256.trim() ? body.content_sha256.trim() : undefined;
    return executeApprovedMailActionRequest(store, svc, reqApprove.id!, expectedSha).then((res) => {
      publish({ event: "mail.meta.changed", occurred_at: isoNow(), area: "preferences" });
      return jsonResponse(res, 200, null);
    });
  }
  const reqReject = matchPath(path, "/v1/mail/action-requests/:id/reject");
  if (method === "POST" && reqReject) {
    const decided = store.decideMailActionRequest(reqReject.id!, "rejected");
    publish({ event: "mail.meta.changed", occurred_at: now, area: "preferences" });
    return jsonResponse(decided, 200, null);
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
