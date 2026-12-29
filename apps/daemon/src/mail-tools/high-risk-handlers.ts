/**
 * High-risk mail tool handlers (`mail_send` and `mail_manage`) + atomic hash-checked execution
 * of approved `mail_action_requests` (ADR 0126).
 */
import type { MailActionRequest, MailOutboxItem, MailRule } from "@real-bot/protocol";
import type { ToolResult } from "../collab-tools";
import { HttpError } from "../errors";
import { isoNow } from "../ids";
import type { MailService } from "../mail/service";
import type { MailSupervisor } from "../mail/supervisor";
import type { Store } from "../store";
import { computeDraftSendHash, computePayloadHash } from "../store/mail-action-requests";
import { sayIn } from "../text";
import { toolFail as fail } from "../tool-result";
import { sendCardText, type SendOp } from "./approval-text";
import {
  assertAccountCapability,
  evaluateSendPolicy,
  type MailCaller,
} from "./policy";

export type MailHighRiskDeps = {
  store: Store;
  mail: MailSupervisor;
  service: MailService;
  caller: MailCaller;
};

function isSourceAutoOrList(service: MailService, sourceMessageId: string | null): boolean {
  if (!sourceMessageId) return false;
  const detail = service.getMessageDetail(sourceMessageId);
  if (!detail) return false;
  return detail.raw_headers.some((h) => {
    const k = h.name.toLowerCase();
    const v = h.value.trim().toLowerCase();
    if (k === "list-id" || k === "list-unsubscribe") return true;
    if (k === "auto-submitted" && v && v !== "no") return true;
    if (k === "precedence" && (v === "bulk" || v === "list" || v === "auto_reply")) return true;
    return false;
  });
}

/**
 * Executes an already-pending `mail_action_requests` row after verifying its SHA-256 content hash
 * still matches the live draft (for send operations) or payload (for manage operations).
 */
export async function executeApprovedMailActionRequest(
  store: Store,
  service: MailService,
  requestId: string,
  expectedSha256?: string,
): Promise<{ request: MailActionRequest; result: Record<string, unknown> }> {
  const req = store.getMailActionRequest(requestId);
  if (req.status !== "pending") {
    throw new HttpError(409, "conflict", `mail action request ${requestId} is ${req.status}`);
  }
  if (expectedSha256 && expectedSha256 !== req.content_sha256) {
    throw new HttpError(409, "hash_mismatch", "content hash mismatch");
  }

  // Send-family operations: re-hash live draft BEFORE approving so any edit invalidates execution.
  if (req.action_kind === "send" || req.action_kind === "schedule" || req.action_kind === "reschedule" || req.action_kind === "retry") {
    if (!req.draft_id) throw new HttpError(422, "invalid_args", "missing draft_id");
    const liveDraft = store.getMailOutboxItem(req.draft_id);
    const liveHash = computeDraftSendHash(liveDraft, {
      op: req.action_kind,
      scheduled_at: req.payload.scheduled_at ?? null,
    });
    if (liveHash !== req.content_sha256) {
      store.decideMailActionRequest(req.id, "invalidated");
      throw new HttpError(409, "hash_mismatch", "draft content changed after approval card was created; approval invalidated");
    }
    const decided = store.decideMailActionRequest(req.id, "approved", liveHash);
    let item: MailOutboxItem;
    if (req.action_kind === "send") {
      item = service.submitDraft(liveDraft.id);
    } else if (req.action_kind === "schedule") {
      item = service.submitDraft(liveDraft.id, { scheduled_at: String(req.payload.scheduled_at ?? "") });
    } else if (req.action_kind === "reschedule") {
      item = service.rescheduleOutbox(liveDraft.id, String(req.payload.scheduled_at ?? ""));
    } else {
      item = service.retryOutbox(liveDraft.id, { forceAmbiguous: false });
    }
    store.recordAgentMailSend({
      account_id: liveDraft.account_id,
      surface: req.source_surface,
      actor_id: req.source_actor_id,
      draft_id: liveDraft.id,
      recipient_count: liveDraft.to.length + liveDraft.cc.length + liveDraft.bcc.length,
    });
    service.actionRequestsChanged();
    return { request: decided, result: { draft_id: item.id, state: item.state, scheduled_at: item.scheduled_at, undo_until: item.undo_until } };
  }

  // Management operations: verify payload hash & execute.
  const payloadHash = computePayloadHash(req.payload);
  if (payloadHash !== req.content_sha256) {
    store.decideMailActionRequest(req.id, "invalidated");
    throw new HttpError(409, "hash_mismatch", "management payload hash mismatch");
  }
  const decided = store.decideMailActionRequest(req.id, "approved", payloadHash);
  const p = req.payload;
  const op = String(p.op ?? "");

  switch (op) {
    case "delete_forever": {
      const ids = Array.isArray(p.message_ids) ? (p.message_ids as string[]) : [];
      const res = service.applyBatchOp(ids, { op: "delete_forever" });
      return { request: decided, result: res };
    }
    case "folder_create": {
      const folder = await service.createFolder(String(p.account_id), String(p.folder_path));
      return { request: decided, result: { folder } };
    }
    case "folder_rename": {
      const folder = await service.renameFolder(String(p.folder_id), String(p.folder_path));
      return { request: decided, result: { folder } };
    }
    case "folder_delete": {
      await service.deleteFolder(String(p.folder_id));
      return { request: decided, result: { deleted: true, folder_id: p.folder_id } };
    }
    case "rule_upsert": {
      const rule = service.upsertRule(p.rule as Parameters<Store["upsertMailRule"]>[0]);
      return { request: decided, result: { rule } };
    }
    case "rule_delete": {
      service.deleteRule(String(p.id));
      return { request: decided, result: { deleted: true, id: p.id } };
    }
    case "smart_mailbox_upsert": {
      const box = service.upsertSmartMailbox(p.smart_mailbox as Parameters<Store["upsertMailSmartMailbox"]>[0]);
      return { request: decided, result: { smart_mailbox: box } };
    }
    case "smart_mailbox_delete": {
      service.deleteSmartMailbox(String(p.id));
      return { request: decided, result: { deleted: true, id: p.id } };
    }
    case "vip_add": {
      const vip = service.addVip(String(p.email), String(p.name ?? ""));
      return { request: decided, result: { vip } };
    }
    case "vip_remove": {
      service.deleteVip(String(p.email || p.id));
      return { request: decided, result: { deleted: true } };
    }
    case "blocked_add": {
      const blocked = service.addBlockedSender(String(p.pattern), p.block_action === "trash" ? "trash" : "junk");
      return { request: decided, result: { blocked } };
    }
    case "blocked_remove": {
      service.deleteBlockedSender(String(p.id));
      return { request: decided, result: { deleted: true, id: p.id } };
    }
    default:
      throw new HttpError(422, "invalid_args", `unknown managed mail op: ${op}`);
  }
}

