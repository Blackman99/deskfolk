/**
 * Durable content-hashed mail action approval requests & rate-limit send log (ADR 0126).
 *
 * Every high-risk mail operation (`mail_send`, `mail_manage`) that requires user approval
 * persists a `mail_action_requests` row bound to a SHA-256 hash of its normalized payload
 * (recipients, subject, body, attachment hashes, S/MIME flags, or management parameters).
 * Editing or deleting the referenced draft automatically invalidates all pending requests for it,
 * preventing TOCTOU tampering between review and execution.
 */
import { createHash } from "node:crypto";
import type {
  MailActionRequest,
  MailActionRequestKind,
  MailActionRequestStatus,
  MailGrantSurface,
  MailOutboxItem,
} from "@real-bot/protocol";
import { HttpError } from "../errors";
import { isoNow, ulid } from "../ids";
import { jsonColumnOr, type StoreContext } from "./shared";

type ActionRequestRow = {
  id: string;
  account_id: string;
  action_kind: MailActionRequestKind;
  draft_id: string | null;
  payload_json: string;
  content_sha256: string;
  source_surface: MailGrantSurface;
  source_session_id: string;
  source_actor_id: string;
  status: MailActionRequestStatus;
  summary: string;
  created_at: string;
  decided_at: string | null;
};

function toActionRequest(row: ActionRequestRow): MailActionRequest {
  return {
    id: row.id,
    account_id: row.account_id,
    action_kind: row.action_kind,
    draft_id: row.draft_id,
    payload: jsonColumnOr<Record<string, unknown>>(row.payload_json, {}),
    content_sha256: row.content_sha256,
    source_surface: row.source_surface,
    source_session_id: row.source_session_id,
    source_actor_id: row.source_actor_id,
    status: row.status,
    summary: row.summary,
    created_at: row.created_at,
    decided_at: row.decided_at,
  };
}

/** Deterministic SHA-256 over the full send-critical fields of an outbox draft + send options. */
export function computeDraftSendHash(
  draft: MailOutboxItem,
  extra: Record<string, unknown> = {},
): string {
  const canonical = JSON.stringify({
    account_id: draft.account_id,
    from_address: draft.from_address,
    from_name: draft.from_name,
    to: draft.to,
    cc: draft.cc,
    bcc: draft.bcc,
    subject: draft.subject,
    text_body: draft.text_body,
    html_body: draft.html_body,
    in_reply_to: draft.in_reply_to,
    references: draft.references,
    reply_mode: draft.reply_mode,
    attachments: draft.attachments.map((a) => ({
      id: a.id,
      filename: a.filename,
      mime_type: a.mime_type,
      size: a.size,
      local_path: a.local_path,
      sha256: a.sha256 ?? null,
    })),
    smime_sign: draft.smime_sign,
    smime_encrypt: draft.smime_encrypt,
    smime_cert_id: draft.smime_cert_id,
    extra,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

export function computePayloadHash(payload: Record<string, unknown>): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export type CreateMailActionRequestInput = {
  account_id: string;
  action_kind: MailActionRequestKind;
  draft_id?: string | null;
  payload: Record<string, unknown>;
  content_sha256: string;
  source_surface: MailGrantSurface;
  source_session_id: string;
  source_actor_id: string;
  summary: string;
};

export function createMailActionRequest(ctx: StoreContext, input: CreateMailActionRequestInput): MailActionRequest {
  const id = ulid();
  const now = isoNow();
  ctx.db.run(
    `INSERT INTO mail_action_requests (
      id, account_id, action_kind, draft_id, payload_json, content_sha256,
      source_surface, source_session_id, source_actor_id, status, summary, created_at, decided_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, NULL)`,
    [
      id,
      input.account_id,
      input.action_kind,
      input.draft_id ?? null,
      JSON.stringify(input.payload),
      input.content_sha256,
      input.source_surface,
      input.source_session_id,
      input.source_actor_id,
      input.summary,
      now,
    ],
  );
  return getMailActionRequest(ctx, id);
}

export function getMailActionRequest(ctx: StoreContext, id: string): MailActionRequest {
  const row = ctx.db
    .query<ActionRequestRow, [string]>("SELECT * FROM mail_action_requests WHERE id = ?")
    .get(id);
  if (!row) throw new HttpError(404, "not_found", `mail action request ${id} not found`);
  return toActionRequest(row);
}

export function listMailActionRequests(
  ctx: StoreContext,
  filter?: { status?: MailActionRequestStatus; account_id?: string; limit?: number },
): MailActionRequest[] {
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (filter?.status) {
    clauses.push("status = ?");
    params.push(filter.status);
  }
  if (filter?.account_id) {
    clauses.push("account_id = ?");
    params.push(filter.account_id);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const limit = Math.max(1, Math.min(200, filter?.limit ?? 100));
  return ctx.db
    .query<ActionRequestRow, Array<string | number>>(
      `SELECT * FROM mail_action_requests ${where} ORDER BY created_at DESC LIMIT ?`,
    )
    .all(...params, limit)
    .map(toActionRequest);
}

export function decideMailActionRequest(
  ctx: StoreContext,
  id: string,
  decision: "approved" | "rejected" | "invalidated" | "expired",
  expectedSha256?: string,
): MailActionRequest {
  const req = getMailActionRequest(ctx, id);
  if (req.status !== "pending") {
    throw new HttpError(409, "conflict", `mail action request ${id} is already ${req.status}`);
  }
  if (decision === "approved" && expectedSha256 && expectedSha256 !== req.content_sha256) {
    throw new HttpError(409, "hash_mismatch", "mail action content changed since approval card was generated");
  }
  ctx.db.run(
    "UPDATE mail_action_requests SET status = ?, decided_at = ? WHERE id = ? AND status = 'pending'",
    [decision, isoNow(), id],
  );
  return getMailActionRequest(ctx, id);
}

/** Called whenever a draft is edited or deleted so stale approval cards can never send modified content. */
export function invalidateDraftActionRequests(ctx: StoreContext, draftId: string): number {
  const res = ctx.db.run(
    "UPDATE mail_action_requests SET status = 'invalidated', decided_at = ? WHERE draft_id = ? AND status = 'pending'",
    [isoNow(), draftId],
  );
  return res.changes;
}

export function recordAgentMailSend(
  ctx: StoreContext,
  input: { account_id: string; surface: MailGrantSurface; actor_id: string; draft_id?: string | null; recipient_count: number },
): void {
  ctx.db.run(
    `INSERT INTO mail_agent_send_log (id, account_id, surface, actor_id, draft_id, recipient_count, sent_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [ulid(), input.account_id, input.surface, input.actor_id, input.draft_id ?? null, Math.max(1, input.recipient_count), isoNow()],
  );
}

export function countRecentAgentMailSends(ctx: StoreContext, accountId: string, windowMs = 60 * 60_000): number {
  const sinceIso = new Date(Date.now() - windowMs).toISOString();
  const row = ctx.db
    .query<{ cnt: number }, [string, string]>(
      "SELECT COUNT(*) AS cnt FROM mail_agent_send_log WHERE account_id = ? AND sent_at >= ?",
    )
    .get(accountId, sinceIso);
  return row?.cnt ?? 0;
}
