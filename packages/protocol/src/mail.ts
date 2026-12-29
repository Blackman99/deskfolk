/**
 * Integrated mail client protocol types and pure helpers (ADR 0125).
 * No I/O — shared between daemon, desktop-nsh, and remote PWA.
 */

export const MAIL_AUTH_KINDS = ["password", "oauth_google", "oauth_microsoft"] as const;
export type MailAuthKind = (typeof MAIL_AUTH_KINDS)[number];

export const MAIL_TLS_MODES = ["tls", "starttls", "none"] as const;
export type MailTlsMode = (typeof MAIL_TLS_MODES)[number];

export const MAIL_ACCOUNT_STATUSES = ["connected", "syncing", "auth_required", "error", "paused"] as const;
export type MailAccountStatus = (typeof MAIL_ACCOUNT_STATUSES)[number];

export const MAIL_NOTIFY_MODES = ["off", "vip", "all"] as const;
export type MailNotifyMode = (typeof MAIL_NOTIFY_MODES)[number];

export const MAIL_BOT_ACCESS_LEVELS = ["none", "read", "draft"] as const;
export type MailBotAccessLevel = (typeof MAIL_BOT_ACCESS_LEVELS)[number];

export const MAIL_GRANT_SURFACES = ["bot", "project"] as const;
export type MailGrantSurface = (typeof MAIL_GRANT_SURFACES)[number];

export const MAIL_GRANT_SCOPE_MODES = ["selected", "all"] as const;
export type MailGrantScopeMode = (typeof MAIL_GRANT_SCOPE_MODES)[number];

export const MAIL_ACTION_REQUEST_KINDS = ["send", "schedule", "reschedule", "retry", "manage"] as const;
export type MailActionRequestKind = (typeof MAIL_ACTION_REQUEST_KINDS)[number];

export const MAIL_ACTION_REQUEST_STATUSES = ["pending", "approved", "rejected", "invalidated", "expired"] as const;
export type MailActionRequestStatus = (typeof MAIL_ACTION_REQUEST_STATUSES)[number];

/** Public consumer email domains forbidden as whole-domain (`@domain`) auto-send allowlist wildcards. */
export const PUBLIC_MAIL_DOMAINS: ReadonlySet<string> = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "qq.com",
  "foxmail.com",
  "163.com",
  "126.com",
  "yeah.net",
  "sina.com",
  "sina.cn",
  "sohu.com",
  "aliyun.com",
  "yahoo.com",
  "yahoo.co.jp",
  "proton.me",
  "protonmail.com",
  "aol.com",
  "yandex.com",
  "yandex.ru",
  "zoho.com",
  "gmx.com",
  "mail.com",
  "fastmail.com",
]);

/**
 * Validates one entry in an account's auto-send recipient allowlist:
 * - Either an exact email address (`alice@example.com`), or
 * - A private domain wildcard (`@company.com`, refusing public consumer domains like `@gmail.com`).
 */
export function normalizeSendAllowlistEntry(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const s = raw.trim().toLowerCase();
  if (!s || /[\r\n\0\s<>]/.test(s)) return { ok: false, error: "invalid characters in allowlist entry" };
  if (s.startsWith("@")) {
    const domain = s.slice(1);
    if (!domain || !domain.includes(".") || domain.startsWith(".") || domain.endsWith(".") || domain.includes("@")) {
      return { ok: false, error: `invalid domain pattern: ${raw}` };
    }
    if (PUBLIC_MAIL_DOMAINS.has(domain)) {
      return { ok: false, error: `public email domain @${domain} cannot be allowlisted as a whole domain; list specific addresses instead` };
    }
    return { ok: true, value: `@${domain}` };
  }
  const at = s.indexOf("@");
  if (at <= 0 || at !== s.lastIndexOf("@")) return { ok: false, error: `invalid email address: ${raw}` };
  const domain = s.slice(at + 1);
  if (!domain.includes(".") || domain.startsWith(".") || domain.endsWith(".")) {
    return { ok: false, error: `invalid email domain: ${raw}` };
  }
  return { ok: true, value: s };
}

export type MailAgentGrant = {
  account_id: string;
  surface: MailGrantSurface;
  can_read: boolean;
  can_compose: boolean;
  can_organize: boolean;
  can_manage: boolean;
  scope_mode: MailGrantScopeMode;
  scope_ids: string[];
  send_without_card: boolean;
  send_allowlist: string[];
  send_hourly_limit: number;
  allow_ungated_agents: boolean;
  updated_at: string;
};

