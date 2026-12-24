/**
 * Declarative Mail Rules & Blocked Sender evaluation engine (ADR 0125).
 * Evaluates ordered rules against incoming or selected messages and emits remote ops.
 */
import type {
  MailBatchOp,
  MailBlockedSender,
  MailFilterCondition,
  MailFilterGroup,
  MailRule,
  MailRuleAction,
} from "@real-bot/protocol";
import type { CachedMessageInput } from "./cache-db";

export type RuleEvaluationResult = {
  matchedRuleIds: string[];
  ops: MailBatchOp[];
  reminderDelayMinutes: number | null;
};

export function evaluateFilterGroup(
  group: MailFilterGroup,
  msg: CachedMessageInput,
  vipEmails: Set<string>,
): boolean {
  if (!group.conditions.length) return false;
  if (group.match === "any") {
    return group.conditions.some((c) => evaluateCondition(c, msg, vipEmails));
  }
  return group.conditions.every((c) => evaluateCondition(c, msg, vipEmails));
}

function matchText(haystack: string, op: MailFilterCondition["op"], rawNeedle: unknown): boolean {
  const h = haystack.toLowerCase();
  const n = String(rawNeedle ?? "").toLowerCase();
  switch (op) {
    case "equals": return h === n;
    case "not_equals": return h !== n;
    case "starts_with": return h.startsWith(n);
    case "ends_with": return h.endsWith(n);
    case "not_contains": return !h.includes(n);
    case "contains":
    default:
      return h.includes(n);
  }
}

function evaluateCondition(cond: MailFilterCondition, msg: CachedMessageInput, vipEmails: Set<string>): boolean {
  const fromStr = msg.from.map((a) => `${a.name} ${a.address}`).join(" ");
  const toStr = msg.to.map((a) => `${a.name} ${a.address}`).join(" ");
  const ccStr = msg.cc.map((a) => `${a.name} ${a.address}`).join(" ");
  switch (cond.field) {
    case "from": return matchText(fromStr, cond.op, cond.value);
    case "to": return matchText(toStr, cond.op, cond.value);
    case "cc": return matchText(ccStr, cond.op, cond.value);
    case "any_recipient": return matchText(`${toStr} ${ccStr}`, cond.op, cond.value);
    case "subject": return matchText(msg.subject, cond.op, cond.value);
    case "body": return matchText(msg.text_body, cond.op, cond.value);
    case "account_id": return cond.op === "not_equals" ? msg.account_id !== cond.value : msg.account_id === cond.value;
    case "folder_role": return cond.op === "not_equals" ? msg.folder_role !== cond.value : msg.folder_role === cond.value;
    case "is_unread": return cond.op === "is_false" ? !msg.is_unread : msg.is_unread;
    case "is_flagged": return cond.op === "is_false" ? !msg.is_flagged : msg.is_flagged;
    case "flag_color": return msg.flag_color === cond.value;
    case "has_attachment": return cond.op === "is_false" ? !msg.has_attachments : msg.has_attachments;
    case "is_vip": {
      const hit = msg.from.some((a) => vipEmails.has(a.address.toLowerCase()));
      return cond.op === "is_false" ? !hit : hit;
    }
    case "is_encrypted": return msg.smime_state === "encrypted" || msg.smime_state === "signed_and_encrypted";
    case "is_signed": return msg.smime_state === "signed_valid" || msg.smime_state === "signed_untrusted" || msg.smime_state === "signed_and_encrypted";
    case "received_within_days": {
      const days = Math.max(1, Number(cond.value ?? 7));
      return msg.date_ms >= Date.now() - days * 86_400_000;
    }
    case "size_gt_kb": return msg.size > Number(cond.value ?? 100) * 1024;
    default: return false;
  }
}

export function matchBlockedSender(msg: CachedMessageInput, blocked: readonly MailBlockedSender[]): MailBatchOp | null {
  for (const sender of msg.from) {
    const addr = sender.address.toLowerCase();
    const domain = addr.includes("@") ? `@${addr.slice(addr.lastIndexOf("@") + 1)}` : "";
    for (const entry of blocked) {
      const pat = entry.pattern.toLowerCase();
      if (pat === addr || (pat.startsWith("@") && domain === pat)) {
        return entry.action === "trash" ? { op: "move_trash" } : { op: "mark_junk" };
      }
    }
  }
  return null;
}

export function evaluateMailRules(
  msg: CachedMessageInput,
  rules: readonly MailRule[],
  vipEmails: Set<string>,
  blockedSenders: readonly MailBlockedSender[],
  alreadyApplied?: (ruleId: string, msgId: string) => boolean,
): RuleEvaluationResult {
  const matchedRuleIds: string[] = [];
  const ops: MailBatchOp[] = [];
  let reminderDelayMinutes: number | null = null;

  const blockedOp = matchBlockedSender(msg, blockedSenders);
  if (blockedOp) {
    ops.push(blockedOp);
    return { matchedRuleIds, ops, reminderDelayMinutes };
  }

  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (rule.account_id && rule.account_id !== msg.account_id) continue;
    if (alreadyApplied?.(rule.id, msg.id)) continue;
    if (!evaluateFilterGroup(rule.filter, msg, vipEmails)) continue;

    matchedRuleIds.push(rule.id);
    let stop = false;
    for (const action of rule.actions) {
      const converted = ruleActionToOp(action);
      if (converted) ops.push(converted);
      if (action.type === "set_reminder") reminderDelayMinutes = action.delay_minutes;
      if (action.type === "stop_evaluating") stop = true;
    }
    if (stop) break;
  }
  return { matchedRuleIds, ops, reminderDelayMinutes };
}

function ruleActionToOp(action: MailRuleAction): MailBatchOp | null {
  switch (action.type) {
    case "move_folder": return { op: "move_folder", target_folder_id: action.folder_id };
    case "copy_folder": return { op: "copy_folder", target_folder_id: action.folder_id };
    case "mark_read": return { op: "mark_read" };
    case "mark_unread": return { op: "mark_unread" };
    case "set_flag": return { op: "set_flag", color: action.color };
    case "clear_flag": return { op: "clear_flag" };
    case "mark_junk": return { op: "mark_junk" };
    case "move_trash": return { op: "move_trash" };
    case "mute_thread": return { op: "mute_thread", muted: true };
    default: return null;
  }
}
