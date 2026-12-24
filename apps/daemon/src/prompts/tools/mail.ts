/**
 * Bot tool schemas for opt-in mail access (ADR 0125).
 * Only offered to Bots explicitly authorized on at least one mail account (`bot_access != 'none'`).
 * Never exposed through MCP.
 */
import type { ToolDef } from "../tool-schema";

export const MAIL_LIST_MESSAGES: ToolDef = {
  name: "mail_list_messages",
  description: {
    zh: "列出已授权邮箱账号的最近邮件线程摘要（分页，默认最多 20 条）。",
    en: "List recent email thread summaries from an authorized mail account (paginated, max 20).",
  },
  properties: {
    account_id: { type: "string", description: { zh: "已授权的邮箱账号 ID。", en: "Authorized mail account ID." } },
    view: { type: "string", description: { zh: "视图，如 unified:inbox、unified:vip、unified:flagged。", en: "View such as unified:inbox, unified:vip, unified:flagged." } },
    unread_only: { type: "boolean", description: { zh: "仅看未读邮件。", en: "Only return unread threads." } },
    limit: { type: "number", description: { zh: "返回数量（1–20）。", en: "Max results (1–20)." } },
  },
  required: ["account_id"],
};

export const MAIL_SEARCH_MESSAGES: ToolDef = {
  name: "mail_search_messages",
  description: {
    zh: "在已授权邮箱账号内搜索邮件（支持 from: subject: is:unread has:attachment 语法）。",
    en: "Search emails inside an authorized mail account (supports from:, subject:, is:unread, has:attachment).",
  },
  properties: {
    account_id: { type: "string", description: { zh: "已授权的邮箱账号 ID。", en: "Authorized mail account ID." } },
    query: { type: "string", description: { zh: "搜索关键词或结构化查询。", en: "Search query string." } },
    limit: { type: "number", description: { zh: "返回数量（1–20）。", en: "Max results (1–20)." } },
  },
  required: ["account_id", "query"],
};

export const MAIL_READ_MESSAGE: ToolDef = {
  name: "mail_read_message",
  description: {
    zh: "读取已授权邮箱中单封邮件的纯文本正文与附件列表（分页截断，单次最多 6000 字符）。",
    en: "Read plain-text body and attachment metadata of one message in an authorized account (paginated, max 6000 chars).",
  },
  properties: {
    account_id: { type: "string", description: { zh: "已授权的邮箱账号 ID。", en: "Authorized mail account ID." } },
    message_id: { type: "string", description: { zh: "邮件 ID。", en: "Message ID." } },
    offset: { type: "number", description: { zh: "正文分页字符偏移（默认 0）。", en: "Character offset into body (default 0)." } },
  },
  required: ["account_id", "message_id"],
};

export const MAIL_CREATE_DRAFT: ToolDef = {
  name: "mail_create_draft",
  description: {
    zh: "在已授权写草稿的邮箱账号中创建一封邮件草稿（不会自动发出）。",
    en: "Create an email draft in an account authorized for drafting (never sends automatically).",
  },
  properties: {
    account_id: { type: "string", description: { zh: "已授权的邮箱账号 ID。", en: "Authorized mail account ID." } },
    to: { type: "array", items: { type: "string" }, description: { zh: "收件人邮箱列表。", en: "Recipient email addresses." } },
    cc: { type: "array", items: { type: "string" }, description: { zh: "抄送列表。", en: "CC addresses." } },
    subject: { type: "string", description: { zh: "邮件主题。", en: "Email subject." } },
    text_body: { type: "string", description: { zh: "邮件正文。", en: "Plain-text email body." } },
    in_reply_to: { type: "string", description: { zh: "回复的原始 Message-ID。", en: "Original Message-ID when replying." } },
  },
  required: ["account_id", "to", "subject", "text_body"],
};

export const MAIL_SEND_DRAFT: ToolDef = {
  name: "mail_send_draft",
  description: {
    zh: "请求发送已创建的草稿。无论权限模式如何，发送前一律弹出一次性批准卡由用户核对全文并放行。",
    en: "Request sending an existing draft. Always opens a once-only approval card showing full recipients, subject, body, and attachments.",
  },
  properties: {
    draft_id: { type: "string", description: { zh: "草稿 ID。", en: "Draft ID to send." } },
  },
  required: ["draft_id"],
};

export const MAIL_TOOL_DEFS: readonly ToolDef[] = [
  MAIL_LIST_MESSAGES,
  MAIL_SEARCH_MESSAGES,
  MAIL_READ_MESSAGE,
  MAIL_CREATE_DRAFT,
  MAIL_SEND_DRAFT,
];

export const MAIL_TOOL_NAMES: ReadonlySet<string> = new Set(MAIL_TOOL_DEFS.map((t) => t.name));
