/**
 * Durable mail outbox (drafts, undo-send, scheduled send, zero-double-send state machine)
 * and offline/optimistic remote mutation queue `mail_pending_ops` (ADR 0125).
 */
import type {
  MailGrantSurface,
  MailAddress,
  MailBatchOp,
  MailDraftAttachment,
  MailOutboxItem,
  MailOutboxState,
} from "@real-bot/protocol";
import { HttpError } from "../errors";
import { isoNow, isoPlus, ulid } from "../ids";
import { getMailAccount, getMailPreferences } from "./mail-accounts";
import { invalidateDraftActionRequests } from "./mail-action-requests";
import { jsonColumnOr, type StoreContext } from "./shared";

type OutboxRow = {
  id: string;
  account_id: string;
  from_address: string;
  from_name: string;
  to_json: string;
  cc_json: string;
  bcc_json: string;
  subject: string;
  text_body: string;
  html_body: string | null;
  in_reply_to: string | null;
  references_json: string;
  reply_mode: "new" | "reply" | "reply_all" | "forward";
  source_message_id: string | null;
  attachments_json: string;
  smime_sign: number;
  smime_encrypt: number;
  smime_cert_id: string | null;
  message_id_header: string;
  remote_draft_uid: number | null;
  state: MailOutboxState;
  undo_until: string | null;
  scheduled_at: string | null;
  next_retry_at: string | null;
  attempts: number;
  last_error: string | null;
  created_by_bot_id: string | null;
  drafted_by: MailGrantSurface | null;
  created_at: string;
  updated_at: string;
};

export type PendingMailOpRow = {
  id: string;
  account_id: string;
  source_folder_path: string | null;
  uid_validity: number | null;
  uids: number[];
  message_ids: string[];
  op: MailBatchOp;
  status: "pending" | "running" | "failed";
  attempts: number;
  next_retry_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
};

export type CreateDraftInput = {
  account_id: string;
  from_address?: string;
  from_name?: string;
  to?: MailAddress[];
  cc?: MailAddress[];
  bcc?: MailAddress[];
  subject?: string;
  text_body?: string;
  html_body?: string | null;
  in_reply_to?: string | null;
  references?: string[];
  reply_mode?: "new" | "reply" | "reply_all" | "forward";
  source_message_id?: string | null;
  attachments?: MailDraftAttachment[];
  smime_sign?: boolean;
  smime_encrypt?: boolean;
  smime_cert_id?: string | null;
  created_by_bot_id?: string | null;
  drafted_by?: MailGrantSurface | null;
};

export type PatchDraftInput = Partial<Omit<CreateDraftInput, "account_id" | "created_by_bot_id" | "drafted_by">> & {
  account_id?: string;
  remote_draft_uid?: number | null;
};

