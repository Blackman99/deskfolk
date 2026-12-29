/**
 * Reversible write handlers for mail tools (`mail_draft`, `mail_organize`, `mail_save_attachment`) (ADR 0126).
 */
import { existsSync, readFileSync } from "node:fs";
import {
  isMailFlagColor,
  type MailAddress,
  type MailBatchOp,
  type MailFlagColor,
  type MailMessageDetail,
  type MailOutboxItem,
} from "@real-bot/protocol";
import type { ToolResult } from "../collab-tools";
import { assertSafeEmailAddress, buildMimeMessage } from "../mail/mime";
import type { MailService } from "../mail/service";
import type { MailSupervisor } from "../mail/supervisor";
import type { Store } from "../store";
import { toolFail as fail } from "../tool-result";
import {
  assertAccountCapability,
  authorizedAccountsFor,
  stageOutboundAttachment,
  writeIsolatedMailFile,
  type MailCaller,
} from "./policy";

export type MailWriteDeps = {
  store: Store;
  mail: MailSupervisor;
  service: MailService;
  caller: MailCaller;
  markTainted: () => void;
};

function parseSafeAddressList(raw: unknown): { ok: true; list: MailAddress[] } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, list: [] };
  if (!Array.isArray(raw)) return { ok: false, error: "address list must be an array of email strings" };
  const out: MailAddress[] = [];
  for (const item of raw) {
    if (typeof item !== "string") return { ok: false, error: "each recipient must be a string" };
    try {
      const address = assertSafeEmailAddress(item, "recipient");
      out.push({ name: "", address });
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "invalid email address" };
    }
  }
  return { ok: true, list: out };
}

/** The mail a forward passes on, under the words that go with it. */
function forwardedText(src: MailMessageDetail): string {
  const people = (list: MailAddress[]) => list.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(", ");
  return ["", "", "---------- Forwarded message ----------", `From: ${people(src.from)}`, `Date: ${new Date(src.date_ms).toUTCString()}`,
    `Subject: ${src.subject}`, `To: ${people(src.to)}`, "", src.text_body].join("\n");
}

function checkWriteMode(caller: MailCaller, label: string): ToolResult | null {
  if (caller.isConsultant) return fail("permission_denied", `Consultants cannot ${label}.`);
  if (caller.isReadOnlyTurn || caller.permissionMode === "read_only") {
    return fail("permission_denied", `Cannot ${label} in read-only mode.`);
  }
  if (caller.isPlanMode) {
    return fail("permission_denied", `Cannot ${label} while plan mode is active.`);
  }
  return null;
}

/** A draft you wrote is yours: an agent changes, sends back or throws away only what an agent wrote. */
function agentsOwnDraft(draft: MailOutboxItem): ToolResult | null {
  return draft.drafted_by === null
    ? fail("permission_denied", "The user wrote this draft: leave it as it is, and create a draft of your own instead.")
    : null;
}

