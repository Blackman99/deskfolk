/**
 * Isolated `--mail-sync` child process worker (ADR 0125).
 * Executes all network I/O (IMAP/SMTP/OAuth refresh/remote image proxy), MIME parsing,
 * HTML sanitization, S/MIME crypto, rule evaluation, and `mail.sqlite` writes off the main daemon loop.
 * Credentials arrive exclusively over stdin NDJSON IPC and never enter argv or env.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  MAIL_CACHE_DB_NAME,
  type MailAccount,
  type MailBatchOp,
  type MailBlockedSender,
  type MailOutboxItem,
  type MailRule,
  type MailSmimeInfo,
  type MailSmimeState,
} from "@real-bot/protocol";
import { ulid } from "../ids";
import { MailCacheDb, type CachedMessageInput } from "./cache-db";
import { fetchRemoteImageAsDataUri } from "./image-proxy";
import { ImapClient } from "./imap-client";
import { buildMimeMessage, buildMimeParts, parseMimeMessage, splitMboxMessages } from "./mime";
import { OAuthAccessTokenCache } from "./oauth";
import { evaluateMailRules } from "./rules-engine";
import { sanitizeMailHtml } from "./sanitizer";
import { extractPkcs12, smimeDecryptMime, smimeEncryptMime, smimeSignMime, smimeVerifyMime, wrapSmimeWithEnvelopeHeaders } from "./smime";
import { SmtpClient, type SmtpSendResult } from "./smtp-client";
import { computeThreadId } from "./threader";

export type WorkerSmimeIdentity = {
  id: string;
  email: string;
  pemCert: string;
  p12Path: string | null;
  passphrase: string | null;
};

export type MailWorkerRequest =
  | { reqId: string; cmd: "init"; dataDir: string; rejectUnauthorized?: boolean }
  | { reqId: string; cmd: "test_connection"; account: MailAccount; secret: string }
  | {
      reqId: string;
      cmd: "sync_account";
      account: MailAccount;
      secret: string;
      rules: MailRule[];
      vipEmails: string[];
      blockedSenders: MailBlockedSender[];
      smimeIdentities: WorkerSmimeIdentity[];
      trustedCertPems: string[];
    }
  | {
      reqId: string;
      cmd: "send_outbox";
      account: MailAccount;
      secret: string;
      item: MailOutboxItem;
      signer?: { pemCert: string; p12Path: string; passphrase: string } | null;
      recipientCertPems?: string[];
    }
  | { reqId: string; cmd: "verify_ambiguous_send"; account: MailAccount; secret: string; messageIdHeader: string }
  | {
      reqId: string;
      cmd: "apply_op";
      account: MailAccount;
      secret: string;
      messageIds: string[];
      op: MailBatchOp;
      sourceFolderPath?: string | null;
      uidValidity?: number | null;
      uids?: number[];
    }
  | { reqId: string; cmd: "fetch_body"; account: MailAccount; secret: string; messageId: string; smimeIdentities: WorkerSmimeIdentity[]; trustedCertPems: string[] }
  | { reqId: string; cmd: "create_folder"; account: MailAccount; secret: string; path: string }
  | { reqId: string; cmd: "rename_folder"; account: MailAccount; secret: string; oldPath: string; newPath: string }
  | { reqId: string; cmd: "delete_folder"; account: MailAccount; secret: string; path: string }
  | { reqId: string; cmd: "import_file"; accountId: string; folderId: string; format: "eml" | "mbox"; filePath: string }
  | { reqId: string; cmd: "load_remote_images"; messageId: string }
  | { reqId: string; cmd: "shutdown" };

export type MailWorkerResponse = {
  kind: "res";
  reqId: string;
  ok: boolean;
  data?: unknown;
  error?: string;
};

export type MailWorkerEvent = {
  kind: "evt";
  type: "folder_changed" | "discovered_peer_cert" | "rule_reminder" | "oauth_token_rotated" | "new_mail_notify";
  payload: Record<string, unknown>;
};

export class MailWorkerEngine {
  private cache: MailCacheDb | null = null;
  private dataDir = "";
  private rejectUnauthorized = true;
  private readonly oauthCache = new OAuthAccessTokenCache();
  private readonly syncLocks = new Map<string, Promise<{ syncedFolders: number; newMessages: number }>>();
  private readonly emitEvent: (evt: MailWorkerEvent) => void;

  constructor(emitEvent: (evt: MailWorkerEvent) => void = () => {}) {
    this.emitEvent = emitEvent;
  }

  private ensureCache(): MailCacheDb {
    if (!this.cache) throw new Error("mail worker not initialized");
    return this.cache;
  }

  private resolveToken(account: MailAccount, secret: string): Promise<string> {
    return this.oauthCache.resolveAccessToken(account.id, account.auth_kind, secret, account.oauth_client_id, (accountId, credentialJson) => {
      this.emitEvent({
        kind: "evt",
        type: "oauth_token_rotated",
        payload: { account_id: accountId, credential_json: credentialJson },
      });
    });
  }

  async handle(req: MailWorkerRequest): Promise<unknown> {
    switch (req.cmd) {
      case "init": {
        this.dataDir = req.dataDir;
        this.rejectUnauthorized = req.rejectUnauthorized ?? true;
        const dbPath = req.dataDir === ":memory:" ? ":memory:" : join(req.dataDir, MAIL_CACHE_DB_NAME);
        const blobDir = req.dataDir === ":memory:" ? join("/tmp", `df-mail-blobs-${ulid()}`) : join(req.dataDir, "mail-cache");
        this.cache?.close();
        this.cache = new MailCacheDb(dbPath, blobDir);
        return { initialized: true };
      }

      case "test_connection": {
        const token = await this.resolveToken(req.account, req.secret);
        const imap = new ImapClient({
          host: req.account.imap.host,
          port: req.account.imap.port,
          tls: req.account.imap.tls,
          username: req.account.imap.username,
          secret: token,
          authKind: req.account.auth_kind,
          requiresImapId: req.account.requires_imap_id,
          rejectUnauthorized: this.rejectUnauthorized,
        });
        await imap.connect();
        const folders = await imap.listMailboxes();
        await imap.close();

        const smtp = new SmtpClient({
          host: req.account.smtp.host,
          port: req.account.smtp.port,
          tls: req.account.smtp.tls,
          username: req.account.smtp.username,
          secret: token,
          authKind: req.account.auth_kind,
          rejectUnauthorized: this.rejectUnauthorized,
        });
        await smtp.connectAndAuth();
        await smtp.close();
        return { ok: true, folderCount: folders.length };
      }

      case "sync_account": {
        const inflight = this.syncLocks.get(req.account.id);
        if (inflight) return inflight;
        const p = this.syncAccount(req).finally(() => this.syncLocks.delete(req.account.id));
        this.syncLocks.set(req.account.id, p);
        return p;
      }

      case "send_outbox":
        return this.sendOutbox(req);

      case "verify_ambiguous_send": {
        const token = await this.resolveToken(req.account, req.secret);
        const imap = new ImapClient({
          host: req.account.imap.host,
          port: req.account.imap.port,
          tls: req.account.imap.tls,
          username: req.account.imap.username,
          secret: token,
          authKind: req.account.auth_kind,
          requiresImapId: req.account.requires_imap_id,
          rejectUnauthorized: this.rejectUnauthorized,
        });
        try {
          await imap.connect();
          const folders = await imap.listMailboxes();
          const sent = folders.find((f) => f.specialUse === "sent");
          if (!sent) return { found: false };
          const found = await imap.findMessageIdInFolder(sent.path, req.messageIdHeader);
          return { found };
        } finally {
          await imap.close();
        }
      }

      case "apply_op":
        return this.applyOp(req);

      case "fetch_body":
        return this.fetchBody(req);

      case "create_folder":
      case "rename_folder":
      case "delete_folder": {
        const token = await this.resolveToken(req.account, req.secret);
        const imap = new ImapClient({
          host: req.account.imap.host,
          port: req.account.imap.port,
          tls: req.account.imap.tls,
          username: req.account.imap.username,
          secret: token,
          authKind: req.account.auth_kind,
          requiresImapId: req.account.requires_imap_id,
          rejectUnauthorized: this.rejectUnauthorized,
        });
        try {
          await imap.connect();
          if (req.cmd === "create_folder") await imap.createMailbox(req.path);
          else if (req.cmd === "rename_folder") await imap.renameMailbox(req.oldPath, req.newPath);
          else await imap.deleteMailbox(req.path);
        } finally {
          await imap.close();
        }
        return { ok: true };
      }

      case "import_file":
        return this.importFile(req);

      case "load_remote_images":
        return this.loadRemoteImages(req.messageId);

      case "shutdown":
        this.cache?.close();
        this.cache = null;
        return { shutdown: true };
    }
  }

  private async syncAccount(req: Extract<MailWorkerRequest, { cmd: "sync_account" }>): Promise<{ syncedFolders: number; newMessages: number }> {
    const cache = this.ensureCache();
    const token = await this.resolveToken(req.account, req.secret);
    const imap = new ImapClient({
      host: req.account.imap.host,
      port: req.account.imap.port,
      tls: req.account.imap.tls,
      username: req.account.imap.username,
      secret: token,
      authKind: req.account.auth_kind,
      requiresImapId: req.account.requires_imap_id,
      rejectUnauthorized: this.rejectUnauthorized,
    });
    const vipSet = new Set(req.vipEmails.map((e) => e.toLowerCase()));
    let newMessages = 0;
    const touchedFolderIds = new Set<string>();

    try {
      await imap.connect();
      const mailboxes = await imap.listMailboxes();
      const hasAllMail = mailboxes.some((m) => m.specialUse === "all");
      for (const mb of mailboxes) {
        // Skip virtual label folders that duplicate messages already synced in real folders.
        if (mb.specialUse === "flagged" || mb.specialUse === "important") continue;

        const selected = await imap.selectMailbox(mb.path);
        const folder = cache.upsertFolder({
          id: ulid(),
          account_id: req.account.id,
          path: mb.path,
          delimiter: mb.delimiter,
          name: mb.name,
          special_use: mb.specialUse,
          uid_validity: selected.uidValidity,
          highest_modseq: selected.highestModseq,
        });
        const highUid = cache.highestUidInFolder(folder.id);

        // Reconcile remote flag/read/deletion changes for previously cached messages.
        if (highUid > 0) {
          const remoteFlags = selected.exists > 0 ? await imap.fetchUidFlags(`1:${highUid}`).catch(() => null) : [];
          if (remoteFlags !== null && cache.reconcileFolderState(folder.id, remoteFlags)) {
            touchedFolderIds.add(folder.id);
          }
        }

        const criteria = highUid > 0 ? `UID ${highUid + 1}:*` : buildSyncCriteria(req.account.sync_days);
        const uids = (await imap.searchUids(criteria)).filter((u) => u > highUid);
        if (!uids.length) continue;

        touchedFolderIds.add(folder.id);
        let maxFetchedUid = highUid;
        // Fetch in chunks of 30 to keep memory bounded and responsive.
        for (let i = 0; i < uids.length; i += 30) {
          const chunk = uids.slice(i, i + 30);
          const fetched = await imap.fetchMessagesByUids(chunk, false);
          for (const item of fetched) {
            if (item.uid > maxFetchedUid) maxFetchedUid = item.uid;
            const msgInput = this.processRawMessage(
              req.account.id,
              folder.id,
              folder.special_use,
              item.uid,
              item.raw,
              {
                isUnread: item.isUnread,
                isFlagged: item.isFlagged,
                flagColor: item.flagColor,
                isAnswered: item.isAnswered,
                isForwarded: item.isForwarded,
                size: item.size,
                internalDateMs: item.internalDateMs,
              },
              req.smimeIdentities,
              req.trustedCertPems,
            );
            cache.upsertMessage(msgInput);
            newMessages += 1;

            // Evaluate rules & blocked senders on newly synced inbox messages.
            if (folder.special_use === "inbox") {
              const evalRes = evaluateMailRules(
                msgInput,
                req.rules,
                vipSet,
                req.blockedSenders,
                (ruleId, msgId) => cache.hasRuleApplied(ruleId, msgId),
              );
              for (const ruleId of evalRes.matchedRuleIds) cache.recordRuleApplied(ruleId, msgInput.id);
              let suppressedByRule = false;
              for (const op of evalRes.ops) {
                const targetPath = this.resolveTargetPath(req.account.id, op);
                try {
                  await imap.applyUidOp([item.uid], op, targetPath, {
                    gmailArchiveRemoveFromInbox: op.op === "archive" && !targetPath && hasAllMail,
                  });
                  // Only apply local cache mutation after the server command succeeds.
                  this.applyOpLocally(cache, req.account.id, [msgInput.id], op);
                  if (
                    op.op === "mark_read" ||
                    op.op === "archive" ||
                    op.op === "move_trash" ||
                    op.op === "mark_junk" ||
                    op.op === "delete_forever" ||
                    op.op === "move_folder" ||
                    (op.op === "mute_thread" && op.muted)
                  ) {
                    suppressedByRule = true;
                  }
                } catch {
                  // Server op failed; leave local cache consistent with server state.
                }
              }
              if (evalRes.reminderDelayMinutes != null) {
                this.emitEvent({
                  kind: "evt",
                  type: "rule_reminder",
                  payload: {
                    account_id: req.account.id,
                    message_id: msgInput.id,
                    thread_id: msgInput.thread_id,
                    subject: msgInput.subject,
                    from_label: msgInput.from[0]?.name || msgInput.from[0]?.address || "",
                    delay_minutes: evalRes.reminderDelayMinutes,
                  },
                });
              }

              // Emit system notification only for newly arrived incremental unread Inbox mail
              // (never during initial historical backfill where `highUid === 0`).
              if (
                highUid > 0 &&
                msgInput.is_unread &&
                !suppressedByRule &&
                req.account.notify_mode !== "off" &&
                !cache.isThreadMuted(msgInput.thread_id)
              ) {
                const senderAddr = (msgInput.from[0]?.address ?? "").toLowerCase();
                const matchesScope =
                  req.account.notify_mode === "all" || (req.account.notify_mode === "vip" && vipSet.has(senderAddr));
                if (matchesScope) {
                  this.emitEvent({
                    kind: "evt",
                    type: "new_mail_notify",
                    payload: {
                      account_id: req.account.id,
                      message_id: msgInput.id,
                      thread_id: msgInput.thread_id,
                      sender: msgInput.from[0]?.name || msgInput.from[0]?.address || req.account.label,
                      subject: msgInput.subject || "(No subject)",
                      snippet: msgInput.snippet || "",
                    },
                  });
                }
              }
            }
          }
        }
        if (maxFetchedUid > highUid) {
          cache.setFolderSyncCursor(folder.id, maxFetchedUid);
        }
      }
      if (touchedFolderIds.size) {
        this.emitEvent({
          kind: "evt",
          type: "folder_changed",
          payload: { account_id: req.account.id, folder_ids: [...touchedFolderIds] },
        });
      }
      return { syncedFolders: mailboxes.length, newMessages };
    } finally {
      await imap.close();
    }
  }

  private processRawMessage(
    accountId: string,
    folderId: string,
    folderRole: MailAccount["status"] extends string ? CachedMessageInput["folder_role"] : never,
    uid: number,
    rawBytes: Uint8Array,
    flags: {
      isUnread: boolean;
      isFlagged: boolean;
      flagColor: CachedMessageInput["flag_color"];
      isAnswered: boolean;
      isForwarded: boolean;
      size: number;
      internalDateMs: number | null;
    },
    smimeIdentities: WorkerSmimeIdentity[],
    trustedCertPems: string[],
    existingMsgId?: string,
  ): CachedMessageInput {
    const cache = this.ensureCache();
    const outerParsed = parseMimeMessage(rawBytes);
    let parsed = outerParsed;
    let smimeState: MailSmimeState = "none";
    let smimeInfo: MailSmimeInfo = { state: "none" };
    let effectiveRaw = rawBytes;

    // Step 1: Decrypt S/MIME encrypted message if applicable (preserving outer RFC 5322 headers).
    if (outerParsed.isSmimeEncrypted) {
      let decrypted: Uint8Array | null = null;
      for (const ident of smimeIdentities) {
        if (!ident.p12Path || !existsSync(ident.p12Path)) continue;
        try {
          const { cert, keyPem } = extractPkcs12(readFileSync(ident.p12Path), ident.passphrase ?? "");
          decrypted = smimeDecryptMime(effectiveRaw, cert.pemCert, keyPem);
          break;
        } catch {
          // try next identity
        }
      }
      if (decrypted) {
        effectiveRaw = decrypted;
        const inner = parseMimeMessage(effectiveRaw);
        parsed = {
          ...outerParsed,
          textBody: inner.textBody,
          htmlBody: inner.htmlBody,
          attachments: inner.attachments,
          isSmimeSigned: inner.isSmimeSigned,
          isSmimeEncrypted: inner.isSmimeEncrypted,
        };
        smimeState = "encrypted";
        smimeInfo = { state: "encrypted" };
      } else {
        smimeState = "decrypt_failed";
        smimeInfo = { state: "decrypt_failed", error: "No matching S/MIME private key could decrypt this message" };
      }
    }

    // Step 2: Verify S/MIME signature & cache signer cert (untrusted by default until user trusts it).
    if (parsed.isSmimeSigned) {
      const ver = smimeVerifyMime(effectiveRaw, trustedCertPems);
      const wasEncrypted = smimeState === "encrypted";
      smimeState = wasEncrypted && (ver.info.state === "signed_valid" || ver.info.state === "signed_untrusted")
        ? "signed_and_encrypted"
        : ver.info.state;
      smimeInfo = { ...ver.info, state: smimeState };
      if (ver.innerMime) {
        const inner = parseMimeMessage(ver.innerMime);
        parsed = {
          ...outerParsed,
          textBody: inner.textBody || parsed.textBody,
          htmlBody: inner.htmlBody ?? parsed.htmlBody,
          attachments: inner.attachments.length ? inner.attachments : parsed.attachments,
        };
      }
      if (ver.extractedSignerCert && ver.extractedSignerCert.email) {
        this.emitEvent({
          kind: "evt",
          type: "discovered_peer_cert",
          payload: ver.extractedSignerCert,
        });
      }
    }

    const sanitized = parsed.htmlBody ? sanitizeMailHtml(parsed.htmlBody, parsed.attachments, false) : null;
    const msgId = existingMsgId ?? ulid();
    const effectiveDateMs = flags.internalDateMs ?? parsed.dateMs;
    const threadId = computeThreadId({
      accountId,
      messageId: parsed.messageId,
      inReplyTo: parsed.inReplyTo,
      references: parsed.references,
      subject: parsed.subject,
      lookupByMessageId: (norm) => cache.lookupThreadByMessageId(accountId, norm),
      lookupBySubject: (normSubj) => cache.lookupThreadBySubject(accountId, normSubj, effectiveDateMs),
    });

    // Store raw attachments in blob cache if small/inline, or on-disk lazily under mail-cache/<msgId>/
    const attInputs = parsed.attachments.map((att) => {
      const attId = ulid();
      let localPath: string | null = null;
      if (att.content.byteLength > 0 && this.dataDir !== ":memory:") {
        const msgDir = join(cache.blobDir, msgId);
        mkdirSync(msgDir, { recursive: true, mode: 0o700 });
        localPath = join(msgDir, `${attId}-${att.filename.replace(/[^\w.-]+/g, "_")}`);
        writeFileSync(localPath, att.content, { mode: 0o600 });
      }
      return {
        id: attId,
        part_id: att.partId,
        cid: att.cid,
        filename: att.filename,
        mime_type: att.mimeType,
        size: att.size,
        is_inline: att.isInline,
        local_path: localPath,
      };
    });

    const snippet = parsed.textBody.replace(/\s+/g, " ").trim().slice(0, 220);
    return {
      id: msgId,
      account_id: accountId,
      folder_id: folderId,
      folder_role: folderRole,
      uid,
      message_id: parsed.messageId,
      thread_id: threadId,
      from: parsed.from,
      to: parsed.to,
      cc: parsed.cc,
      bcc: parsed.bcc,
      reply_to: parsed.replyTo,
      subject: parsed.subject,
      snippet,
      date_ms: flags.internalDateMs ?? parsed.dateMs,
      size: flags.size || rawBytes.byteLength,
      is_unread: flags.isUnread,
      is_flagged: flags.isFlagged,
      flag_color: flags.flagColor,
      is_answered: flags.isAnswered,
      is_forwarded: flags.isForwarded,
      is_muted: false,
      has_attachments: attInputs.some((a) => !a.is_inline),
      smime_state: smimeState,
      smime_info: smimeInfo,
      text_body: parsed.textBody,
      html_body: sanitized?.html ?? null,
      has_remote_images: sanitized?.hasRemoteImages ?? false,
      raw_headers: parsed.rawHeaders,
      body_fetched: true,
      attachments: attInputs,
    };
  }

  private async sendOutbox(req: Extract<MailWorkerRequest, { cmd: "send_outbox" }>): Promise<SmtpSendResult> {
    if (req.item.smime_encrypt && req.item.bcc.length > 0) {
      return { outcome: "failed_permanent", error: "S/MIME encryption cannot be used with Bcc recipients" };
    }
    const token = await this.resolveToken(req.account, req.secret);
    const attachments: Array<{ filename: string; mimeType: string; content: Uint8Array }> = [];
    for (const a of req.item.attachments) {
      if (!a.local_path || !existsSync(a.local_path)) {
        return {
          outcome: "failed_permanent",
          error: `Attachment missing on disk: ${a.filename}`,
        };
      }
      const content = new Uint8Array(readFileSync(a.local_path));
      if (a.sha256) {
        const digest = createHash("sha256").update(content).digest("hex");
        if (digest !== a.sha256) {
          return {
            outcome: "failed_permanent",
            error: `Attachment hash mismatch (modified after staging): ${a.filename}`,
          };
        }
      }
      attachments.push({ filename: a.filename, mimeType: a.mime_type, content });
    }

    const mimeInput = {
      from: { name: req.item.from_name, address: req.item.from_address },
      to: req.item.to,
      cc: req.item.cc,
      bcc: req.item.bcc,
      subject: req.item.subject,
      textBody: req.item.text_body,
      htmlBody: req.item.html_body,
      messageId: req.item.message_id_header,
      inReplyTo: req.item.in_reply_to,
      references: req.item.references,
      attachments,
      includeBccHeader: false,
    };

    let rawMime: Uint8Array;
    if (req.item.smime_sign || req.item.smime_encrypt) {
      // Keep outer RFC 5322 envelope headers outside S/MIME CMS wrapping so mail servers
      // and all clients see From/To/Subject/Date/Message-ID cleanly.
      const { envelopeHeaders, mimeEntityBytes } = buildMimeParts(mimeInput);
      let entity = mimeEntityBytes;
      if (req.item.smime_sign) {
        if (!req.signer || !existsSync(req.signer.p12Path)) {
          return { outcome: "failed_permanent", error: "S/MIME signing certificate or private key is missing" };
        }
        const { cert, keyPem } = extractPkcs12(readFileSync(req.signer.p12Path), req.signer.passphrase);
        entity = smimeSignMime(entity, cert.pemCert, keyPem);
      }
      if (req.item.smime_encrypt) {
        if (!req.recipientCertPems?.length) {
          return { outcome: "failed_permanent", error: "Recipient S/MIME certificates missing for encryption" };
        }
        entity = smimeEncryptMime(entity, req.recipientCertPems);
      }
      rawMime = wrapSmimeWithEnvelopeHeaders(envelopeHeaders, entity);
    } else {
      rawMime = buildMimeMessage(mimeInput);
    }

    const allRecipients = [...req.item.to, ...req.item.cc, ...req.item.bcc].map((a) => a.address);
    const smtp = new SmtpClient({
      host: req.account.smtp.host,
      port: req.account.smtp.port,
      tls: req.account.smtp.tls,
      username: req.account.smtp.username,
      secret: token,
      authKind: req.account.auth_kind,
      rejectUnauthorized: this.rejectUnauthorized,
    });
    const res = await smtp.sendMessage(req.item.from_address, allRecipients, rawMime);

    // For servers that do NOT auto-save sent messages (iCloud, 163, Outlook, custom), APPEND to Sent folder.
    if (res.outcome === "sent" && !req.account.server_auto_saves_sent) {
      const imap = new ImapClient({
        host: req.account.imap.host,
        port: req.account.imap.port,
        tls: req.account.imap.tls,
        username: req.account.imap.username,
        secret: token,
        authKind: req.account.auth_kind,
        requiresImapId: req.account.requires_imap_id,
        rejectUnauthorized: this.rejectUnauthorized,
      });
      try {
        await imap.connect();
        const folders = await imap.listMailboxes();
        const sent = folders.find((f) => f.specialUse === "sent");
        if (sent) await imap.appendMessage(sent.path, rawMime, ["\\Seen"]);
      } catch {
        // Non-fatal: SMTP send already succeeded.
      } finally {
        await imap.close();
      }
    }
    return res;
  }

  private async applyOp(req: Extract<MailWorkerRequest, { cmd: "apply_op" }>): Promise<{ ok: boolean }> {
    const cache = this.ensureCache();
    if (req.op.op === "mute_thread") {
      this.applyOpLocally(cache, req.account.id, req.messageIds, req.op);
      return { ok: true };
    }

    // Prefer the pre-mutation snapshot `(sourceFolderPath, uidValidity, uids)` recorded BEFORE
    // optimistic local moves/deletes so IMAP commands always target the real server folder & UIDs.
    const groups: Array<{ folderPath: string; uidValidity: number | null; uids: number[] }> = [];
    if (req.sourceFolderPath && req.uids?.length) {
      const realUids = req.uids.filter((u) => u > 0);
      if (realUids.length) {
        groups.push({ folderPath: req.sourceFolderPath, uidValidity: req.uidValidity ?? null, uids: realUids });
      }
    } else {
      const byFolder = new Map<string, { folderPath: string; uidValidity: number | null; uids: number[] }>();
      for (const id of req.messageIds) {
        const snap = cache.getMessageSnapshot(id);
        if (!snap || snap.uid <= 0) continue;
        const entry = byFolder.get(snap.folder_path) ?? { folderPath: snap.folder_path, uidValidity: snap.uid_validity, uids: [] };
        entry.uids.push(snap.uid);
        byFolder.set(snap.folder_path, entry);
      }
      groups.push(...byFolder.values());
    }
    if (!groups.length) return { ok: true };

    const token = await this.resolveToken(req.account, req.secret);
    const imap = new ImapClient({
      host: req.account.imap.host,
      port: req.account.imap.port,
      tls: req.account.imap.tls,
      username: req.account.imap.username,
      secret: token,
      authKind: req.account.auth_kind,
      requiresImapId: req.account.requires_imap_id,
      rejectUnauthorized: this.rejectUnauthorized,
    });
    const targetPath = this.resolveTargetPath(req.account.id, req.op);
    const hasAllMail = cache.listFolders(req.account.id).some((f) => f.special_use === "all");
    try {
      await imap.connect();
      for (const grp of groups) {
        const selected = await imap.selectMailbox(grp.folderPath);
        if (grp.uidValidity != null && selected.uidValidity != null && selected.uidValidity !== grp.uidValidity) {
          throw new Error(`UIDVALIDITY_CHANGED: ${grp.folderPath} changed from ${grp.uidValidity} to ${selected.uidValidity}`);
        }
        await imap.applyUidOp(grp.uids, req.op, targetPath, {
          gmailArchiveRemoveFromInbox: req.op.op === "archive" && !targetPath && hasAllMail && grp.folderPath.toUpperCase() === "INBOX",
        });
      }
    } finally {
      await imap.close();
    }
    return { ok: true };
  }

  private resolveTargetPath(accountId: string, op: MailBatchOp): string | undefined {
    const cache = this.ensureCache();
    if (op.op === "move_folder" || op.op === "copy_folder") return cache.getFolder(op.target_folder_id)?.path;
    const folders = cache.listFolders(accountId);
    if (op.op === "archive") return folders.find((f) => f.special_use === "archive")?.path;
    if (op.op === "mark_junk") return folders.find((f) => f.special_use === "junk")?.path;
    if (op.op === "move_trash") return folders.find((f) => f.special_use === "trash")?.path;
    return undefined;
  }

  private applyOpLocally(cache: MailCacheDb, accountId: string, messageIds: string[], op: MailBatchOp): void {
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

  private async fetchBody(req: Extract<MailWorkerRequest, { cmd: "fetch_body" }>): Promise<{ ok: boolean }> {
    const cache = this.ensureCache();
    const rec = cache.getMessageByIdRaw(req.messageId);
    if (!rec) throw new Error("message not found in cache");
    const folder = cache.getFolder(rec.folder_id);
    if (!folder) throw new Error("folder not found");
    const token = await this.resolveToken(req.account, req.secret);
    const imap = new ImapClient({
      host: req.account.imap.host,
      port: req.account.imap.port,
      tls: req.account.imap.tls,
      username: req.account.imap.username,
      secret: token,
      authKind: req.account.auth_kind,
      requiresImapId: req.account.requires_imap_id,
      rejectUnauthorized: this.rejectUnauthorized,
    });
    try {
      await imap.connect();
      await imap.selectMailbox(folder.path);
      const fetched = await imap.fetchMessagesByUids([rec.uid], false);
      const item = fetched[0];
      if (!item) return { ok: false };
      const msg = this.processRawMessage(
        req.account.id,
        folder.id,
        folder.special_use,
        item.uid,
        item.raw,
        {
          isUnread: item.isUnread,
          isFlagged: item.isFlagged,
          flagColor: item.flagColor,
          isAnswered: item.isAnswered,
          isForwarded: item.isForwarded,
          size: item.size,
          internalDateMs: item.internalDateMs,
        },
        req.smimeIdentities,
        req.trustedCertPems,
        rec.id,
      );
      cache.upsertMessage(msg);
      return { ok: true };
    } finally {
      await imap.close();
    }
  }

  private importFile(req: Extract<MailWorkerRequest, { cmd: "import_file" }>): { imported: number } {
    const cache = this.ensureCache();
    const raw = new Uint8Array(readFileSync(req.filePath));
    const items = req.format === "mbox" ? splitMboxMessages(raw) : [raw];
    const folder = cache.getFolder(req.folderId) ?? cache.upsertFolder({
      id: req.folderId || ulid(),
      account_id: req.accountId,
      path: "Imported",
      delimiter: "/",
      name: "Imported",
      special_use: "archive",
      uid_validity: 1,
    });
    let uid = cache.highestUidInFolder(folder.id);
    let imported = 0;
    for (const eml of items) {
      uid += 1;
      const msg = this.processRawMessage(
        req.accountId,
        folder.id,
        folder.special_use,
        uid,
        eml,
        { isUnread: false, isFlagged: false, flagColor: null, isAnswered: false, isForwarded: false, size: eml.byteLength, internalDateMs: null },
        [],
        [],
      );
      cache.upsertMessage(msg);
      imported += 1;
    }
    this.emitEvent({ kind: "evt", type: "folder_changed", payload: { account_id: req.accountId, folder_ids: [folder.id] } });
    return { imported };
  }

  private async loadRemoteImages(messageId: string): Promise<{ html: string | null; loadedCount: number }> {
    const cache = this.ensureCache();
    const row = cache.db.query<{ html_body: string | null }, [string]>("SELECT html_body FROM messages WHERE id = ?").get(messageId);
    if (!row?.html_body) return { html: null, loadedCount: 0 };
    let html = row.html_body;
    const matches = [...html.matchAll(/data-df-blocked-src=(["'])(https?:\/\/[^"']+)\1\s+src=""/gi)];
    let loadedCount = 0;
    for (const m of matches) {
      const url = m[2]!;
      const dataUri = await fetchRemoteImageAsDataUri(url);
      if (dataUri) {
        html = html.replace(m[0], `src="${dataUri}"`);
        loadedCount += 1;
      }
    }
    if (loadedCount > 0) {
      cache.db.run("UPDATE messages SET html_body = ? WHERE id = ?", [html, messageId]);
    }
    return { html, loadedCount };
  }
}

function buildSyncCriteria(syncDays: number): string {
  if (syncDays <= 0) return "ALL";
  const since = new Date(Date.now() - syncDays * 86_400_000);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `SINCE ${since.getUTCDate()}-${months[since.getUTCMonth()]}-${since.getUTCFullYear()}`;
}

/** `--mail-sync` child process main loop: reads NDJSON requests from stdin and handles them concurrently so long syncs never starve sends or ops. */
export async function runMailSyncWorker(): Promise<void> {
  const write = (obj: MailWorkerResponse | MailWorkerEvent) => {
    process.stdout.write(`${JSON.stringify(obj)}\n`);
  };
  const engine = new MailWorkerEngine((evt) => write(evt));
  const decoder = new TextDecoder();
  let pending = "";
  let shuttingDown = false;
  for await (const chunk of Bun.stdin.stream()) {
    pending += decoder.decode(chunk, { stream: true });
    let nl = pending.indexOf("\n");
    while (nl !== -1) {
      const line = pending.slice(0, nl).trim();
      pending = pending.slice(nl + 1);
      if (line) {
        let req: MailWorkerRequest | null = null;
        try {
          req = JSON.parse(line) as MailWorkerRequest;
        } catch (err) {
          write({ kind: "res", reqId: "unknown", ok: false, error: err instanceof Error ? err.message : String(err) });
          nl = pending.indexOf("\n");
          continue;
        }
        if (req.cmd === "shutdown") {
          shuttingDown = true;
          try {
            const data = await engine.handle(req);
            write({ kind: "res", reqId: req.reqId, ok: true, data });
          } catch (err) {
            write({ kind: "res", reqId: req.reqId, ok: false, error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        const current = req;
        // Run `init` synchronously before subsequent commands; run all other commands concurrently.
        if (current.cmd === "init") {
          try {
            const data = await engine.handle(current);
            write({ kind: "res", reqId: current.reqId, ok: true, data });
          } catch (err) {
            write({ kind: "res", reqId: current.reqId, ok: false, error: err instanceof Error ? err.message : String(err) });
          }
        } else {
          void engine
            .handle(current)
            .then((data) => {
              if (!shuttingDown) write({ kind: "res", reqId: current.reqId, ok: true, data });
            })
            .catch((err) => {
              if (!shuttingDown) write({ kind: "res", reqId: current.reqId, ok: false, error: err instanceof Error ? err.message : String(err) });
            });
        }
      }
      nl = pending.indexOf("\n");
    }
  }
}