function toOutbox(row: OutboxRow): MailOutboxItem {
  return {
    id: row.id,
    account_id: row.account_id,
    from_address: row.from_address,
    from_name: row.from_name,
    to: jsonColumnOr<MailAddress[]>(row.to_json, []),
    cc: jsonColumnOr<MailAddress[]>(row.cc_json, []),
    bcc: jsonColumnOr<MailAddress[]>(row.bcc_json, []),
    subject: row.subject,
    text_body: row.text_body,
    html_body: row.html_body,
    in_reply_to: row.in_reply_to,
    references: jsonColumnOr<string[]>(row.references_json, []),
    reply_mode: row.reply_mode,
    source_message_id: row.source_message_id,
    attachments: jsonColumnOr<MailDraftAttachment[]>(row.attachments_json, []),
    smime_sign: row.smime_sign !== 0,
    smime_encrypt: row.smime_encrypt !== 0,
    smime_cert_id: row.smime_cert_id,
    message_id_header: row.message_id_header,
    remote_draft_uid: row.remote_draft_uid,
    state: row.state,
    undo_until: row.undo_until,
    scheduled_at: row.scheduled_at,
    attempts: row.attempts,
    last_error: row.last_error,
    created_by_bot_id: row.created_by_bot_id,
    drafted_by: row.drafted_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function requireOutboxRow(ctx: StoreContext, id: string): OutboxRow {
  const row = ctx.db.query<OutboxRow, [string]>("SELECT * FROM mail_outbox WHERE id = ?").get(id);
  if (!row) throw new HttpError(404, "not_found", `mail draft/outbox item ${id} not found`);
  return row;
}

function makeMessageIdHeader(email: string, id: string): string {
  const at = email.lastIndexOf("@");
  const domain = at !== -1 && at < email.length - 1 ? email.slice(at + 1) : "deskfolk.local";
  return `<${id.toLowerCase()}@${domain}>`;
}

export function listMailOutbox(ctx: StoreContext, filter?: { account_id?: string; states?: MailOutboxState[] }): MailOutboxItem[] {
  const clauses: string[] = [];
  const params: Array<string> = [];
  if (filter?.account_id) {
    clauses.push("account_id = ?");
    params.push(filter.account_id);
  }
  if (filter?.states?.length) {
    clauses.push(`state IN (${filter.states.map(() => "?").join(", ")})`);
    params.push(...filter.states);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  return ctx.db
    .query<OutboxRow, string[]>(`SELECT * FROM mail_outbox ${where} ORDER BY updated_at DESC`)
    .all(...params)
    .map(toOutbox);
}

export function getMailOutboxItem(ctx: StoreContext, id: string): MailOutboxItem {
  return toOutbox(requireOutboxRow(ctx, id));
}

export function createMailDraft(ctx: StoreContext, input: CreateDraftInput): MailOutboxItem {
  const account = getMailAccount(ctx, input.account_id);
  const id = ulid();
  const now = isoNow();
  const fromAddress = (input.from_address ?? account.email).trim() || account.email;
  const fromName = (input.from_name ?? account.label).trim();
  const msgIdHeader = makeMessageIdHeader(fromAddress, id);
  ctx.db.run(
    `INSERT INTO mail_outbox (
      id, account_id, from_address, from_name,
      to_json, cc_json, bcc_json, subject, text_body, html_body,
      in_reply_to, references_json, reply_mode, source_message_id,
      attachments_json, smime_sign, smime_encrypt, smime_cert_id,
      message_id_header, remote_draft_uid, state, undo_until, scheduled_at,
      attempts, last_error, created_by_bot_id, drafted_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'draft', NULL, NULL, 0, NULL, ?, ?, ?, ?)`,
    [
      id,
      account.id,
      fromAddress,
      fromName,
      JSON.stringify(input.to ?? []),
      JSON.stringify(input.cc ?? []),
      JSON.stringify(input.bcc ?? []),
      input.subject ?? "",
      input.text_body ?? "",
      input.html_body ?? null,
      input.in_reply_to ?? null,
      JSON.stringify(input.references ?? []),
      input.reply_mode ?? "new",
      input.source_message_id ?? null,
      JSON.stringify(input.attachments ?? []),
      input.smime_sign ? 1 : 0,
      input.smime_encrypt ? 1 : 0,
      input.smime_cert_id ?? account.default_smime_cert_id ?? null,
      msgIdHeader,
      input.created_by_bot_id ?? null,
      input.drafted_by ?? null,
      now,
      now,
    ],
  );
  return getMailOutboxItem(ctx, id);
}

export function patchMailDraft(ctx: StoreContext, id: string, patch: PatchDraftInput): MailOutboxItem {
  const row = requireOutboxRow(ctx, id);
  if (row.state !== "draft" && row.state !== "failed_permanent" && row.state !== "failed_retryable") {
    throw new HttpError(409, "conflict", `cannot edit outbox item in state ${row.state}`);
  }
  const accountId = patch.account_id ? getMailAccount(ctx, patch.account_id).id : row.account_id;
  const now = isoNow();
  ctx.db.run(
    `UPDATE mail_outbox SET
      account_id = ?, from_address = ?, from_name = ?,
      to_json = ?, cc_json = ?, bcc_json = ?,
      subject = ?, text_body = ?, html_body = ?,
      in_reply_to = ?, references_json = ?, reply_mode = ?, source_message_id = ?,
      attachments_json = ?, smime_sign = ?, smime_encrypt = ?, smime_cert_id = ?,
      remote_draft_uid = ?, state = 'draft', last_error = NULL, updated_at = ?
     WHERE id = ?`,
    [
      accountId,
      patch.from_address ?? row.from_address,
      patch.from_name ?? row.from_name,
      patch.to !== undefined ? JSON.stringify(patch.to) : row.to_json,
      patch.cc !== undefined ? JSON.stringify(patch.cc) : row.cc_json,
      patch.bcc !== undefined ? JSON.stringify(patch.bcc) : row.bcc_json,
      patch.subject ?? row.subject,
      patch.text_body ?? row.text_body,
      patch.html_body !== undefined ? patch.html_body : row.html_body,
      patch.in_reply_to !== undefined ? patch.in_reply_to : row.in_reply_to,
      patch.references !== undefined ? JSON.stringify(patch.references) : row.references_json,
      patch.reply_mode ?? row.reply_mode,
      patch.source_message_id !== undefined ? patch.source_message_id : row.source_message_id,
      patch.attachments !== undefined ? JSON.stringify(patch.attachments) : row.attachments_json,
      patch.smime_sign !== undefined ? (patch.smime_sign ? 1 : 0) : row.smime_sign,
      patch.smime_encrypt !== undefined ? (patch.smime_encrypt ? 1 : 0) : row.smime_encrypt,
      patch.smime_cert_id !== undefined ? patch.smime_cert_id : row.smime_cert_id,
      patch.remote_draft_uid !== undefined ? patch.remote_draft_uid : row.remote_draft_uid,
      now,
      id,
    ],
  );
  // Any edit to a draft invalidates all pending approval cards referencing it (anti-TOCTOU).
  invalidateDraftActionRequests(ctx, id);
  return getMailOutboxItem(ctx, id);
}

export function deleteMailOutboxItem(ctx: StoreContext, id: string): void {
  const row = requireOutboxRow(ctx, id);
  if (row.state === "sending") throw new HttpError(409, "conflict", "cannot delete while sending");
  invalidateDraftActionRequests(ctx, id);
  ctx.db.run("DELETE FROM mail_outbox WHERE id = ?", [id]);
}

/**
 * Transitions a draft into `undo_wait`, `scheduled`, or `queued`. Synchronous so local-api
 * writes commit atomically with request receipts.
 */
export function submitMailDraft(
  ctx: StoreContext,
  id: string,
  options?: { scheduled_at?: string | null; skip_undo?: boolean; minUndoSeconds?: number },
): MailOutboxItem {
  const item = getMailOutboxItem(ctx, id);
  if (item.state !== "draft" && item.state !== "failed_permanent" && item.state !== "failed_retryable") {
    throw new HttpError(409, "conflict", `draft ${id} is already in state ${item.state}`);
  }
  if (item.to.length === 0 && item.cc.length === 0 && item.bcc.length === 0) {
    throw new HttpError(422, "invalid_args", "at least one recipient is required");
  }
  const now = isoNow();
  if (options?.scheduled_at) {
    const ts = Date.parse(options.scheduled_at);
    if (!Number.isFinite(ts) || ts <= Date.now()) {
      throw new HttpError(422, "invalid_args", "scheduled_at must be a valid future ISO timestamp");
    }
    ctx.db.run(
      "UPDATE mail_outbox SET state = 'scheduled', scheduled_at = ?, undo_until = NULL, last_error = NULL, updated_at = ? WHERE id = ?",
      [new Date(ts).toISOString(), now, id],
    );
    return getMailOutboxItem(ctx, id);
  }
  const prefs = getMailPreferences(ctx);
  const baseUndo = options?.skip_undo ? 0 : prefs.undo_send_seconds;
  const undoSec = Math.max(baseUndo, options?.minUndoSeconds ?? 0);
  if (undoSec > 0) {
    const undoUntil = isoPlus(now, undoSec * 1000);
    ctx.db.run(
      "UPDATE mail_outbox SET state = 'undo_wait', undo_until = ?, scheduled_at = NULL, last_error = NULL, updated_at = ? WHERE id = ?",
      [undoUntil, now, id],
    );
  } else {
    ctx.db.run(
      "UPDATE mail_outbox SET state = 'queued', undo_until = NULL, scheduled_at = NULL, last_error = NULL, updated_at = ? WHERE id = ?",
      [now, id],
    );
  }
  return getMailOutboxItem(ctx, id);
}

export function undoMailSend(ctx: StoreContext, id: string): MailOutboxItem {
  const row = requireOutboxRow(ctx, id);
  if (row.state !== "undo_wait" && row.state !== "scheduled") {
    throw new HttpError(409, "conflict", `cannot undo send in state ${row.state}`);
  }
  ctx.db.run(
    "UPDATE mail_outbox SET state = 'draft', undo_until = NULL, scheduled_at = NULL, updated_at = ? WHERE id = ?",
    [isoNow(), id],
  );
  return getMailOutboxItem(ctx, id);
}

export function rescheduleMailOutbox(ctx: StoreContext, id: string, scheduledAt: string): MailOutboxItem {
  const row = requireOutboxRow(ctx, id);
  if (row.state !== "scheduled") {
    throw new HttpError(409, "conflict", `cannot reschedule in state ${row.state}; only scheduled items may be rescheduled`);
  }
  const ts = Date.parse(scheduledAt);
  if (!Number.isFinite(ts) || ts <= Date.now()) {
    throw new HttpError(422, "invalid_args", "scheduled_at must be a future timestamp");
  }
  ctx.db.run(
    "UPDATE mail_outbox SET state = 'scheduled', scheduled_at = ?, undo_until = NULL, updated_at = ? WHERE id = ?",
    [new Date(ts).toISOString(), isoNow(), id],
  );
  return getMailOutboxItem(ctx, id);
}

export function retryMailOutbox(
  ctx: StoreContext,
  id: string,
  opts?: { forceAmbiguous?: boolean },
): MailOutboxItem {
  const row = requireOutboxRow(ctx, id);
  const allowed =
    row.state === "failed_retryable" ||
    row.state === "failed_permanent" ||
    (opts?.forceAmbiguous === true && row.state === "ambiguous_verify");
  if (!allowed) {
    throw new HttpError(409, "conflict", `cannot retry in state ${row.state}`);
  }
  ctx.db.run(
    "UPDATE mail_outbox SET state = 'queued', attempts = 0, next_retry_at = NULL, last_error = NULL, updated_at = ? WHERE id = ?",
    [isoNow(), id],
  );
  return getMailOutboxItem(ctx, id);
}

/** Called periodically by the mail supervisor to promote due `undo_wait`, `scheduled`, and retryable items to `queued`. */
export function promoteDueOutboxItems(ctx: StoreContext, nowIso = isoNow()): MailOutboxItem[] {
  const due = ctx.db
    .query<OutboxRow, [string, string, string]>(
      `SELECT * FROM mail_outbox
       WHERE (state = 'undo_wait' AND undo_until IS NOT NULL AND undo_until <= ?)
          OR (state = 'scheduled' AND scheduled_at IS NOT NULL AND scheduled_at <= ?)
          OR (state = 'failed_retryable' AND attempts < 3 AND (next_retry_at IS NULL OR next_retry_at <= ?))`,
    )
    .all(nowIso, nowIso, nowIso);
  for (const row of due) {
    ctx.db.run("UPDATE mail_outbox SET state = 'queued', next_retry_at = NULL, updated_at = ? WHERE id = ?", [nowIso, row.id]);
  }
  return due.map((row) => getMailOutboxItem(ctx, row.id));
}

/**
 * Atomically claim the next `queued` outbox item into `sending` (incrementing `attempts` once).
 * Prevents duplicate concurrent sends even if multiple supervisor ticks overlap.
 */
export function claimNextQueuedOutboxItem(ctx: StoreContext): MailOutboxItem | null {
  const now = isoNow();
  const row = ctx.db
    .query<OutboxRow, [string]>(
      `UPDATE mail_outbox
       SET state = 'sending', attempts = attempts + 1, next_retry_at = NULL, last_error = NULL, updated_at = ?
       WHERE id = (SELECT id FROM mail_outbox WHERE state = 'queued' ORDER BY updated_at ASC LIMIT 1)
       RETURNING *`,
    )
    .get(now);
  return row ? toOutbox(row) : null;
}

/** Marks any `sending` items left behind by an unclean crash as `ambiguous_verify` (never auto-resend). */
export function recoverCrashedOutbox(ctx: StoreContext): MailOutboxItem[] {
  const stuck = ctx.db.query<OutboxRow, []>("SELECT * FROM mail_outbox WHERE state = 'sending'").all();
  const now = isoNow();
  for (const row of stuck) {
    ctx.db.run(
      "UPDATE mail_outbox SET state = 'ambiguous_verify', last_error = 'interrupted during send; verifying Sent folder', updated_at = ? WHERE id = ?",
      [now, row.id],
    );
  }
  return stuck.map((row) => getMailOutboxItem(ctx, row.id));
}

export function transitionMailOutboxState(
  ctx: StoreContext,
  id: string,
  state: MailOutboxState,
  error?: string | null,
  incrementAttemptsOrOpts: boolean | { incrementAttempts?: boolean; nextRetryAt?: string | null } = false,
): MailOutboxItem | null {
  const row = ctx.db.query<OutboxRow, [string]>("SELECT * FROM mail_outbox WHERE id = ?").get(id);
  if (!row) return null;
  const inc = typeof incrementAttemptsOrOpts === "boolean" ? incrementAttemptsOrOpts : Boolean(incrementAttemptsOrOpts.incrementAttempts);
  const nextRetryAt = typeof incrementAttemptsOrOpts === "boolean" ? null : (incrementAttemptsOrOpts.nextRetryAt ?? null);
  ctx.db.run(
    `UPDATE mail_outbox SET state = ?, last_error = ?, attempts = attempts + ?, next_retry_at = ?, updated_at = ? WHERE id = ?`,
    [state, error ?? null, inc ? 1 : 0, nextRetryAt, isoNow(), id],
  );
  return getMailOutboxItem(ctx, id);
}

// Offline / optimistic remote write ops ---------------------------------------------------

export function enqueueMailPendingOp(
  ctx: StoreContext,
  accountId: string,
  messageIds: string[],
  op: MailBatchOp,
  snapshot?: { source_folder_path?: string | null; uid_validity?: number | null; uids?: number[] },
): PendingMailOpRow {
  getMailAccount(ctx, accountId);
  if (!messageIds.length) throw new HttpError(422, "invalid_args", "message_ids cannot be empty");
  const id = ulid();
  const now = isoNow();
  const sourcePath = snapshot?.source_folder_path ?? null;
  const uidValidity = snapshot?.uid_validity ?? null;
  const uids = snapshot?.uids ?? [];
  ctx.db.run(
    `INSERT INTO mail_pending_ops (
      id, account_id, source_folder_path, uid_validity, uids_json,
      message_ids_json, op_json, status, attempts, next_retry_at, last_error, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, NULL, NULL, ?, ?)`,
    [id, accountId, sourcePath, uidValidity, JSON.stringify(uids), JSON.stringify(messageIds), JSON.stringify(op), now, now],
  );
  return {
    id,
    account_id: accountId,
    source_folder_path: sourcePath,
    uid_validity: uidValidity,
    uids,
    message_ids: messageIds,
    op,
    status: "pending",
    attempts: 0,
    next_retry_at: null,
    last_error: null,
    created_at: now,
    updated_at: now,
  };
}

type RawPendingOpRow = {
  id: string;
  account_id: string;
  source_folder_path: string | null;
  uid_validity: number | null;
  uids_json: string;
  message_ids_json: string;
  op_json: string;
  status: "pending" | "running" | "failed";
  attempts: number;
  next_retry_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
};

function toPendingOp(r: RawPendingOpRow): PendingMailOpRow {
  return {
    id: r.id,
    account_id: r.account_id,
    source_folder_path: r.source_folder_path,
    uid_validity: r.uid_validity,
    uids: jsonColumnOr<number[]>(r.uids_json, []),
    message_ids: jsonColumnOr<string[]>(r.message_ids_json, []),
    op: jsonColumnOr<MailBatchOp>(r.op_json, { op: "mark_read" }),
    status: r.status,
    attempts: r.attempts,
    next_retry_at: r.next_retry_at,
    last_error: r.last_error,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

export function listMailPendingOps(ctx: StoreContext, accountId?: string): PendingMailOpRow[] {
  const rows = accountId
    ? ctx.db
        .query<RawPendingOpRow, [string]>("SELECT * FROM mail_pending_ops WHERE account_id = ? ORDER BY created_at ASC")
        .all(accountId)
    : ctx.db
        .query<RawPendingOpRow, []>("SELECT * FROM mail_pending_ops ORDER BY created_at ASC")
        .all();
  return rows.map(toPendingOp);
}

export function listDueMailPendingOps(ctx: StoreContext, accountId?: string, nowIso = isoNow()): PendingMailOpRow[] {
  const rows = accountId
    ? ctx.db
        .query<RawPendingOpRow, [string, string]>(
          "SELECT * FROM mail_pending_ops WHERE account_id = ? AND status = 'pending' AND (next_retry_at IS NULL OR next_retry_at <= ?) ORDER BY created_at ASC",
        )
        .all(accountId, nowIso)
    : ctx.db
        .query<RawPendingOpRow, [string]>(
          "SELECT * FROM mail_pending_ops WHERE status = 'pending' AND (next_retry_at IS NULL OR next_retry_at <= ?) ORDER BY created_at ASC",
        )
        .all(nowIso);
  return rows.map(toPendingOp);
}

export function completeMailPendingOp(ctx: StoreContext, id: string): void {
  ctx.db.run("DELETE FROM mail_pending_ops WHERE id = ?", [id]);
}

export function failMailPendingOp(ctx: StoreContext, id: string, error: string, permanent = false): void {
  const row = ctx.db.query<{ attempts: number }, [string]>("SELECT attempts FROM mail_pending_ops WHERE id = ?").get(id);
  const nextAttempts = (row?.attempts ?? 0) + 1;
  const now = isoNow();
  const maxAttempts = 5;
  if (permanent || nextAttempts >= maxAttempts) {
    ctx.db.run(
      "UPDATE mail_pending_ops SET status = 'failed', attempts = ?, next_retry_at = NULL, last_error = ?, updated_at = ? WHERE id = ?",
      [nextAttempts, error, now, id],
    );
    return;
  }
  const backoffMs = Math.min(10 * 60_000, 15_000 * 2 ** (nextAttempts - 1));
  ctx.db.run(
    "UPDATE mail_pending_ops SET status = 'pending', attempts = ?, next_retry_at = ?, last_error = ?, updated_at = ? WHERE id = ?",
    [nextAttempts, isoPlus(now, backoffMs), error, now, id],
  );
}