export async function runMailDraft(
  args: Record<string, unknown>,
  deps: MailWriteDeps,
): Promise<ToolResult> {
  const op = String(args.op ?? "");
  const { store, mail, service, caller, markTainted } = deps;

  if (op === "list") {
    const allowed = authorizedAccountsFor(store, caller, "compose");
    if (allowed.length === 0) return fail("permission_denied", "No mail accounts grant compose access.");
    const allowedIds = new Set(allowed.map((x) => x.account.id));
    const reqAccountId = typeof args.account_id === "string" && args.account_id.trim() ? args.account_id.trim() : undefined;
    if (reqAccountId && !allowedIds.has(reqAccountId)) {
      return fail("permission_denied", `Account ${reqAccountId} is not authorized for drafts.`);
    }
    const items = service
      .listOutbox({ account_id: reqAccountId, states: ["draft", "undo_wait", "scheduled", "failed_retryable", "failed_permanent"] })
      .filter((i) => allowedIds.has(i.account_id))
      .slice(0, 20)
      .map((d) => ({
        id: d.id,
        account_id: d.account_id,
        state: d.state,
        from_address: d.from_address,
        to: d.to.map((a) => a.address),
        cc: d.cc.map((a) => a.address),
        bcc: d.bcc.map((a) => a.address),
        subject: d.subject,
        written_by_user: d.drafted_by === null,
        reply_mode: d.reply_mode,
        attachments: d.attachments.map((a) => ({ id: a.id, filename: a.filename, size: a.size, sha256: a.sha256 ?? null })),
        smime_sign: d.smime_sign,
        smime_encrypt: d.smime_encrypt,
        scheduled_at: d.scheduled_at,
        undo_until: d.undo_until,
        updated_at: d.updated_at,
      }));
    return { ok: true, data: { drafts: items }, emitted: [] };
  }

  const blocked = checkWriteMode(caller, "modify drafts");
  if (blocked) return blocked;

  if (op === "create" || op === "reply" || op === "reply_all" || op === "forward") {
    const accountId = String(args.account_id ?? "").trim();
    if (!accountId) return fail("invalid_args", "account_id is required");
    const gate = assertAccountCapability(store, accountId, caller, "compose");
    if (!gate.ok) return fail("permission_denied", gate.message);

    const parsedTo = parseSafeAddressList(args.to);
    if (!parsedTo.ok) return fail("invalid_args", parsedTo.error);
    const parsedCc = parseSafeAddressList(args.cc);
    if (!parsedCc.ok) return fail("invalid_args", parsedCc.error);
    const parsedBcc = parseSafeAddressList(args.bcc);
    if (!parsedBcc.ok) return fail("invalid_args", parsedBcc.error);

    let to = parsedTo.list;
    let cc = parsedCc.list;
    const bcc = parsedBcc.list;
    let subject = typeof args.subject === "string" ? args.subject : "";
    let inReplyTo: string | null = null;
    let references: string[] = [];
    let forwarded = "";
    const sourceMessageId = typeof args.source_message_id === "string" && args.source_message_id.trim()
      ? args.source_message_id.trim()
      : null;

    if (op !== "create") {
      if (!sourceMessageId) return fail("invalid_args", "source_message_id is required for reply/reply_all/forward");
      const src = service.getMessageDetail(sourceMessageId);
      if (!src || src.account_id !== gate.account.id) {
        return fail("not_found", "source message not found in this account");
      }
      if (op === "reply" || op === "reply_all") {
        inReplyTo = src.message_id;
        references = [src.message_id];
        if (!subject) subject = /^re:/i.test(src.subject) ? src.subject : `Re: ${src.subject}`;
        if (to.length === 0) {
          const replyTargets = src.reply_to.length > 0 ? src.reply_to : src.from;
          to = replyTargets.filter((a) => a.address.toLowerCase() !== gate.account.email.toLowerCase());
          if (to.length === 0) to = replyTargets;
        }
        if (op === "reply_all" && cc.length === 0) {
          const seen = new Set([gate.account.email.toLowerCase(), ...to.map((a) => a.address.toLowerCase())]);
          cc = [...src.to, ...src.cc].filter((a) => {
            const k = a.address.toLowerCase();
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
          });
        }
      } else if (op === "forward") {
        if (!subject) subject = /^fwd:/i.test(src.subject) ? src.subject : `Fwd: ${src.subject}`;
        // What is passed on is the mail itself, from here on in a draft: as good as having read it.
        markTainted();
        forwarded = forwardedText(src);
      }
    }

    let fromAddress = gate.account.email;
    let fromName = gate.account.label;
    if (typeof args.from_address === "string" && args.from_address.trim()) {
      const requested = args.from_address.trim().toLowerCase();
      const alias = gate.account.aliases.find((a) => a.email.toLowerCase() === requested);
      if (requested !== gate.account.email.toLowerCase() && !alias) {
        return fail("invalid_args", `from_address ${requested} is not a configured alias on this account`);
      }
      fromAddress = alias ? alias.email : gate.account.email;
      fromName = alias ? alias.name : gate.account.label;
    }
    if (typeof args.from_name === "string" && args.from_name.trim()) fromName = args.from_name.trim();

    if (args.smime_encrypt === true && bcc.length > 0) {
      return fail("invalid_args", "S/MIME encryption cannot be used with Bcc recipients");
    }

    const draft = service.createDraft({
      account_id: gate.account.id,
      from_address: fromAddress,
      from_name: fromName,
      to,
      cc,
      bcc,
      subject,
      text_body: `${String(args.text_body ?? "")}${forwarded}`,
      html_body: typeof args.html_body === "string" && !forwarded ? args.html_body : null,
      in_reply_to: inReplyTo,
      references,
      reply_mode: op === "create" ? "new" : op,
      source_message_id: sourceMessageId,
      smime_sign: args.smime_sign === true,
      smime_encrypt: args.smime_encrypt === true,
      created_by_bot_id: caller.surface === "bot" ? caller.actorId : null,
      drafted_by: caller.surface,
    });
    return {
      ok: true,
      data: { draft_id: draft.id, state: draft.state, account_id: draft.account_id, account: gate.account.email,
        ...(forwarded ? { note: "The original mail's text was added below yours; its attachments were not." } : {}) },
      emitted: [],
    };
  }

  if (op === "update") {
    const draftId = String(args.draft_id ?? "").trim();
    if (!draftId) return fail("invalid_args", "draft_id is required");
    const existing = store.getMailOutboxItem(draftId);
    const gate = assertAccountCapability(store, existing.account_id, caller, "compose");
    if (!gate.ok) return fail("permission_denied", gate.message);
    const yours = agentsOwnDraft(existing);
    if (yours) return yours;

    const patch: Record<string, unknown> = {};
    if (args.to !== undefined) {
      const p = parseSafeAddressList(args.to);
      if (!p.ok) return fail("invalid_args", p.error);
      patch.to = p.list;
    }
    if (args.cc !== undefined) {
      const p = parseSafeAddressList(args.cc);
      if (!p.ok) return fail("invalid_args", p.error);
      patch.cc = p.list;
    }
    if (args.bcc !== undefined) {
      const p = parseSafeAddressList(args.bcc);
      if (!p.ok) return fail("invalid_args", p.error);
      patch.bcc = p.list;
    }
    if (typeof args.subject === "string") patch.subject = args.subject;
    if (typeof args.text_body === "string") patch.text_body = args.text_body;
    if (args.html_body !== undefined) patch.html_body = typeof args.html_body === "string" ? args.html_body : null;
    if (typeof args.smime_sign === "boolean") patch.smime_sign = args.smime_sign;
    if (typeof args.smime_encrypt === "boolean") patch.smime_encrypt = args.smime_encrypt;
    const updated = service.patchDraft(draftId, patch);
    return { ok: true, data: { draft_id: updated.id, state: updated.state }, emitted: [] };
  }

  if (op === "delete") {
    const draftId = String(args.draft_id ?? "").trim();
    if (!draftId) return fail("invalid_args", "draft_id is required");
    const existing = store.getMailOutboxItem(draftId);
    const gate = assertAccountCapability(store, existing.account_id, caller, "compose");
    if (!gate.ok) return fail("permission_denied", gate.message);
    const yours = agentsOwnDraft(existing);
    if (yours) return yours;
    service.deleteDraft(draftId);
    return { ok: true, data: { deleted: true, draft_id: draftId }, emitted: [] };
  }

  if (op === "undo_send") {
    const draftId = String(args.draft_id ?? "").trim();
    if (!draftId) return fail("invalid_args", "draft_id is required");
    const existing = store.getMailOutboxItem(draftId);
    const gate = assertAccountCapability(store, existing.account_id, caller, "compose");
    if (!gate.ok) return fail("permission_denied", gate.message);
    const yours = agentsOwnDraft(existing);
    if (yours) return yours;
    const reverted = service.undoSend(draftId);
    return { ok: true, data: { draft_id: reverted.id, state: reverted.state }, emitted: [] };
  }

  if (op === "attach_file") {
    const draftId = String(args.draft_id ?? "").trim();
    const filePath = String(args.file_path ?? "").trim();
    if (!draftId || !filePath) return fail("invalid_args", "draft_id and file_path are required");
    if (!caller.rootDir) return fail("failed", "no workspace or project directory is bound for attachment staging");
    const existing = store.getMailOutboxItem(draftId);
    if (existing.state !== "draft") return fail("conflict", `cannot attach files to outbox item in state ${existing.state}`);
    const gate = assertAccountCapability(store, existing.account_id, caller, "compose");
    if (!gate.ok) return fail("permission_denied", gate.message);
    const yours = agentsOwnDraft(existing);
    if (yours) return yours;

    const staged = stageOutboundAttachment({
      rawPath: filePath,
      rootDir: caller.rootDir,
      stagingRootDir: mail.getCache().blobDir,
      draftId,
      configDirs: store.allAgentConfigDirs(),
    });
    if (!staged.ok) return fail("permission_denied", staged.message);
    const nextAttachments = [...existing.attachments, staged.attachment];
    const updated = service.patchDraft(draftId, { attachments: nextAttachments });
    return {
      ok: true,
      data: {
        draft_id: updated.id,
        attachment: {
          id: staged.attachment.id,
          filename: staged.attachment.filename,
          mime_type: staged.attachment.mime_type,
          size: staged.attachment.size,
          sha256: staged.attachment.sha256,
        },
        attachment_count: updated.attachments.length,
      },
      emitted: [],
    };
  }

  return fail("invalid_args", `unsupported mail_draft op: ${op}`);
}

