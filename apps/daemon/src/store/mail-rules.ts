/**
 * Mail rules, smart mailboxes, VIPs, reminders (Remind Me), and blocked senders (ADR 0125).
 */
import {
  isValidMailFilterGroup,
  isValidMailRuleActions,
  normalizeMailAddress,
  type MailBlockedSender,
  type MailFilterGroup,
  type MailReminder,
  type MailRule,
  type MailRuleAction,
  type MailSmartMailbox,
  type MailVip,
} from "@real-bot/protocol";
import { HttpError } from "../errors";
import { isoNow, ulid } from "../ids";
import { jsonColumnOr, requireNonEmpty, type StoreContext } from "./shared";

type RuleRow = {
  id: string;
  name: string;
  account_id: string | null;
  enabled: number;
  sort_order: number;
  filter_json: string;
  actions_json: string;
  created_at: string;
  updated_at: string;
};

type SmartBoxRow = {
  id: string;
  name: string;
  icon: string;
  color: string | null;
  sort_order: number;
  filter_json: string;
  created_at: string;
  updated_at: string;
};

type VipRow = { id: string; email: string; name: string; created_at: string };
type ReminderRow = {
  id: string;
  account_id: string;
  message_id: string;
  thread_id: string;
  subject: string;
  from_label: string;
  remind_at: string;
  status: "pending" | "triggered" | "done" | "dismissed";
  created_at: string;
};
type BlockedRow = { id: string; pattern: string; action: "junk" | "trash"; created_at: string };

// Rules -----------------------------------------------------------------------------------

