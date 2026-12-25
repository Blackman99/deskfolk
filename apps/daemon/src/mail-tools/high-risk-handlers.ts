/**
 * High-risk mail tool handlers (`mail_send` and `mail_manage`) + atomic hash-checked execution
 * of approved `mail_action_requests` (ADR 0126).
 */
import type { MailActionRequest, MailOutboxItem } from "@real-bot/protocol";
import type { ToolResult } from "../collab-tools";
import { HttpError } from "../errors";
import { isoNow } from "../ids";
import type { MailService } from "../mail/service";
import type { MailSupervisor } from "../mail/supervisor";
import type { Store } from "../store";
import { computeDraftSendHash, computePayloadHash } from "../store/mail-action-requests";
import { toolFail as fail } from "../tool-result";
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
  approved?: boolean;
};

function formatDraftApprovalSummary(
  draft: MailOutboxItem,
  op: string,
  reason: string,
  scheduledAt?: string | null,
): string {
  const lines = [
    `[${op.toUpperCase()}] From: ${draft.from_address}`,
    `To: ${draft.to.map((a) => a.address).join(", ") || "(none)"}`,
  ];
  if (draft.cc.length) lines.push(`Cc: ${draft.cc.map((a) => a.address).join(", ")}`);
  if (draft.bcc.length) lines.push(`Bcc: ${draft.bcc.map((a) => a.address).join(", ")}`);
  lines.push(`Subject: ${draft.subject || "(no subject)"}`);
  if (scheduledAt) lines.push(`Scheduled: ${scheduledAt}`);
  if (draft.smime_sign || draft.smime_encrypt) {
    lines.push(`S/MIME: ${[draft.smime_sign ? "sign" : "", draft.smime_encrypt ? "encrypt" : ""].filter(Boolean).join("+")}`);
  }
  if (draft.attachments.length) {
    lines.push(
      `Attachments:\n${draft.attachments
        .map((a) => `  - ${a.filename} (${a.size} B, sha256=${(a.sha256 ?? "unhashed").slice(0, 12)}${a.source_path ? `, from ${a.source_path}` : ""})`)
        .join("\n")}`,
    );
  }
  lines.push(`Reason for approval: ${reason}`);
  lines.push("", draft.text_body.slice(0, 1600));
  return lines.join("\n");
}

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
  if (policy.kind === "allow_direct" || deps.approved) {
    let submitted: MailOutboxItem;
    if (op === "send") {
      submitted = service.submitDraft(draft.id, {
        minUndoSeconds: policy.kind === "allow_direct" ? policy.minUndoSeconds : 0,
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
        auto_sent: policy.kind === "allow_direct" && !deps.approved,
      },
      emitted: [],
    };
  }

  // Create durable content-hashed approval request + return waitApproval for in-turn card.
  const contentHash = computeDraftSendHash(draft, { op, scheduled_at: scheduledAt });
  const summary = formatDraftApprovalSummary(draft, op, policy.reason, scheduledAt);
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
    },
    emitted: [],
  };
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
      summary = `Permanently delete ${ids.length} message(s) (irreversible):\n${previews.slice(0, 10).join("\n")}`;
      break;
    }
    case "folder_create": {
      const folderPath = String(args.folder_path ?? "").trim();
      if (!folderPath) return fail("invalid_args", "folder_path is required");
      payload = { op, account_id: accountId, folder_path: folderPath };
      target = folderPath;
      summary = `Create IMAP folder "${folderPath}" on ${gate.account.email}`;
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
      summary = `Rename IMAP folder "${folder.path}" -> "${folderPath}" on ${gate.account.email}`;
      break;
    }
    case "folder_delete": {
      const folderId = String(args.folder_id ?? "").trim();
      if (!folderId) return fail("invalid_args", "folder_id is required");
      const folder = mail.getCache().getFolder(folderId);
      if (!folder || folder.account_id !== accountId) return fail("not_found", "folder not found in this account");
      payload = { op, account_id: accountId, folder_id: folderId };
      target = folder.path;
      summary = `Delete IMAP folder "${folder.path}" and its cached contents on ${gate.account.email} (irreversible)`;
      break;
    }
    case "rule_upsert": {
      const name = String(args.name ?? "").trim();
      if (!name || !args.filter || !Array.isArray(args.actions)) {
        return fail("invalid_args", "name, filter, and actions are required for rule_upsert");
      }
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
      summary = `Create/update mail rule "${name}" on ${gate.account.email}\nActions: ${JSON.stringify(args.actions).slice(0, 400)}`;
      break;
    }
    case "rule_delete": {
      const id = String(args.id ?? "").trim();
      if (!id) return fail("invalid_args", "id is required");
      payload = { op, account_id: accountId, id };
      target = id;
      summary = `Delete mail rule ${id}`;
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
      summary = `[Global across all accounts] Create/update smart mailbox "${name}"`;
      break;
    }
    case "smart_mailbox_delete": {
      const id = String(args.id ?? "").trim();
      if (!id) return fail("invalid_args", "id is required");
      payload = { op, account_id: accountId, id };
      target = id;
      summary = `[Global across all accounts] Delete smart mailbox ${id}`;
      break;
    }
    case "vip_add": {
      const email = String(args.email ?? "").trim();
      if (!email) return fail("invalid_args", "email is required");
      payload = { op, account_id: accountId, email, name: String(args.name ?? "") };
      target = email;
      summary = `[Global across all accounts] Add VIP sender: ${email}`;
      break;
    }
    case "vip_remove": {
      const emailOrId = String(args.email ?? args.id ?? "").trim();
      if (!emailOrId) return fail("invalid_args", "email or id is required");
      payload = { op, account_id: accountId, email: emailOrId, id: emailOrId };
      target = emailOrId;
      summary = `[Global across all accounts] Remove VIP sender: ${emailOrId}`;
      break;
    }
    case "blocked_add": {
      const pattern = String(args.pattern ?? "").trim();
      if (!pattern) return fail("invalid_args", "pattern is required");
      const block_action = args.block_action === "trash" ? "trash" : "junk";
      payload = { op, account_id: accountId, pattern, block_action };
      target = pattern;
      summary = `[Global across all accounts] Block sender "${pattern}" -> ${block_action}`;
      break;
    }
    case "blocked_remove": {
      const id = String(args.id ?? "").trim();
      if (!id) return fail("invalid_args", "id is required");
      payload = { op, account_id: accountId, id };
      target = id;
      summary = `[Global across all accounts] Unblock sender rule ${id}`;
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
    },
    emitted: [],
  };
}
