/**
 * Unified flat-schema definitions for the 8 risk-stratified mail tools (ADR 0126).
 * Shared by both Bot collaboration tools (`prompts/tools/mail.ts`) and Project-session
 * `deskfolk` MCP / API bridges (`project-consult.ts` & `project-api-tools.ts`).
 */
import type { Locale } from "@real-bot/protocol";
import type { AgentTool } from "../engine/agent-runner";
import type { MailToolName } from "../project-app-tools";
import type { ToolDef } from "../prompts/tool-schema";

export const MAIL_OVERVIEW_DEF: ToolDef = {
  name: "mail_overview",
  description: {
    zh: "只读查看已授权邮箱的元数据与状态（不读取外部邮件正文）：op=accounts（列出授权账号、别名与权限）| folders | smart_mailboxes | signatures | outbox_status | sync（触发后台同步）| guide（搜索语法与用法）。",
    en: "Read-only overview of authorized mail metadata (no untrusted mail body): op=accounts | folders | smart_mailboxes | signatures | outbox_status | sync | guide.",
  },
  properties: {
    op: {
      type: "string",
      enum: ["accounts", "folders", "smart_mailboxes", "signatures", "outbox_status", "sync", "guide"],
      description: { zh: "要执行的只读操作。", en: "Overview operation to perform." },
    },
    account_id: { type: "string", description: { zh: "可选邮箱账号 ID（folders/sync/outbox_status 按账号过滤）。", en: "Optional mail account ID." } },
    wait: { type: "boolean", description: { zh: "仅 op=sync：是否等待同步完成再返回（默认 false）。", en: "For op=sync: wait for sync completion (default false)." } },
  },
  required: ["op"],
};

export const MAIL_SEARCH_DEF: ToolDef = {
  name: "mail_search",
  description: {
    zh: "在已授权邮箱中浏览会话线程、搜索邮件或联想联系人（会读取外部邮件内容并触发读信安全降权）。op=list_threads | search | contacts。",
    en: "List threads, search emails, or suggest contacts in authorized accounts (reads external mail metadata and taints the turn/session). op=list_threads | search | contacts.",
  },
  properties: {
    op: {
      type: "string",
      enum: ["list_threads", "search", "contacts"],
      description: { zh: "操作类型。", en: "Search/list operation." },
    },
    account_id: { type: "string", description: { zh: "邮箱账号 ID（list_threads/search 推荐指定）。", en: "Authorized mail account ID." } },
    view: { type: "string", description: { zh: "统一视图，如 unified:inbox、unified:vip、unified:flagged、unified:sent、unified:drafts、unified:archive、unified:trash、unified:junk、unified:all。", en: "Unified view name (e.g. unified:inbox, unified:vip, unified:flagged, unified:sent)." } },
    folder_id: { type: "string", description: { zh: "指定文件夹 ID（覆盖 view）。", en: "Specific folder ID." } },
    smart_mailbox_id: { type: "string", description: { zh: "指定智能邮箱 ID。", en: "Specific smart mailbox ID." } },
    query: { type: "string", description: { zh: "搜索词（op=search 支持 from: to: subject: is:unread is:flagged has:attachment；op=contacts 为前缀）。", en: "Search query or contact prefix." } },
    unread_only: { type: "boolean", description: { zh: "仅未读。", en: "Unread only." } },
    flagged_only: { type: "boolean", description: { zh: "仅旗标。", en: "Flagged only." } },
    has_attachment: { type: "boolean", description: { zh: "仅含附件。", en: "Has attachment only." } },
    flag_color: { type: "string", description: { zh: "按 7 色旗标筛选：red/orange/yellow/green/blue/purple/gray。", en: "Filter by flag color." } },
    limit: { type: "number", description: { zh: "返回条数（1-20，默认 15）。", en: "Max items (1-20, default 15)." } },
    offset: { type: "number", description: { zh: "分页偏移（默认 0）。", en: "Pagination offset (default 0)." } },
  },
  required: ["op"],
};

