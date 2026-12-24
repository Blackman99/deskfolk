/**
 * Security-gated Bot mail tools (ADR 0125):
 * 1. Accounts default to `bot_access = "none"`; only accounts explicitly set to `"read"` or `"draft"`
 *    (and matching `allowed_bot_ids` when non-empty) can be accessed.
 * 2. Read/search responses strictly cap body slices at 6000 chars so raw mail never spills into
 *    the shared workspace `tool-results/` folder (8000 char spillover threshold).
 * 3. Reading or searching untrusted email taints the turn (`taintedByUntrustedMail`), downgrading
 *    `auto` mode to `ask_first` for subsequent shell/file writes to block prompt-injection exfiltration.
 * 4. `mail_send_draft` uses `permissionVerdict(mode, "external_send")`: refused in `read_only`,
 *    and ALWAYS emits a once-only `mail-send` approval card even in `allow_all`.
 */
import { permissionVerdict, type MailAccount, type PermissionMode } from "@real-bot/protocol";
import type { ToolCtx, ToolResult } from "../collab-tools";
import type { MailCacheDb } from "../mail/cache-db";
import { toolFail as fail } from "../tool-result";

export const MAX_BOT_MAIL_BODY_CHARS = 6_000;
export const MAX_BOT_MAIL_LIST = 20;

/**
 * Once a turn has read untrusted email content, `auto` mode downgrades to `ask_first`
 * so a prompt injection inside an email cannot silently exfiltrate data via shell or file writes.
 */
export function effectiveTurnPermissionMode(baseMode: PermissionMode, taintedByUntrustedMail: boolean): PermissionMode {
  if (taintedByUntrustedMail && baseMode === "auto") return "ask_first";
  return baseMode;
}

export function assertBotMailAccess(
  account: MailAccount,
  botId: string,
  needed: "read" | "draft",
): { ok: true } | { ok: false; message: string } {
  if (account.bot_access === "none") {
    return { ok: false, message: `Mail account ${account.email} does not allow Bot access.` };
  }
  if (needed === "draft" && account.bot_access !== "draft") {
    return { ok: false, message: `Mail account ${account.email} is read-only for Bots.` };
  }
  if (account.allowed_bot_ids.length > 0 && !account.allowed_bot_ids.includes(botId)) {
    return { ok: false, message: `This Bot is not on the allowlist for mail account ${account.email}.` };
  }
  return { ok: true };
}

export type MailToolDeps = {
  cache: MailCacheDb;
  mode: PermissionMode;
  markTurnTainted?: () => void;
};