/** You said no on the card: the same request is not left waiting in Settings › Mail. */
export function rejectRequest(store: Store, service: MailService, id: string): void {
  try {
    store.decideMailActionRequest(id, "rejected");
    service.actionRequestsChanged();
  } catch {
    // decided meanwhile, or gone with its account
  }
}

export function runMailSend(
  args: Record<string, unknown>,
  deps: MailHighRiskDeps,
): ToolResult {
  const op = String(args.op ?? "");
  const draftId = String(args.draft_id ?? "").trim();
  const { store, service, caller } = deps;

  if (!["send", "schedule", "reschedule", "retry"].includes(op)) {
    return fail("invalid_args", `unsupported mail_send op: ${op}`);
  }
  if (!draftId) return fail("invalid_args", "draft_id is required");

  const draft = store.getMailOutboxItem(draftId);
  const gate = assertAccountCapability(store, draft.account_id, caller, "compose");
  if (!gate.ok) return fail("permission_denied", gate.message);

  const scheduledAt = typeof args.scheduled_at === "string" && args.scheduled_at.trim() ? args.scheduled_at.trim() : null;
  if (op === "schedule" || op === "reschedule") {
    if (!scheduledAt) return fail("invalid_args", "scheduled_at is required");
    const ts = Date.parse(scheduledAt);
    if (!Number.isFinite(ts) || ts <= Date.now()) return fail("invalid_args", "scheduled_at must be a future ISO timestamp");
  }
  if (op === "reschedule" && draft.state !== "scheduled") {
    return fail("conflict", `cannot reschedule item in state ${draft.state}; only scheduled items may be rescheduled`);
  }
  if (op === "retry" && draft.state !== "failed_retryable" && draft.state !== "failed_permanent") {
    return fail("conflict", `cannot retry item in state ${draft.state}`);
  }

  const recentHourlySends = store.countRecentAgentMailSends(draft.account_id);
  const replyTargetIsAutoOrList = isSourceAutoOrList(service, draft.source_message_id);
  const policy = evaluateSendPolicy({
    caller,
    grant: gate.grant,
    draft,
    recentHourlySends,
    replyTargetIsAutoOrList,
  });

  if (policy.kind === "refuse") {
    return fail("permission_denied", policy.reason);
  }

  // Direct send permitted under strict allowlist + quota + taint guardrails (always with >=30s undo buffer).
  if (policy.kind === "allow_direct") {
    let submitted: MailOutboxItem;
    if (op === "send") {
      submitted = service.submitDraft(draft.id, {
        minUndoSeconds: policy.minUndoSeconds,
      });
    } else if (op === "schedule") {
      submitted = service.submitDraft(draft.id, { scheduled_at: scheduledAt });
    } else if (op === "reschedule") {
      submitted = service.rescheduleOutbox(draft.id, scheduledAt!);
    } else {
      submitted = service.retryOutbox(draft.id, { forceAmbiguous: false });
    }
    store.recordAgentMailSend({
      account_id: draft.account_id,
      surface: caller.surface,
      actor_id: caller.actorId,
      draft_id: draft.id,
      recipient_count: draft.to.length + draft.cc.length + draft.bcc.length,
    });
    return {
      ok: true,
      data: {
        draft_id: submitted.id,
        state: submitted.state,
        undo_until: submitted.undo_until,
        scheduled_at: submitted.scheduled_at,
        auto_sent: true,
      },
      emitted: [],
    };
  }

  // Create durable content-hashed approval request + return waitApproval for in-turn card.
  const contentHash = computeDraftSendHash(draft, { op, scheduled_at: scheduledAt });
  const summary = sendCardText(draft, op as SendOp, policy.cause, scheduledAt, store.settingsCached().locale);
  const req = store.createMailActionRequest({
    account_id: draft.account_id,
    action_kind: op as "send" | "schedule" | "reschedule" | "retry",
    draft_id: draft.id,
    payload: { op, draft_id: draft.id, scheduled_at: scheduledAt },
    content_sha256: contentHash,
    source_surface: caller.surface,
    source_session_id: caller.sessionId,
    source_actor_id: caller.actorId,
    summary,
  });
  service.actionRequestsChanged();

  return {
    ok: true,
    data: { request_id: req.id, content_sha256: req.content_sha256 },
    waitApproval: {
      kind_key: "mail-send",
      target: draft.to.map((a) => a.address).join(", "),
      summary,
      run: async () => {
        try {
          const executed = await executeApprovedMailActionRequest(store, service, req.id, req.content_sha256);
          return { ok: true, data: { request_id: req.id, ...executed.result }, emitted: [] };
        } catch (err) {
          return fail("conflict", err instanceof Error ? err.message : String(err));
        }
      },
      denied: () => rejectRequest(store, service, req.id),
    },
    emitted: [],
  };
}