export const MAIL_READ_DEF: ToolDef = {
  name: "mail_read",
  description: {
    zh: "读取已授权邮箱中的单封邮件正文、整条线程或按需向服务器拉取未缓存正文（分页截断，触发读信安全降权）。op=message | thread | fetch_body。",
    en: "Read a message body, full thread, or fetch uncached body from server in authorized accounts (paginated, taints turn/session). op=message | thread | fetch_body.",
  },
  properties: {
    op: {
      type: "string",
      enum: ["message", "thread", "fetch_body"],
      description: { zh: "读取操作类型。", en: "Read operation." },
    },
    account_id: { type: "string", description: { zh: "可选：校验归属的邮箱账号 ID。", en: "Optional account ID check." } },
    message_id: { type: "string", description: { zh: "邮件 ID（op=message/fetch_body 必填）。", en: "Message ID (for message/fetch_body)." } },
    thread_id: { type: "string", description: { zh: "线程 ID（op=thread 必填）。", en: "Thread ID (for thread)." } },
    offset: { type: "number", description: { zh: "正文分页字符偏移（默认 0）。", en: "Character offset into body (default 0)." } },
  },
  required: ["op"],
};

export const MAIL_DRAFT_DEF: ToolDef = {
  name: "mail_draft",
  description: {
    zh: "管理邮件草稿、附件挂载与撤销发送（不直接外发）：op=create | reply | reply_all | forward | update | delete | list | undo_send | attach_file。",
    en: "Manage email drafts, outbound file attachments, and undo-send (never sends directly): op=create | reply | reply_all | forward | update | delete | list | undo_send | attach_file.",
  },
  properties: {
    op: {
      type: "string",
      enum: ["create", "reply", "reply_all", "forward", "update", "delete", "list", "undo_send", "attach_file"],
      description: { zh: "草稿操作类型。", en: "Draft operation." },
    },
    account_id: { type: "string", description: { zh: "邮箱账号 ID（create/reply/reply_all/forward/list 使用）。", en: "Mail account ID." } },
    draft_id: { type: "string", description: { zh: "草稿/发件箱项 ID（update/delete/undo_send/attach_file 必填）。", en: "Draft/outbox item ID." } },
    source_message_id: { type: "string", description: { zh: "回复或转发的源邮件 ID（reply/reply_all/forward 必填）。", en: "Source message ID for reply/reply_all/forward." } },
    from_address: { type: "string", description: { zh: "可选发件别名邮箱。", en: "Optional sender alias address." } },
    from_name: { type: "string", description: { zh: "可选发件人显示名。", en: "Optional sender display name." } },
    to: { type: "array", items: { type: "string" }, description: { zh: "收件人邮箱列表。", en: "Recipient email addresses." } },
    cc: { type: "array", items: { type: "string" }, description: { zh: "抄送列表。", en: "CC email addresses." } },
    bcc: { type: "array", items: { type: "string" }, description: { zh: "密送列表。", en: "BCC email addresses." } },
    subject: { type: "string", description: { zh: "邮件主题。", en: "Email subject." } },
    text_body: { type: "string", description: { zh: "纯文本正文。", en: "Plain-text body." } },
    html_body: { type: "string", description: { zh: "可选 HTML 正文。", en: "Optional HTML body." } },
    smime_sign: { type: "boolean", description: { zh: "是否使用 S/MIME 签名。", en: "Sign with S/MIME." } },
    smime_encrypt: { type: "boolean", description: { zh: "是否使用 S/MIME 加密（不可与 Bcc 同用）。", en: "Encrypt with S/MIME (incompatible with Bcc)." } },
    file_path: { type: "string", description: { zh: "仅 op=attach_file：工作区或项目目录内的本地文件路径。", en: "For op=attach_file: local file path inside workspace/project dir." } },
  },
  required: ["op"],
};