export function runMailTool(
  ctx: ToolCtx,
  name: string,
  args: Record<string, unknown>,
  deps: MailToolDeps,
): ToolResult {
  if (name === "mail_list_messages") {
    const accountId = String(args.account_id ?? "");
    const account = ctx.store.getMailAccount(accountId);
    const gate = assertBotMailAccess(account, ctx.botId, "read");
    if (!gate.ok) return fail("permission_denied", gate.message);
    deps.markTurnTainted?.();
    const limit = Math.min(MAX_BOT_MAIL_LIST, Math.max(1, Number(args.limit ?? 15)));
    const threads = deps.cache.listThreads({
      accountId,
      view: typeof args.view === "string" ? args.view : "unified:inbox",
      onlyUnread: args.unread_only === true,
      limit,
    });
    return {
      ok: true,
      data: {
        account: account.email,
        items: threads.map((t) => ({
          thread_id: t.thread_id,
          latest_message_id: t.latest_message_id,
          subject: t.subject.slice(0, 200),
          from: t.participants.map((p) => p.address),
          snippet: t.snippet.slice(0, 180),
          unread_count: t.unread_count,
          date_iso: new Date(t.latest_date_ms).toISOString(),
        })),
      },
      emitted: [],
    };
  }

  if (name === "mail_search_messages") {
    const accountId = String(args.account_id ?? "");
    const query = String(args.query ?? "").trim();
    if (!query) return fail("invalid_args", "query is required");
    const account = ctx.store.getMailAccount(accountId);
    const gate = assertBotMailAccess(account, ctx.botId, "read");
    if (!gate.ok) return fail("permission_denied", gate.message);
    deps.markTurnTainted?.();
    const limit = Math.min(MAX_BOT_MAIL_LIST, Math.max(1, Number(args.limit ?? 15)));
    const hits = deps.cache.searchMessages(query, { accountId, limit });
    return {
      ok: true,
      data: {
        account: account.email,
        items: hits.map((t) => ({
          thread_id: t.thread_id,
          latest_message_id: t.latest_message_id,
          subject: t.subject.slice(0, 200),
          from: t.participants.map((p) => p.address),
          snippet: t.snippet.slice(0, 180),
          date_iso: new Date(t.latest_date_ms).toISOString(),
        })),
      },
      emitted: [],
    };
  }

  if (name === "mail_read_message") {
    const accountId = String(args.account_id ?? "");
    const messageId = String(args.message_id ?? "");
    const offset = Math.max(0, Math.floor(Number(args.offset ?? 0)));
    const account = ctx.store.getMailAccount(accountId);
    const gate = assertBotMailAccess(account, ctx.botId, "read");
    if (!gate.ok) return fail("permission_denied", gate.message);
    const detail = deps.cache.getMessageDetail(messageId, new Set(), new Map(), new Set(), true);
    if (!detail || detail.account_id !== account.id) {
      return fail("not_found", "message not found in authorized account");
    }
    deps.markTurnTainted?.();
    const fullBody = detail.text_body ?? "";
    const slice = fullBody.slice(offset, offset + MAX_BOT_MAIL_BODY_CHARS);
    return {
      ok: true,
      data: {
        id: detail.id,
        thread_id: detail.thread_id,
        subject: detail.subject,
        from: detail.from,
        to: detail.to,
        cc: detail.cc,
        date_iso: new Date(detail.date_ms).toISOString(),
        body: slice,
        body_offset: offset,
        body_total_chars: fullBody.length,
        has_more: offset + slice.length < fullBody.length,
        attachments: detail.attachments.map((a) => ({ id: a.id, filename: a.filename, mime_type: a.mime_type, size: a.size })),
      },
      emitted: [],
    };
  }

  if (name === "mail_create_draft") {
    const accountId = String(args.account_id ?? "");
    const account = ctx.store.getMailAccount(accountId);
    const gate = assertBotMailAccess(account, ctx.botId, "draft");
    if (!gate.ok) return fail("permission_denied", gate.message);
    const to = Array.isArray(args.to) ? args.to.filter((s): s is string => typeof s === "string" && s.includes("@")).map((address) => ({ name: "", address })) : [];
    const cc = Array.isArray(args.cc) ? args.cc.filter((s): s is string => typeof s === "string" && s.includes("@")).map((address) => ({ name: "", address })) : [];
    if (!to.length) return fail("invalid_args", "at least one valid recipient in `to` is required");
    const draft = ctx.store.createMailDraft({
      account_id: account.id,
      to,
      cc,
      subject: String(args.subject ?? ""),
      text_body: String(args.text_body ?? ""),
      in_reply_to: typeof args.in_reply_to === "string" ? args.in_reply_to : null,
      created_by_bot_id: ctx.botId,
    });
    return {
      ok: true,
      data: { draft_id: draft.id, state: draft.state, account: account.email },
      emitted: [],
    };
  }

  if (name === "mail_send_draft") {
    const draftId = String(args.draft_id ?? "");
    const draft = ctx.store.getMailOutboxItem(draftId);
    const account = ctx.store.getMailAccount(draft.account_id);
    const gate = assertBotMailAccess(account, ctx.botId, "draft");
    if (!gate.ok) return fail("permission_denied", gate.message);

    const verdict = permissionVerdict(deps.mode, "external_send");
    if (verdict === "refuse") {
      return fail("permission_denied", "Sending email is refused in read_only permission mode.");
    }

    if (!ctx.approved) {
      const recipients = [
        `To: ${draft.to.map((a) => a.address).join(", ")}`,
        ...(draft.cc.length ? [`Cc: ${draft.cc.map((a) => a.address).join(", ")}`] : []),
        ...(draft.bcc.length ? [`Bcc: ${draft.bcc.map((a) => a.address).join(", ")}`] : []),
      ].join("\n");
      const attSummary = draft.attachments.length
        ? `\nAttachments: ${draft.attachments.map((a) => a.filename).join(", ")}`
        : "";
      const summary = `Send email from ${draft.from_address}\n${recipients}\nSubject: ${draft.subject}${attSummary}\n\n${draft.text_body.slice(0, 2000)}`;
      return {
        ok: true,
        waitApproval: {
          kind_key: "mail-send",
          target: draft.to.map((a) => a.address).join(", "),
          summary,
          run: () => {
            const submitted = ctx.store.submitMailDraft(draft.id);
            return { ok: true, data: { draft_id: submitted.id, state: submitted.state }, emitted: [] };
          },
        },
        emitted: [],
      };
    }

    const submitted = ctx.store.submitMailDraft(draft.id);
    return {
      ok: true,
      data: { draft_id: submitted.id, state: submitted.state },
      emitted: [],
    };
  }

  return fail("unknown_tool", `unknown mail tool ${name}`);
}