export type MailActionRequest = {
  id: string;
  account_id: string;
  action_kind: MailActionRequestKind;
  draft_id: string | null;
  payload: Record<string, unknown>;
  content_sha256: string;
  source_surface: MailGrantSurface;
  source_session_id: string;
  source_actor_id: string;
  status: MailActionRequestStatus;
  summary: string;
  created_at: string;
  decided_at: string | null;
};

export const MAIL_FLAG_COLORS = ["red", "orange", "yellow", "green", "blue", "purple", "gray"] as const;
export type MailFlagColor = (typeof MAIL_FLAG_COLORS)[number];

export const MAIL_SPECIAL_USES = ["inbox", "sent", "drafts", "junk", "trash", "archive", "all", "flagged", "important", "custom"] as const;
export type MailSpecialUse = (typeof MAIL_SPECIAL_USES)[number];

export const MAIL_UNIFIED_VIEWS = [
  "unified:inbox",
  "unified:vip",
  "unified:flagged",
  "unified:reminders",
  "unified:scheduled",
  "unified:drafts",
  "unified:sent",
  "unified:junk",
  "unified:trash",
  "unified:all",
] as const;
export type MailUnifiedView = (typeof MAIL_UNIFIED_VIEWS)[number];

export const MAIL_OUTBOX_STATES = [
  "draft",
  "undo_wait",
  "scheduled",
  "queued",
  "sending",
  "ambiguous_verify",
  "sent",
  "failed_retryable",
  "failed_permanent",
] as const;
export type MailOutboxState = (typeof MAIL_OUTBOX_STATES)[number];

export const MAIL_SMIME_STATES = ["none", "signed_valid", "signed_untrusted", "signed_invalid", "encrypted", "signed_and_encrypted", "decrypt_failed"] as const;
export type MailSmimeState = (typeof MAIL_SMIME_STATES)[number];

export type MailServerConfig = {
  host: string;
  port: number;
  tls: MailTlsMode;
  username: string;
};

export type MailAlias = {
  email: string;
  name: string;
  signature_id?: string | null;
};

export type MailAccount = {
  id: string;
  label: string;
  email: string;
  provider_preset: string;
  auth_kind: MailAuthKind;
  imap: MailServerConfig;
  smtp: MailServerConfig;
  aliases: MailAlias[];
  sync_days: number;
  notify_mode: MailNotifyMode;
  use_system_proxy: boolean;
  server_auto_saves_sent: boolean;
  requires_imap_id: boolean;
  oauth_client_id?: string | null;
  bot_access: MailBotAccessLevel;
  allowed_bot_ids: string[];
  default_signature_id: string | null;
  default_smime_cert_id: string | null;
  has_credential: boolean;
  status: MailAccountStatus;
  last_sync_at: string | null;
  last_error: string | null;
  enabled: boolean;
  revision: number;
  created_at: string;
  updated_at: string;
};

export type MailFolder = {
  id: string;
  account_id: string;
  path: string;
  delimiter: string;
  name: string;
  special_use: MailSpecialUse;
  unread_count: number;
  total_count: number;
  uid_validity: number | null;
  sort_order: number;
};

export type MailAddress = {
  name: string;
  address: string;
};

export type MailAttachmentMeta = {
  id: string;
  message_id: string;
  part_id: string;
  cid: string | null;
  filename: string;
  mime_type: string;
  size: number;
  is_inline: boolean;
  downloaded: boolean;
};

export type MailSmimeInfo = {
  state: MailSmimeState;
  signer_email?: string | null;
  signer_subject?: string | null;
  signer_issuer?: string | null;
  signer_fingerprint?: string | null;
  expires_at?: string | null;
  error?: string | null;
};

export type MailMessageHeader = {
  id: string;
  account_id: string;
  folder_id: string;
  folder_role: MailSpecialUse;
  uid: number;
  message_id: string;
  thread_id: string;
  from: MailAddress[];
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  reply_to: MailAddress[];
  subject: string;
  snippet: string;
  date_ms: number;
  size: number;
  is_unread: boolean;
  is_flagged: boolean;
  flag_color: MailFlagColor | null;
  is_answered: boolean;
  is_forwarded: boolean;
  is_muted: boolean;
  is_vip: boolean;
  has_attachments: boolean;
  smime_state: MailSmimeState;
  reminder_at: string | null;
};