export function runMailOrganize(
  args: Record<string, unknown>,
  deps: MailWriteDeps,
): ToolResult {
  const op = String(args.op ?? "");
  const { store, mail, service, caller } = deps;

  if (op === "reminder_list") {
    const allowed = authorizedAccountsFor(store, caller, "organize");
    if (allowed.length === 0) return fail("permission_denied", "No mail accounts grant organize access.");
    const allowedIds = new Set(allowed.map((x) => x.account.id));
    const items = store.listMailReminders().filter((r) => allowedIds.has(r.account_id)).slice(0, 40);
    return { ok: true, data: { reminders: items }, emitted: [] };
  }

  const blocked = checkWriteMode(caller, "organize mail");
  if (blocked) return blocked;

  if (op === "reminder_create") {
    const messageId = String(args.message_id ?? "").trim();
    const remindAt = String(args.remind_at ?? "").trim();
    if (!messageId || !remindAt) return fail("invalid_args", "message_id and remind_at are required");
    const detail = service.getMessageDetail(messageId);
    if (!detail) return fail("not_found", "message not found");
    const gate = assertAccountCapability(store, detail.account_id, caller, "organize");
    if (!gate.ok) return fail("permission_denied", gate.message);
    const rem = service.createReminder({
      account_id: detail.account_id,
      message_id: detail.id,
      thread_id: detail.thread_id,
      subject: detail.subject,
      from_label: detail.from[0]?.name || detail.from[0]?.address || "",
      remind_at: remindAt,
    });
    return { ok: true, data: { reminder: rem }, emitted: [] };
  }

  if (op === "reminder_update") {
    const reminderId = String(args.reminder_id ?? "").trim();
    if (!reminderId) return fail("invalid_args", "reminder_id is required");
    const existing = store.listMailReminders().find((r) => r.id === reminderId);
    if (!existing) return fail("not_found", "reminder not found");
    const gate = assertAccountCapability(store, existing.account_id, caller, "organize");
    if (!gate.ok) return fail("permission_denied", gate.message);
    const status = (args.reminder_status === "pending" || args.reminder_status === "done" || args.reminder_status === "dismissed")
      ? args.reminder_status
      : "done";
    const updated = service.updateReminderStatus(
      reminderId,
      status,
      typeof args.remind_at === "string" ? args.remind_at : undefined,
    );
    return { ok: true, data: { reminder: updated }, emitted: [] };
  }

  const messageIds = Array.isArray(args.message_ids)
    ? args.message_ids.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    : [];
  if (messageIds.length === 0) return fail("invalid_args", "message_ids is required");
  if (messageIds.length > 50) return fail("invalid_args", "at most 50 message_ids per organize call");

  // Verify every message belongs to an account granting `organize` to this caller.
  for (const id of messageIds) {
    const raw = mail.getCache().getMessageByIdRaw(id);
    if (!raw) return fail("not_found", `message ${id} not found`);
    const gate = assertAccountCapability(store, raw.account_id, caller, "organize");
    if (!gate.ok) return fail("permission_denied", gate.message);
  }

  let batchOp: MailBatchOp;
  switch (op) {
    case "mark_read":
      batchOp = { op: "mark_read" };
      break;
    case "mark_unread":
      batchOp = { op: "mark_unread" };
      break;
    case "set_flag": {
      const color = typeof args.flag_color === "string" && isMailFlagColor(args.flag_color)
        ? (args.flag_color as MailFlagColor)
        : "red";
      batchOp = { op: "set_flag", color };
      break;
    }
    case "clear_flag":
      batchOp = { op: "clear_flag" };
      break;
    case "archive":
      batchOp = { op: "archive" };
      break;
    case "mark_junk":
      batchOp = { op: "mark_junk" };
      break;
    case "move_trash":
      batchOp = { op: "move_trash" };
      break;
    case "mute_thread":
      batchOp = { op: "mute_thread", muted: args.muted !== false };
      break;
    case "move_folder":
    case "copy_folder": {
      const targetFolderId = String(args.target_folder_id ?? "").trim();
      if (!targetFolderId) return fail("invalid_args", "target_folder_id is required");
      const targetFolder = mail.getCache().getFolder(targetFolderId);
      if (!targetFolder) return fail("not_found", "target folder not found");
      const fGate = assertAccountCapability(store, targetFolder.account_id, caller, "organize");
      if (!fGate.ok) return fail("permission_denied", fGate.message);
      batchOp = { op, target_folder_id: targetFolderId };
      break;
    }
    default:
      return fail("invalid_args", `unsupported mail_organize op: ${op}`);
  }

  const res = service.applyBatchOp(messageIds, batchOp);
  return { ok: true, data: { ...res, op }, emitted: [] };
}