function toRule(row: RuleRow): MailRule {
  return {
    id: row.id,
    name: row.name,
    account_id: row.account_id,
    enabled: row.enabled !== 0,
    sort_order: row.sort_order,
    filter: jsonColumnOr<MailFilterGroup>(row.filter_json, { match: "all", conditions: [] }),
    actions: jsonColumnOr<MailRuleAction[]>(row.actions_json, []),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function listMailRules(ctx: StoreContext): MailRule[] {
  return ctx.db
    .query<RuleRow, []>("SELECT * FROM mail_rules ORDER BY sort_order ASC, created_at ASC")
    .all()
    .map(toRule);
}

export function upsertMailRule(
  ctx: StoreContext,
  input: {
    id?: string;
    name: string;
    account_id?: string | null;
    enabled?: boolean;
    sort_order?: number;
    filter: MailFilterGroup;
    actions: MailRuleAction[];
  },
): MailRule {
  const name = requireNonEmpty("name", input.name);
  if (!isValidMailFilterGroup(input.filter)) throw new HttpError(422, "invalid_args", "valid rule filter is required");
  if (!isValidMailRuleActions(input.actions)) throw new HttpError(422, "invalid_args", "valid rule actions are required");
  const now = isoNow();
  const id = input.id && input.id.length > 0 ? input.id : ulid();
  const existing = ctx.db.query<RuleRow, [string]>("SELECT * FROM mail_rules WHERE id = ?").get(id);
  if (existing) {
    ctx.db.run(
      `UPDATE mail_rules SET name = ?, account_id = ?, enabled = ?, sort_order = ?, filter_json = ?, actions_json = ?, updated_at = ? WHERE id = ?`,
      [
        name,
        input.account_id ?? null,
        input.enabled === false ? 0 : 1,
        input.sort_order ?? existing.sort_order,
        JSON.stringify(input.filter),
        JSON.stringify(input.actions),
        now,
        id,
      ],
    );
  } else {
    const nextOrder =
      input.sort_order ??
      ((ctx.db.query<{ m: number | null }, []>("SELECT MAX(sort_order) AS m FROM mail_rules").get()?.m ?? -1) + 1);
    ctx.db.run(
      `INSERT INTO mail_rules (id, name, account_id, enabled, sort_order, filter_json, actions_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        name,
        input.account_id ?? null,
        input.enabled === false ? 0 : 1,
        nextOrder,
        JSON.stringify(input.filter),
        JSON.stringify(input.actions),
        now,
        now,
      ],
    );
  }
  return toRule(ctx.db.query<RuleRow, [string]>("SELECT * FROM mail_rules WHERE id = ?").get(id)!);
}

export function deleteMailRule(ctx: StoreContext, id: string): void {
  const res = ctx.db.run("DELETE FROM mail_rules WHERE id = ?", [id]);
  if (res.changes === 0) throw new HttpError(404, "not_found", `mail rule ${id} not found`);
}

// Smart Mailboxes -------------------------------------------------------------------------

function toSmartBox(row: SmartBoxRow): MailSmartMailbox {
  return {
    id: row.id,
    name: row.name,
    icon: row.icon,
    color: row.color,
    sort_order: row.sort_order,
    filter: jsonColumnOr<MailFilterGroup>(row.filter_json, { match: "all", conditions: [] }),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function listMailSmartMailboxes(ctx: StoreContext): MailSmartMailbox[] {
  return ctx.db
    .query<SmartBoxRow, []>("SELECT * FROM mail_smart_mailboxes ORDER BY sort_order ASC, created_at ASC")
    .all()
    .map(toSmartBox);
}

export function upsertMailSmartMailbox(
  ctx: StoreContext,
  input: { id?: string; name: string; icon?: string; color?: string | null; sort_order?: number; filter: MailFilterGroup },
): MailSmartMailbox {
  const name = requireNonEmpty("name", input.name);
  if (!isValidMailFilterGroup(input.filter)) throw new HttpError(422, "invalid_args", "valid smart mailbox filter is required");
  const now = isoNow();
  const id = input.id && input.id.length > 0 ? input.id : ulid();
  const existing = ctx.db.query<SmartBoxRow, [string]>("SELECT * FROM mail_smart_mailboxes WHERE id = ?").get(id);
  if (existing) {
    ctx.db.run(
      `UPDATE mail_smart_mailboxes SET name = ?, icon = ?, color = ?, sort_order = ?, filter_json = ?, updated_at = ? WHERE id = ?`,
      [name, input.icon ?? existing.icon, input.color !== undefined ? input.color : existing.color, input.sort_order ?? existing.sort_order, JSON.stringify(input.filter), now, id],
    );
  } else {
    const nextOrder =
      input.sort_order ??
      ((ctx.db.query<{ m: number | null }, []>("SELECT MAX(sort_order) AS m FROM mail_smart_mailboxes").get()?.m ?? -1) + 1);
    ctx.db.run(
      `INSERT INTO mail_smart_mailboxes (id, name, icon, color, sort_order, filter_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, name, input.icon ?? "inbox", input.color ?? null, nextOrder, JSON.stringify(input.filter), now, now],
    );
  }
  return toSmartBox(ctx.db.query<SmartBoxRow, [string]>("SELECT * FROM mail_smart_mailboxes WHERE id = ?").get(id)!);
}

export function deleteMailSmartMailbox(ctx: StoreContext, id: string): void {
  const res = ctx.db.run("DELETE FROM mail_smart_mailboxes WHERE id = ?", [id]);
  if (res.changes === 0) throw new HttpError(404, "not_found", `smart mailbox ${id} not found`);
}

// VIPs ------------------------------------------------------------------------------------

export function listMailVips(ctx: StoreContext): MailVip[] {
  return ctx.db.query<VipRow, []>("SELECT * FROM mail_vips ORDER BY name ASC, email ASC").all();
}

export function addMailVip(ctx: StoreContext, email: string, name = ""): MailVip {
  const clean = normalizeMailAddress(requireNonEmpty("email", email));
  if (!clean.includes("@")) throw new HttpError(422, "invalid_args", "valid VIP email is required");
  const existing = ctx.db.query<VipRow, [string]>("SELECT * FROM mail_vips WHERE email = ?").get(clean);
  if (existing) {
    if (name.trim() && name.trim() !== existing.name) {
      ctx.db.run("UPDATE mail_vips SET name = ? WHERE id = ?", [name.trim(), existing.id]);
      return { ...existing, name: name.trim() };
    }
    return existing;
  }
  const id = ulid();
  const now = isoNow();
  ctx.db.run("INSERT INTO mail_vips (id, email, name, created_at) VALUES (?, ?, ?, ?)", [id, clean, name.trim(), now]);
  return { id, email: clean, name: name.trim(), created_at: now };
}

export function deleteMailVip(ctx: StoreContext, idOrEmail: string): void {
  const clean = normalizeMailAddress(idOrEmail);
  const res = ctx.db.run("DELETE FROM mail_vips WHERE id = ? OR email = ?", [idOrEmail, clean]);
  if (res.changes === 0) throw new HttpError(404, "not_found", `VIP ${idOrEmail} not found`);
}

// Reminders (Remind Me) -------------------------------------------------------------------

export function listMailReminders(ctx: StoreContext, status?: MailReminder["status"]): MailReminder[] {
  if (status) {
    return ctx.db.query<ReminderRow, [string]>("SELECT * FROM mail_reminders WHERE status = ? ORDER BY remind_at ASC").all(status);
  }
  return ctx.db.query<ReminderRow, []>("SELECT * FROM mail_reminders WHERE status IN ('pending', 'triggered') ORDER BY remind_at ASC").all();
}

export function createMailReminder(
  ctx: StoreContext,
  input: { account_id: string; message_id: string; thread_id: string; subject: string; from_label: string; remind_at: string },
): MailReminder {
  const ts = Date.parse(input.remind_at);
  if (!Number.isFinite(ts)) throw new HttpError(422, "invalid_args", "valid remind_at timestamp is required");
  const id = ulid();
  const now = isoNow();
  const iso = new Date(ts).toISOString();
  ctx.db.run(
    `INSERT INTO mail_reminders (id, account_id, message_id, thread_id, subject, from_label, remind_at, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    [id, input.account_id, input.message_id, input.thread_id, input.subject ?? "", input.from_label ?? "", iso, now],
  );
  return ctx.db.query<ReminderRow, [string]>("SELECT * FROM mail_reminders WHERE id = ?").get(id)!;
}

export function updateMailReminderStatus(ctx: StoreContext, id: string, status: MailReminder["status"], remindAt?: string): MailReminder {
  const row = ctx.db.query<ReminderRow, [string]>("SELECT * FROM mail_reminders WHERE id = ?").get(id);
  if (!row) throw new HttpError(404, "not_found", `reminder ${id} not found`);
  const nextAt = remindAt ? new Date(Date.parse(remindAt)).toISOString() : row.remind_at;
  ctx.db.run("UPDATE mail_reminders SET status = ?, remind_at = ? WHERE id = ?", [status, nextAt, id]);
  return ctx.db.query<ReminderRow, [string]>("SELECT * FROM mail_reminders WHERE id = ?").get(id)!;
}

export function triggerDueMailReminders(ctx: StoreContext, nowIso = isoNow()): MailReminder[] {
  const due = ctx.db
    .query<ReminderRow, [string]>("SELECT * FROM mail_reminders WHERE status = 'pending' AND remind_at <= ?")
    .all(nowIso);
  for (const row of due) {
    ctx.db.run("UPDATE mail_reminders SET status = 'triggered' WHERE id = ?", [row.id]);
  }
  return due.map((row) => ({ ...row, status: "triggered" as const }));
}

// Blocked Senders -------------------------------------------------------------------------

export function listBlockedMailSenders(ctx: StoreContext): MailBlockedSender[] {
  return ctx.db.query<BlockedRow, []>("SELECT * FROM mail_blocked_senders ORDER BY created_at DESC").all();
}

export function addBlockedMailSender(ctx: StoreContext, pattern: string, action: "junk" | "trash" = "junk"): MailBlockedSender {
  const clean = normalizeMailAddress(requireNonEmpty("pattern", pattern));
  const existing = ctx.db.query<BlockedRow, [string]>("SELECT * FROM mail_blocked_senders WHERE pattern = ?").get(clean);
  if (existing) {
    ctx.db.run("UPDATE mail_blocked_senders SET action = ? WHERE id = ?", [action, existing.id]);
    return { ...existing, action };
  }
  const id = ulid();
  const now = isoNow();
  ctx.db.run("INSERT INTO mail_blocked_senders (id, pattern, action, created_at) VALUES (?, ?, ?, ?)", [id, clean, action, now]);
  return { id, pattern: clean, action, created_at: now };
}

export function deleteBlockedMailSender(ctx: StoreContext, id: string): void {
  const res = ctx.db.run("DELETE FROM mail_blocked_senders WHERE id = ?", [id]);
  if (res.changes === 0) throw new HttpError(404, "not_found", `blocked sender ${id} not found`);
}