export const MAIL_ORGANIZE_DEF: ToolDef = {
  name: "mail_organize",
  description: {
    zh: "可逆邮件整理与稍后提醒：op=mark_read | mark_unread | set_flag | clear_flag | archive | mark_junk | move_trash | move_folder | copy_folder | mute_thread | reminder_create | reminder_update | reminder_list。",
    en: "Reversible email organization and reminders: op=mark_read | mark_unread | set_flag | clear_flag | archive | mark_junk | move_trash | move_folder | copy_folder | mute_thread | reminder_create | reminder_update | reminder_list.",
  },
  properties: {
    op: {
      type: "string",
      enum: [
        "mark_read",
        "mark_unread",
        "set_flag",
        "clear_flag",
        "archive",
        "mark_junk",
        "move_trash",
        "move_folder",
        "copy_folder",
        "mute_thread",
        "reminder_create",
        "reminder_update",
        "reminder_list",
      ],
      description: { zh: "整理操作类型。", en: "Organize operation." },
    },
    message_ids: { type: "array", items: { type: "string" }, description: { zh: "要批量操作的邮件 ID 列表。", en: "Message IDs to operate on." } },
    flag_color: { type: "string", description: { zh: "仅 set_flag：red/orange/yellow/green/blue/purple/gray。", en: "For set_flag: color." } },
    target_folder_id: { type: "string", description: { zh: "仅 move_folder/copy_folder：目标文件夹 ID。", en: "For move_folder/copy_folder: target folder ID." } },
    muted: { type: "boolean", description: { zh: "仅 mute_thread：是否静音。", en: "For mute_thread: muted flag." } },
    message_id: { type: "string", description: { zh: "仅 reminder_create：目标邮件 ID。", en: "For reminder_create: message ID." } },
    reminder_id: { type: "string", description: { zh: "仅 reminder_update：提醒 ID。", en: "For reminder_update: reminder ID." } },
    remind_at: { type: "string", description: { zh: "提醒触发 ISO 时间。", en: "Reminder ISO timestamp." } },
    reminder_status: { type: "string", enum: ["pending", "done", "dismissed"], description: { zh: "提醒状态。", en: "Reminder status." } },
  },
  required: ["op"],
};

export const MAIL_SAVE_ATTACHMENT_DEF: ToolDef = {
  name: "mail_save_attachment",
  description: {
    zh: "将邮件附件或原始 .eml 安全落盘到隔离目录（Bot 落到工作目录 mail-attachments/，项目会话落到 .deskfolk/mail/），供后续分析（触发读信安全降权）。op=save_attachment | export_eml。",
    en: "Save an email attachment or .eml into an isolated drop folder (mail-attachments/ or .deskfolk/mail/) for inspection (taints turn/session). op=save_attachment | export_eml.",
  },
  properties: {
    op: { type: "string", enum: ["save_attachment", "export_eml"], description: { zh: "导出类型。", en: "Export operation." } },
    message_id: { type: "string", description: { zh: "邮件 ID。", en: "Message ID." } },
    attachment_id: { type: "string", description: { zh: "仅 save_attachment：附件 ID（从 mail_read 获取）。", en: "For save_attachment: attachment ID." } },
  },
  required: ["op", "message_id"],
};

export const MAIL_SEND_DEF: ToolDef = {
  name: "mail_send",
  description: {
    zh: "请求发送、定时发送、改期或重试邮件草稿。默认弹出一次性审批卡核对收件人/主题/正文/附件哈希；仅在账号开启免确认且满足白名单/额度/安全护栏时直接进入 30 秒撤销缓冲。op=send | schedule | reschedule | retry。",
    en: "Send, schedule, reschedule, or retry an email draft. Requires once-only approval card unless account auto-send allowlist, quota, and taint checks all pass (with >=30s undo window). op=send | schedule | reschedule | retry.",
  },
  properties: {
    op: { type: "string", enum: ["send", "schedule", "reschedule", "retry"], description: { zh: "发送操作类型。", en: "Send operation." } },
    draft_id: { type: "string", description: { zh: "草稿/发件箱 ID。", en: "Draft/outbox item ID." } },
    scheduled_at: { type: "string", description: { zh: "仅 schedule/reschedule：未来的 ISO 时间戳。", en: "For schedule/reschedule: future ISO timestamp." } },
  },
  required: ["op", "draft_id"],
};