/** A rule this account's: one of another account, or for all of them, is not this grant's to touch. */
function ruleOf(store: Store, id: string, accountId: string): MailRule | undefined {
  return store.listMailRules().find((rule) => rule.id === id && rule.account_id === accountId);
}

export function runMailManage(
  args: Record<string, unknown>,
  deps: MailHighRiskDeps,
): ToolResult {
  const op = String(args.op ?? "");
  const accountId = String(args.account_id ?? "").trim();
  const { store, mail, service, caller } = deps;

  if (caller.isConsultant) return fail("permission_denied", "Consultants cannot manage mail.");
  if (caller.isReadOnlyTurn || caller.permissionMode === "read_only") {
    return fail("permission_denied", "High-risk mail management is refused in read-only mode.");
  }
  if (caller.isPlanMode) {
    return fail("permission_denied", "High-risk mail management is refused while plan mode is active.");
  }
  if (!accountId) return fail("invalid_args", "account_id is required");

  const gate = assertAccountCapability(store, accountId, caller, "manage");
  if (!gate.ok) return fail("permission_denied", gate.message);

  const say = sayIn(store.settingsCached().locale);
  /** A rule as written, its folders by path rather than by id. */
  const withFolderNames = (value: unknown) => JSON.stringify(value).replace(/"folder_id":"([^"]+)"/g, (whole, id: string) => {
    const folder = mail.getCache().getFolder(id);
    return folder ? `"folder":${JSON.stringify(folder.path)}` : whole;
  });
  const everywhere = say("（对所有邮箱生效）", " (for every mailbox)");
  let payload: Record<string, unknown>;
  let target: string;
  let summary: string;

  switch (op) {
    case "delete_forever": {
      const ids = Array.isArray(args.message_ids)
        ? args.message_ids.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        : [];
      if (!ids.length) return fail("invalid_args", "message_ids is required");
      if (ids.length > 50) return fail("invalid_args", "at most 50 messages per delete_forever call");
      const previews: string[] = [];
      for (const id of ids) {
        const detail = service.getMessageDetail(id);
        if (!detail) return fail("not_found", `message ${id} not found`);
        const g = assertAccountCapability(store, detail.account_id, caller, "manage");
        if (!g.ok) return fail("permission_denied", g.message);
        previews.push(`- ${detail.subject || "(no subject)"} (${detail.from[0]?.address ?? "unknown"})`);
      }
      payload = { op, account_id: accountId, message_ids: ids };
      target = `${ids.length} message(s)`;
      const more = previews.length > 20 ? `\n${say(`……还有 ${previews.length - 20} 封`, `… and ${previews.length - 20} more`)}` : "";
      summary = `${say(`永久删除 ${ids.length} 封邮件，不能恢复：`, `Permanently delete ${ids.length} mail(s), with no way back:`)}\n${previews.slice(0, 20).join("\n")}${more}`;
      break;
    }
    case "folder_create": {
      const folderPath = String(args.folder_path ?? "").trim();
      if (!folderPath) return fail("invalid_args", "folder_path is required");
      payload = { op, account_id: accountId, folder_path: folderPath };
      target = folderPath;
      summary = say(`在 ${gate.account.email} 新建文件夹「${folderPath}」`, `Create the folder "${folderPath}" on ${gate.account.email}`);
      break;
    }
    case "folder_rename": {
      const folderId = String(args.folder_id ?? "").trim();
      const folderPath = String(args.folder_path ?? "").trim();
      if (!folderId || !folderPath) return fail("invalid_args", "folder_id and folder_path are required");
      const folder = mail.getCache().getFolder(folderId);
      if (!folder || folder.account_id !== accountId) return fail("not_found", "folder not found in this account");
      payload = { op, account_id: accountId, folder_id: folderId, folder_path: folderPath };
      target = folder.path;
      summary = say(`把 ${gate.account.email} 的文件夹「${folder.path}」改名为「${folderPath}」`, `Rename the folder "${folder.path}" on ${gate.account.email} to "${folderPath}"`);
      break;
    }
    case "folder_delete": {
      const folderId = String(args.folder_id ?? "").trim();
      if (!folderId) return fail("invalid_args", "folder_id is required");
      const folder = mail.getCache().getFolder(folderId);
      if (!folder || folder.account_id !== accountId) return fail("not_found", "folder not found in this account");
      payload = { op, account_id: accountId, folder_id: folderId };
      target = folder.path;
      summary = say(`删除 ${gate.account.email} 的文件夹「${folder.path}」和里面的 ${folder.total_count} 封邮件，不能恢复`, `Delete the folder "${folder.path}" on ${gate.account.email} with its ${folder.total_count} mail(s), with no way back`);
      break;
    }
    case "rule_upsert": {
      const name = String(args.name ?? "").trim();
      if (!name || !args.filter || !Array.isArray(args.actions)) {
        return fail("invalid_args", "name, filter, and actions are required for rule_upsert");
      }
      const replaces = typeof args.id === "string" && args.id.trim() ? ruleOf(store, args.id.trim(), accountId) : null;
      if (replaces === undefined) return fail("not_found", "rule not found in this account");
      const rule = {
        ...(typeof args.id === "string" && args.id.trim() ? { id: args.id.trim() } : {}),
        name,
        account_id: accountId,
        enabled: args.enabled !== false,
        filter: args.filter,
        actions: args.actions,
      };
      payload = { op, account_id: accountId, rule };
      target = name;
      summary = [
        replaces
          ? say(`改 ${gate.account.email} 的邮件规则「${replaces.name}」${replaces.name === name ? "" : `，新名字「${name}」`}`, `Change the mail rule "${replaces.name}" on ${gate.account.email}${replaces.name === name ? "" : `, now "${name}"`}`)
          : say(`在 ${gate.account.email} 新建邮件规则「${name}」`, `Create the mail rule "${name}" on ${gate.account.email}`),
        `${say("条件：", "When: ")}${withFolderNames(args.filter)}`,
        `${say("动作：", "Then: ")}${withFolderNames(args.actions)}`,
      ].join("\n");
      break;
    }
    case "rule_delete": {
      const id = String(args.id ?? "").trim();
      if (!id) return fail("invalid_args", "id is required");
      const rule = ruleOf(store, id, accountId);
      if (!rule) return fail("not_found", "rule not found in this account");
      payload = { op, account_id: accountId, id };
      target = rule.name;
      summary = say(`删除 ${gate.account.email} 的邮件规则「${rule.name}」`, `Delete the mail rule "${rule.name}" on ${gate.account.email}`);
      break;
    }
    case "smart_mailbox_upsert": {
      const name = String(args.name ?? "").trim();
      if (!name || !args.filter) return fail("invalid_args", "name and filter are required");
      const smart_mailbox = {
        ...(typeof args.id === "string" && args.id.trim() ? { id: args.id.trim() } : {}),
        name,
        filter: args.filter,
      };
      payload = { op, account_id: accountId, smart_mailbox };
      target = name;
      const replaces = store.listMailSmartMailboxes().find((one) => one.id === smart_mailbox.id);
      if (smart_mailbox.id && !replaces) return fail("not_found", "smart mailbox not found");
      summary = `${replaces ? say(`改智能邮箱「${replaces.name}」`, `Change the smart mailbox "${replaces.name}"`) : say(`新建智能邮箱「${name}」`, `Create the smart mailbox "${name}"`)}${everywhere}\n${say("条件：", "When: ")}${JSON.stringify(args.filter)}`;
      break;
    }
    case "smart_mailbox_delete": {
      const id = String(args.id ?? "").trim();
      if (!id) return fail("invalid_args", "id is required");
      const box = store.listMailSmartMailboxes().find((one) => one.id === id);
      if (!box) return fail("not_found", "smart mailbox not found");
      payload = { op, account_id: accountId, id };
      target = box.name;
      summary = `${say(`删除智能邮箱「${box.name}」`, `Delete the smart mailbox "${box.name}"`)}${everywhere}`;
      break;
    }
    case "vip_add": {
      const email = String(args.email ?? "").trim();
      if (!email) return fail("invalid_args", "email is required");
      payload = { op, account_id: accountId, email, name: String(args.name ?? "") };
      target = email;
      summary = `${say(`把 ${email} 加为 VIP`, `Make ${email} a VIP`)}${everywhere}`;
      break;
    }
    case "vip_remove": {
      const emailOrId = String(args.email ?? args.id ?? "").trim();
      if (!emailOrId) return fail("invalid_args", "email or id is required");
      payload = { op, account_id: accountId, email: emailOrId, id: emailOrId };
      target = emailOrId;
      summary = `${say(`取消 VIP：${emailOrId}`, `Remove the VIP ${emailOrId}`)}${everywhere}`;
      break;
    }
    case "blocked_add": {
      const pattern = String(args.pattern ?? "").trim();
      if (!pattern) return fail("invalid_args", "pattern is required");
      const block_action = args.block_action === "trash" ? "trash" : "junk";
      payload = { op, account_id: accountId, pattern, block_action };
      target = pattern;
      summary = `${say(`屏蔽发件人「${pattern}」，来信直接进${block_action === "trash" ? "废纸篓" : "垃圾邮件"}`, `Block the sender "${pattern}": its mail goes to ${block_action === "trash" ? "Trash" : "Junk"}`)}${everywhere}`;
      break;
    }
    case "blocked_remove": {
      const id = String(args.id ?? "").trim();
      if (!id) return fail("invalid_args", "id is required");
      const blocked = store.listBlockedMailSenders().find((one) => one.id === id);
      if (!blocked) return fail("not_found", "blocked sender not found");
      payload = { op, account_id: accountId, id };
      target = blocked.pattern;
      summary = `${say(`不再屏蔽「${blocked.pattern}」`, `Stop blocking "${blocked.pattern}"`)}${everywhere}`;
      break;
    }
    default:
      return fail("invalid_args", `unsupported mail_manage op: ${op}`);
  }

  const contentHash = computePayloadHash(payload);
  const req = store.createMailActionRequest({
    account_id: accountId,
    action_kind: "manage",
    draft_id: null,
    payload,
    content_sha256: contentHash,
    source_surface: caller.surface,
    source_session_id: caller.sessionId,
    source_actor_id: caller.actorId,
    summary,
  });
  service.actionRequestsChanged();

  // High-risk & global management ALWAYS emits a once-only approval card (ADR 0126).
  return {
    ok: true,
    data: { request_id: req.id, content_sha256: req.content_sha256, created_at: isoNow() },
    waitApproval: {
      kind_key: "mail-manage",
      target,
      summary,
      run: async () => {
        try {
          const executed = await executeApprovedMailActionRequest(store, service, req.id, req.content_sha256);
          return { ok: true, data: { request_id: req.id, ...executed.result }, emitted: [] };
        } catch (err) {
          return fail("conflict", err instanceof Error ? err.message : String(err));
        }
      },
      denied: () => rejectRequest(store, service, req.id),
    },
    emitted: [],
  };
}
