/**
 * Declarative filter AST shared by Smart Mailboxes and Mail Rules (ADR 0125).
 */
import type { MailFlagColor, MailSpecialUse } from "./mail.ts";

export const MAIL_FILTER_FIELDS = [
  "from",
  "to",
  "cc",
  "any_recipient",
  "subject",
  "body",
  "account_id",
  "folder_role",
  "is_unread",
  "is_flagged",
  "flag_color",
  "has_attachment",
  "is_vip",
  "is_encrypted",
  "is_signed",
  "received_within_days",
  "size_gt_kb",
] as const;

export type MailFilterField = (typeof MAIL_FILTER_FIELDS)[number];

export const MAIL_FILTER_OPERATORS = [
  "contains",
  "not_contains",
  "equals",
  "not_equals",
  "starts_with",
  "ends_with",
  "is_true",
  "is_false",
  "gt",
  "lte",
] as const;

export type MailFilterOperator = (typeof MAIL_FILTER_OPERATORS)[number];

export type MailFilterCondition = {
  field: MailFilterField;
  op: MailFilterOperator;
  value?: string | number | boolean | MailFlagColor | MailSpecialUse;
};

export type MailFilterGroup = {
  match: "all" | "any";
  conditions: MailFilterCondition[];
};

export type MailRuleAction =
  | { type: "move_folder"; folder_id: string }
  | { type: "copy_folder"; folder_id: string }
  | { type: "mark_read" }
  | { type: "mark_unread" }
  | { type: "set_flag"; color: MailFlagColor }
  | { type: "clear_flag" }
  | { type: "mark_junk" }
  | { type: "move_trash" }
  | { type: "mute_thread" }
  | { type: "set_reminder"; delay_minutes: number }
  | { type: "stop_evaluating" };

export type MailRule = {
  id: string;
  name: string;
  account_id: string | null;
  enabled: boolean;
  sort_order: number;
  filter: MailFilterGroup;
  actions: MailRuleAction[];
  created_at: string;
  updated_at: string;
};

export type MailSmartMailbox = {
  id: string;
  name: string;
  icon: string;
  color: string | null;
  sort_order: number;
  filter: MailFilterGroup;
  created_at: string;
  updated_at: string;
};

const FIELD_SET: ReadonlySet<string> = new Set(MAIL_FILTER_FIELDS);
const OP_SET: ReadonlySet<string> = new Set(MAIL_FILTER_OPERATORS);
const ACTION_TYPES: ReadonlySet<string> = new Set([
  "move_folder",
  "copy_folder",
  "mark_read",
  "mark_unread",
  "set_flag",
  "clear_flag",
  "mark_junk",
  "move_trash",
  "mute_thread",
  "set_reminder",
  "stop_evaluating",
]);

export function isValidMailFilterGroup(value: unknown): value is MailFilterGroup {
  if (!value || typeof value !== "object") return false;
  const g = value as Record<string, unknown>;
  if (g.match !== "all" && g.match !== "any") return false;
  if (!Array.isArray(g.conditions) || g.conditions.length === 0 || g.conditions.length > 32) return false;
  return g.conditions.every((cond) => {
    if (!cond || typeof cond !== "object") return false;
    const c = cond as Record<string, unknown>;
    return typeof c.field === "string" && FIELD_SET.has(c.field) && typeof c.op === "string" && OP_SET.has(c.op);
  });
}

export function isValidMailRuleActions(value: unknown): value is MailRuleAction[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 16) return false;
  return value.every((action) => {
    if (!action || typeof action !== "object") return false;
    const a = action as Record<string, unknown>;
    if (typeof a.type !== "string" || !ACTION_TYPES.has(a.type)) return false;
    if ((a.type === "move_folder" || a.type === "copy_folder") && (typeof a.folder_id !== "string" || !a.folder_id)) return false;
    if (a.type === "set_flag" && typeof a.color !== "string") return false;
    if (a.type === "set_reminder" && (typeof a.delay_minutes !== "number" || !Number.isFinite(a.delay_minutes) || a.delay_minutes < 1)) return false;
    return true;
  });
}