export const MAIL_MANAGE_DEF: ToolDef = {
  name: "mail_manage",
  description: {
    zh: "高危或跨账号邮箱管理（一律弹卡由用户逐次确认）：op=delete_forever | folder_create | folder_rename | folder_delete | rule_upsert | rule_delete | smart_mailbox_upsert | smart_mailbox_delete | vip_add | vip_remove | blocked_add | blocked_remove。",
    en: "High-risk or cross-account mail management (always requires per-call approval card): op=delete_forever | folder_create | folder_rename | folder_delete | rule_upsert | rule_delete | smart_mailbox_upsert | smart_mailbox_delete | vip_add | vip_remove | blocked_add | blocked_remove.",
  },
  properties: {
    op: {
      type: "string",
      enum: [
        "delete_forever",
        "folder_create",
        "folder_rename",
        "folder_delete",
        "rule_upsert",
        "rule_delete",
        "smart_mailbox_upsert",
        "smart_mailbox_delete",
        "vip_add",
        "vip_remove",
        "blocked_add",
        "blocked_remove",
      ],
      description: { zh: "管理操作类型。", en: "Management operation." },
    },
    account_id: { type: "string", description: { zh: "关联邮箱账号 ID（跨账号操作亦需填写一个你拥有 manage 权限的授权账号 ID）。", en: "Authorized mail account ID with manage permission." } },
    message_ids: { type: "array", items: { type: "string" }, description: { zh: "仅 delete_forever：要永久删除的邮件 ID。", en: "For delete_forever: message IDs." } },
    folder_id: { type: "string", description: { zh: "仅 folder_rename/folder_delete：文件夹 ID。", en: "For folder_rename/folder_delete: folder ID." } },
    folder_path: { type: "string", description: { zh: "仅 folder_create/folder_rename：文件夹路径。", en: "For folder_create/folder_rename: folder path." } },
    id: { type: "string", description: { zh: "编辑或删除的规则/智能邮箱/屏蔽项 ID。", en: "Target rule/smart mailbox/blocked sender ID." } },
    name: { type: "string", description: { zh: "名称（规则/智能邮箱/VIP）。", en: "Name for rule/smart mailbox/VIP." } },
    email: { type: "string", description: { zh: "VIP 邮箱地址。", en: "VIP email address." } },
    pattern: { type: "string", description: { zh: "屏蔽发件人邮箱或域名模式。", en: "Blocked sender email or domain pattern." } },
    block_action: { type: "string", enum: ["junk", "trash"], description: { zh: "屏蔽动作：junk 或 trash。", en: "Blocked sender action: junk or trash." } },
    filter: { type: "object", description: { zh: "声明式筛选 AST（规则/智能邮箱）。", en: "Declarative filter AST (rules/smart mailboxes)." } },
    actions: { type: "array", items: { type: "object" }, description: { zh: "规则动作列表。", en: "Rule actions list." } },
    enabled: { type: "boolean", description: { zh: "规则是否启用。", en: "Rule enabled flag." } },
  },
  required: ["op", "account_id"],
};

export const ALL_MAIL_TOOL_DEFS: Record<MailToolName, ToolDef> = {
  mail_overview: MAIL_OVERVIEW_DEF,
  mail_search: MAIL_SEARCH_DEF,
  mail_read: MAIL_READ_DEF,
  mail_draft: MAIL_DRAFT_DEF,
  mail_organize: MAIL_ORGANIZE_DEF,
  mail_save_attachment: MAIL_SAVE_ATTACHMENT_DEF,
  mail_send: MAIL_SEND_DEF,
  mail_manage: MAIL_MANAGE_DEF,
};

export const READ_ONLY_MAIL_TOOLS: ReadonlySet<string> = new Set([
  "mail_overview",
  "mail_search",
  "mail_read",
]);

export function mailToolDefToAgentTool(def: ToolDef, locale: Locale = "zh"): AgentTool {
  const properties: Record<string, unknown> = {};
  for (const [key, prop] of Object.entries(def.properties)) {
    properties[key] = {
      type: prop.type,
      description: prop.description[locale] ?? prop.description.en,
      ...(prop.enum ? { enum: prop.enum } : {}),
      ...(prop.items ? { items: prop.items } : {}),
    };
  }
  return {
    name: def.name,
    description: def.description[locale] ?? def.description.en,
    readOnly: READ_ONLY_MAIL_TOOLS.has(def.name),
    inputSchema: {
      type: "object",
      properties,
      ...(def.required?.length ? { required: def.required } : {}),
    },
  };
}