export type MailMessageDetail = MailMessageHeader & {
  text_body: string;
  html_body: string | null;
  has_remote_images: boolean;
  remote_images_allowed: boolean;
  attachments: MailAttachmentMeta[];
  smime: MailSmimeInfo;
  raw_headers: Array<{ name: string; value: string }>;
  body_fetched: boolean;
};

export type MailThreadSummary = {
  thread_id: string;
  account_ids: string[];
  folder_ids: string[];
  subject: string;
  snippet: string;
  participants: MailAddress[];
  message_count: number;
  unread_count: number;
  latest_date_ms: number;
  latest_message_id: string;
  is_flagged: boolean;
  flag_color: MailFlagColor | null;
  is_muted: boolean;
  is_vip: boolean;
  has_attachments: boolean;
  smime_state: MailSmimeState;
  reminder_at: string | null;
};

export type MailDraftAttachment = {
  id: string;
  filename: string;
  mime_type: string;
  size: number;
  local_path: string;
  /** Optional SHA-256 hex digest of the staged attachment snapshot, verified before send. */
  sha256?: string | null;
  /** Optional original workspace/project path (for approval card display only). */
  source_path?: string | null;
};

export type MailOutboxItem = {
  id: string;
  account_id: string;
  from_address: string;
  from_name: string;
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  subject: string;
  text_body: string;
  html_body: string | null;
  in_reply_to: string | null;
  references: string[];
  reply_mode: "new" | "reply" | "reply_all" | "forward";
  source_message_id: string | null;
  attachments: MailDraftAttachment[];
  smime_sign: boolean;
  smime_encrypt: boolean;
  smime_cert_id: string | null;
  message_id_header: string;
  remote_draft_uid: number | null;
  state: MailOutboxState;
  undo_until: string | null;
  scheduled_at: string | null;
  attempts: number;
  last_error: string | null;
  created_by_bot_id: string | null;
  /** Which agent wrote the draft (ADR 0126); null when you did. */
  drafted_by: MailGrantSurface | null;
  created_at: string;
  updated_at: string;
};

/** Metadata-only outbox event payload (no body/recipients/attachments on shared sync-v1 bus). */
export type MailOutboxEventSummary = Pick<
  MailOutboxItem,
  "id" | "account_id" | "state" | "undo_until" | "scheduled_at" | "attempts" | "last_error" | "updated_at"
>;

export function toMailOutboxEventSummary(item: MailOutboxItem): MailOutboxEventSummary {
  return {
    id: item.id,
    account_id: item.account_id,
    state: item.state,
    undo_until: item.undo_until,
    scheduled_at: item.scheduled_at,
    attempts: item.attempts,
    last_error: item.last_error,
    updated_at: item.updated_at,
  };
}

export type MailSignature = {
  id: string;
  account_id: string | null;
  name: string;
  text_body: string;
  html_body: string;
  is_default: boolean;
  created_at: string;
  updated_at: string;
};

export type MailVip = {
  id: string;
  email: string;
  name: string;
  created_at: string;
};