export async function runMailSaveAttachment(
  args: Record<string, unknown>,
  deps: MailWriteDeps,
): Promise<ToolResult> {
  const op = String(args.op ?? "");
  const messageId = String(args.message_id ?? "").trim();
  const { store, mail, service, caller, markTainted } = deps;
  const blocked = checkWriteMode(caller, "save mail attachments");
  if (blocked) return blocked;
  if (!caller.rootDir) return fail("failed", "no workspace or project directory configured");
  if (!messageId) return fail("invalid_args", "message_id is required");

  const raw = mail.getCache().getMessageByIdRaw(messageId);
  if (!raw) return fail("not_found", "message not found");
  const readGate = assertAccountCapability(store, raw.account_id, caller, "read");
  if (!readGate.ok) return fail("permission_denied", readGate.message);
  const orgGate = assertAccountCapability(store, raw.account_id, caller, "organize");
  if (!orgGate.ok) return fail("permission_denied", orgGate.message);

  // Exporting external email data taints the turn/session immediately.
  markTainted();

  if (op === "export_eml") {
    const detail = service.getMessageDetail(messageId);
    if (!detail) return fail("not_found", "message not found");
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
    const saved = writeIsolatedMailFile({
      surface: caller.surface,
      rootDir: caller.rootDir,
      workDir: caller.workDir,
      messageId: detail.id,
      seqIndex: 1,
      rawFilename: `${detail.subject || detail.id}.eml`,
      bytes: eml,
    });
    return { ok: true, data: { saved_path: saved.relPath, size: eml.byteLength }, emitted: [] };
  }

  if (op === "save_attachment") {
    const attachmentId = String(args.attachment_id ?? "").trim();
    if (!attachmentId) return fail("invalid_args", "attachment_id is required");
    let att = mail.getCache().getAttachmentRecord(attachmentId);
    if (!att || att.message_id !== messageId) {
      return fail("not_found", "attachment not found on this message");
    }
    if (!att.local_path || !existsSync(att.local_path)) {
      await service.fetchMessageBody(messageId);
      att = mail.getCache().getAttachmentRecord(attachmentId);
    }
    if (!att || !att.local_path || !existsSync(att.local_path)) {
      return fail("not_found", "attachment content is not available on disk");
    }
    const detail = service.getMessageDetail(messageId);
    const idx = Math.max(1, (detail?.attachments.findIndex((a) => a.id === attachmentId) ?? 0) + 1);
    const bytes = new Uint8Array(readFileSync(att.local_path));
    const saved = writeIsolatedMailFile({
      surface: caller.surface,
      rootDir: caller.rootDir,
      workDir: caller.workDir,
      messageId,
      seqIndex: idx,
      rawFilename: att.filename,
      bytes,
    });
    return {
      ok: true,
      data: {
        saved_path: saved.relPath,
        filename: att.filename,
        mime_type: att.mime_type,
        size: bytes.byteLength,
      },
      emitted: [],
    };
  }

  return fail("invalid_args", `unsupported mail_save_attachment op: ${op}`);
}