export type MailReminder = {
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

export type MailBlockedSender = {
  id: string;
  pattern: string;
  action: "junk" | "trash";
  created_at: string;
};

export type MailSmimeCert = {
  id: string;
  kind: "identity" | "peer";
  email: string;
  subject: string;
  issuer: string;
  fingerprint: string;
  not_before: string;
  not_after: string;
  has_private_key: boolean;
  trusted: boolean;
  created_at: string;
};

export type MailGlobalPreferences = {
  undo_send_seconds: number;
  block_remote_images: boolean;
  default_sync_days: number;
  attachment_cache_mb: number;
  thread_sort: "newest_first" | "oldest_first";
  flag_names: Partial<Record<MailFlagColor, string>>;
};

export type MailOAuthProviderConfigSummary = {
  configured: boolean;
  source: "env" | "saved" | "none";
  client_id: string | null;
  has_client_secret: boolean;
};

export type MailOAuthConfigResponse = {
  oauth_google: MailOAuthProviderConfigSummary;
  oauth_microsoft: MailOAuthProviderConfigSummary;
};

export type MailQuoteRef = {
  account_id: string;
  message_id: string;
  thread_id: string;
  subject: string;
  from: string;
  date_iso: string;
  excerpt: string;
};

export type MailBatchOp =
  | { op: "mark_read" }
  | { op: "mark_unread" }
  | { op: "set_flag"; color: MailFlagColor }
  | { op: "clear_flag" }
  | { op: "archive" }
  | { op: "mark_junk" }
  | { op: "move_trash" }
  | { op: "delete_forever" }
  | { op: "move_folder"; target_folder_id: string }
  | { op: "copy_folder"; target_folder_id: string }
  | { op: "mute_thread"; muted: boolean };

export type MailSyncAccountState = {
  account_id: string;
  status: MailAccountStatus;
  progress: number | null;
  last_sync_at: string | null;
  last_error: string | null;
};

export type MailtoDraft = {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
};

/**
 * Apple Mail encodes 7 flag colors onto three IMAP keyword bits (`$MailFlagBit0..2`) alongside `\Flagged`.
 * Bit pattern: 0=red, 1=orange, 2=yellow, 3=green, 4=blue, 5=purple, 6=gray.
 */
const COLOR_TO_BITS: Record<MailFlagColor, number> = {
  red: 0,
  orange: 1,
  yellow: 2,
  green: 3,
  blue: 4,
  purple: 5,
  gray: 6,
};

const BITS_TO_COLOR: readonly MailFlagColor[] = ["red", "orange", "yellow", "green", "blue", "purple", "gray"];

export function appleMailKeywordsForFlagColor(color: MailFlagColor): { add: string[]; remove: string[] } {
  const bits = COLOR_TO_BITS[color] ?? 0;
  const add = ["\\Flagged"];
  const remove: string[] = [];
  for (let i = 0; i < 3; i++) {
    const kw = `$MailFlagBit${i}`;
    if ((bits & (1 << i)) !== 0) add.push(kw);
    else remove.push(kw);
  }
  return { add, remove };
}

export function appleMailFlagColorFromKeywords(flags: readonly string[]): MailFlagColor | null {
  const set = new Set(flags.map((f) => f.toLowerCase()));
  if (!set.has("\\flagged")) return null;
  let bits = 0;
  if (set.has("$mailflagbit0")) bits |= 1;
  if (set.has("$mailflagbit1")) bits |= 2;
  if (set.has("$mailflagbit2")) bits |= 4;
  return BITS_TO_COLOR[bits] ?? "red";
}

export function isMailFlagColor(value: unknown): value is MailFlagColor {
  return typeof value === "string" && (MAIL_FLAG_COLORS as readonly string[]).includes(value);
}

export function normalizeMailAddress(email: string): string {
  return email.trim().toLowerCase();
}

/** Parse RFC 6068 `mailto:` URI into compose draft fields. Returns null for non-mailto URIs. */
export function parseMailtoUrl(raw: string): MailtoDraft | null {
  const trimmed = raw.trim();
  if (!/^mailto:/i.test(trimmed)) return null;
  const rest = trimmed.slice(7);
  const qIndex = rest.indexOf("?");
  const rawPath = qIndex === -1 ? rest : rest.slice(0, qIndex);
  const rawQuery = qIndex === -1 ? "" : rest.slice(qIndex + 1);
  const splitEmails = (value: string): string[] =>
    decodeSafe(value)
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0 && item.includes("@"));

  const to = splitEmails(rawPath);
  const cc: string[] = [];
  const bcc: string[] = [];
  let subject = "";
  let body = "";

  if (rawQuery) {
    for (const part of rawQuery.split("&")) {
      if (!part) continue;
      const eq = part.indexOf("=");
      const key = decodeSafe(eq === -1 ? part : part.slice(0, eq)).trim().toLowerCase();
      const val = eq === -1 ? "" : decodeSafe(part.slice(eq + 1));
      if (key === "to") to.push(...splitEmails(val));
      else if (key === "cc") cc.push(...splitEmails(val));
      else if (key === "bcc") bcc.push(...splitEmails(val));
      else if (key === "subject" && !subject) subject = val;
      else if (key === "body" && !body) body = val;
    }
  }
  return {
    to: [...new Set(to)],
    cc: [...new Set(cc)],
    bcc: [...new Set(bcc)],
    subject,
    body,
  };
}

function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, "%20"));
  } catch {
    return value;
  }
}
