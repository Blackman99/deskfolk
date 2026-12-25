/**
 * Remote E2EE whitelist for the integrated mail client (ADR 0125).
 * Mirrors every route served by `local-api/routes/mail.ts` with strict schema & size bounds so
 * paired phones and tablets have complete mail parity with the desktop workbench.
 */
import {
  MAIL_ACTION_REQUEST_STATUSES,
  MAIL_AUTH_KINDS,
  MAIL_BOT_ACCESS_LEVELS,
  MAIL_FLAG_COLORS,
  MAIL_GRANT_SCOPE_MODES,
  MAIL_GRANT_SURFACES,
  MAIL_NOTIFY_MODES,
  MAIL_TLS_MODES,
  MAIL_UNIFIED_VIEWS,
  isValidMailFilterGroup,
  isValidMailRuleActions,
} from "@real-bot/protocol";
import type { RemoteRequest } from "@real-bot/remote";
import { isUlid } from "../ids";

export type Check = (value: unknown) => boolean;
export type Fields = Record<string, Check>;
export type AddRoute = (method: RemoteRequest["method"], pattern: string, body?: Fields, required?: string[], patch?: boolean) => void;
export type GetRoute = (pattern: string, query?: Fields, queryRequired?: string[]) => void;

const string: Check = (v) => typeof v === "string";
const bool: Check = (v) => typeof v === "boolean";
const id: Check = (v) => typeof v === "string" && isUlid(v);
const nullable = (check: Check): Check => (v) => v === null || check(v);
const boundedStr = (max: number): Check => (v) => typeof v === "string" && v.length <= max;
const list = (check: Check, max = 1000): Check => (v) => Array.isArray(v) && v.length <= max && v.every(check);
const one = (...values: unknown[]): Check => (v) => values.includes(v);
const intRange = (min: number, max: number): Check => (v) => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const object = (fields: Fields, required: string[] = []): Check => (v) =>
  !!v &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  Object.entries(v).every(([k, value]) => Object.hasOwn(fields, k) && fields[k](value)) &&
  required.every((k) => Object.hasOwn(v, k));

/** Base64 payload budget so an S/MIME certificate upload fits comfortably in one 1 MiB Noise message. */
const MAIL_SMIME_BASE64_MAX = 512 * 1024;

export function registerMailRoutes(get: GetRoute, add: AddRoute): void {
  const flagColor = one(...MAIL_FLAG_COLORS);
  const authKind = one(...MAIL_AUTH_KINDS);
  const tlsMode = one(...MAIL_TLS_MODES);
  const notifyMode = one(...MAIL_NOTIFY_MODES);
  const botAccess = one(...MAIL_BOT_ACCESS_LEVELS);
  const mailAddr = object({ name: boundedStr(256), address: boundedStr(320) }, ["address"]);
  const mailAlias = object({ email: boundedStr(320), name: boundedStr(256), signature_id: nullable(id) }, ["email"]);
  const serverCfg = object({
    host: boundedStr(256),
    port: intRange(1, 65535),
    tls: tlsMode,
    username: boundedStr(320),
  });
  const accountFields: Fields = {
    label: boundedStr(256),
    email: boundedStr(320),
    provider_preset: boundedStr(64),
    auth_kind: authKind,
    imap: serverCfg,
    smtp: serverCfg,
    aliases: list(mailAlias, 64),
    sync_days: intRange(1, 3650),
    notify_mode: notifyMode,
    use_system_proxy: bool,
    server_auto_saves_sent: bool,
    requires_imap_id: bool,
    oauth_client_id: nullable(boundedStr(512)),
    oauth_flow_id: nullable(id),
    bot_access: botAccess,
    allowed_bot_ids: list(id, 200),
    default_signature_id: nullable(id),
    default_smime_cert_id: nullable(id),
    enabled: bool,
    credential: boundedStr(8192),
  };
  const draftAttachment = object(
    {
      id: boundedStr(128),
      filename: boundedStr(512),
      mime_type: boundedStr(256),
      size: intRange(0, 100 * 1024 * 1024),
      local_path: boundedStr(4096),
    },
    ["id", "filename", "mime_type", "size", "local_path"],
  );
  const draftBody: Fields = {
    account_id: id,
    from_address: boundedStr(320),
    from_name: boundedStr(256),
    to: list(mailAddr, 200),
    cc: list(mailAddr, 200),
    bcc: list(mailAddr, 200),
    subject: boundedStr(1000),
    text_body: boundedStr(500_000),
    html_body: nullable(boundedStr(500_000)),
    in_reply_to: nullable(boundedStr(512)),
    references: list(boundedStr(512), 100),
    reply_mode: one("new", "reply", "reply_all", "forward"),
    source_message_id: nullable(id),
    attachments: list(draftAttachment, 50),
    smime_sign: bool,
    smime_encrypt: bool,
    smime_cert_id: nullable(id),
  };
  const mailBatchOp = object(
    {
      op: one(
        "mark_read",
        "mark_unread",
        "set_flag",
        "clear_flag",
        "archive",
        "mark_junk",
        "move_trash",
        "delete_forever",
        "move_folder",
        "copy_folder",
        "mute_thread",
      ),
      color: flagColor,
      target_folder_id: id,
      muted: bool,
    },
    ["op"],
  );
  const flagNamesMap: Check = (v) =>
    !!v &&
    typeof v === "object" &&
    !Array.isArray(v) &&
    Object.entries(v).every(([k, val]) => (MAIL_FLAG_COLORS as readonly string[]).includes(k) && typeof val === "string" && val.length <= 64);
  const positivePage = (max: number): Check => (v) => typeof v === "string" && /^[1-9][0-9]{0,2}$/.test(v) && Number(v) <= max;
  const nonNegOffset: Check = (v) => typeof v === "string" && /^(0|[1-9][0-9]{0,4})$/.test(v);

  // Presets & Preferences
  get("mail/presets");
  get("mail/preferences");
  add(
    "PATCH",
    "mail/preferences",
    {
      undo_send_seconds: intRange(0, 60),
      block_remote_images: bool,
      default_sync_days: intRange(1, 3650),
      attachment_cache_mb: intRange(16, 100_000),
      thread_sort: one("newest_first", "oldest_first"),
      flag_names: flagNamesMap,
    },
    [],
    true,
  );

  // Accounts
  get("mail/accounts");
  add("POST", "mail/accounts", accountFields, ["email"]);
  get("mail/accounts/:id");
  add("PATCH", "mail/accounts/:id", accountFields, [], true);
  add("DELETE", "mail/accounts/:id");
  add("POST", "mail/accounts/:id/test", { credential: boundedStr(8192) });
  add("POST", "mail/accounts/:id/sync", {});

  // OAuth2 Config & Flows
  get("mail/oauth/config");
  add(
    "PATCH",
    "mail/oauth/config",
    {
      provider: one("oauth_google"),
      client_id: nullable(boundedStr(512)),
      client_secret: nullable(boundedStr(512)),
    },
    [],
    true,
  );
  add(
    "POST",
    "mail/oauth/start",
    {
      provider: one("oauth_google", "oauth_microsoft"),
      client_id: boundedStr(512),
      client_secret: boundedStr(512),
      login_hint: boundedStr(320),
    },
    ["provider"],
  );
  get("mail/oauth/status/:id");
  add("POST", "mail/oauth/cancel/:id", {});

  // Folders
  get("mail/folders", { account_id: id });
  add("POST", "mail/folders", { account_id: id, path: boundedStr(512) }, ["account_id", "path"]);
  add("PATCH", "mail/folders/:id", { path: boundedStr(512) }, ["path"], true);
  add("DELETE", "mail/folders/:id");

  // Threads, Messages & Attachments
  get("mail/threads", {
    view: boundedStr(64),
    account_id: id,
    folder_id: id,
    smart_mailbox_id: id,
    flag_color: flagColor,
    unread: one("1"),
    flagged: one("1"),
    has_attachment: one("1"),
    limit: positivePage(200),
    offset: nonNegOffset,
  });
  get("mail/threads/[A-Za-z0-9_:-]{1,128}");
  get("mail/messages/:id");
  get("mail/messages/:id/export\\.eml");
  add("POST", "mail/messages/:id/load-remote-images", {});
  add("POST", "mail/messages/:id/fetch-body", {});
  add("POST", "mail/messages/batch", { message_ids: list(id, 500), op: mailBatchOp }, ["message_ids", "op"]);
  add(
    "POST",
    "mail/messages/mark-all-read",
    {
      view: one(...MAIL_UNIFIED_VIEWS),
      account_id: id,
      folder_id: id,
      smart_mailbox_id: id,
      flag_color: flagColor,
    },
    [],
    true,
  );
  get("mail/attachments/:id");

  // Search & Contacts
  get("mail/search", { q: boundedStr(512), account_id: id, limit: positivePage(200) });
  get("mail/contacts", { q: boundedStr(256) });

  // Outbox & Drafts
  get("mail/outbox", { account_id: id, states: boundedStr(160) });
  add("POST", "mail/drafts", draftBody, ["account_id"]);
  get("mail/drafts/:id");
  add("PATCH", "mail/drafts/:id", draftBody, [], true);
  add("DELETE", "mail/drafts/:id");
  add("POST", "mail/drafts/:id/send", { scheduled_at: nullable(boundedStr(64)), skip_undo: bool });
  add("POST", "mail/outbox/:id/undo", {});
  add("POST", "mail/outbox/:id/reschedule", { scheduled_at: boundedStr(64) }, ["scheduled_at"]);
  add("POST", "mail/outbox/:id/retry", {});

  // Rules, Smart Mailboxes, VIPs, Signatures, Reminders, Blocked & Trusted Image Senders
  get("mail/rules");
  add(
    "POST",
    "mail/rules",
    {
      id: id,
      name: boundedStr(256),
      account_id: nullable(id),
      enabled: bool,
      sort_order: intRange(-10000, 10000),
      filter: (v) => isValidMailFilterGroup(v),
      actions: (v) => isValidMailRuleActions(v),
    },
    ["name", "filter", "actions"],
  );
  add("DELETE", "mail/rules/:id");

  get("mail/smart-mailboxes");
  add(
    "POST",
    "mail/smart-mailboxes",
    {
      id: id,
      name: boundedStr(256),
      icon: boundedStr(64),
      color: nullable(boundedStr(32)),
      sort_order: intRange(-10000, 10000),
      filter: (v) => isValidMailFilterGroup(v),
    },
    ["name", "filter"],
  );
  add("DELETE", "mail/smart-mailboxes/:id");

  get("mail/vips");
  add("POST", "mail/vips", { email: boundedStr(320), name: boundedStr(256) }, ["email"]);
  add("DELETE", "mail/vips/[0-9A-Za-z._%+@-]{1,256}");

  get("mail/signatures");
  add(
    "POST",
    "mail/signatures",
    {
      id: id,
      account_id: nullable(id),
      name: boundedStr(256),
      text_body: boundedStr(50_000),
      html_body: boundedStr(100_000),
      is_default: bool,
    },
    ["name"],
  );
  add("DELETE", "mail/signatures/:id");

  get("mail/reminders");
  add(
    "POST",
    "mail/reminders",
    {
      account_id: id,
      message_id: id,
      thread_id: boundedStr(128),
      subject: boundedStr(1000),
      from_label: boundedStr(320),
      remind_at: boundedStr(64),
    },
    ["account_id", "message_id", "thread_id", "remind_at"],
  );
  add(
    "PATCH",
    "mail/reminders/:id",
    {
      status: one("pending", "triggered", "done", "dismissed"),
      remind_at: boundedStr(64),
    },
    [],
    true,
  );

  get("mail/blocked-senders");
  add("POST", "mail/blocked-senders", { pattern: boundedStr(320), action: one("junk", "trash") }, ["pattern"]);
  add("DELETE", "mail/blocked-senders/:id");

  get("mail/trusted-image-senders");
  add("POST", "mail/trusted-image-senders", { pattern: boundedStr(320) }, ["pattern"]);
  add("DELETE", "mail/trusted-image-senders", { pattern: boundedStr(320) });

  // S/MIME Certificates
  get("mail/smime/certs");
  add(
    "POST",
    "mail/smime/certs",
    {
      kind: one("identity", "peer"),
      data_base64: (v) => typeof v === "string" && v.length > 0 && v.length <= MAIL_SMIME_BASE64_MAX && /^[A-Za-z0-9+/=]+$/.test(v),
      file_path: boundedStr(4096),
      passphrase: boundedStr(1024),
      email: boundedStr(320),
    },
    ["kind"],
  );
  add("PATCH", "mail/smime/certs/:id/trust", { trusted: bool }, ["trusted"], true);
  add("POST", "mail/smime/check-recipients", { emails: list(boundedStr(320), 200) }, ["emails"]);
  add("DELETE", "mail/smime/certs/:id");

  // Agent Grants (phone may inspect and tighten/revoke; desktop-only for widening/auto-send)
  get("mail/grants", { account_id: id });
  get("mail/accounts/:id/grants");
  const grantBody: Fields = {
    surface: one(...MAIL_GRANT_SURFACES),
    can_read: bool,
    can_compose: bool,
    can_organize: bool,
    can_manage: bool,
    scope_mode: one(...MAIL_GRANT_SCOPE_MODES),
    scope_ids: list(boundedStr(1024), 200),
    send_without_card: bool,
    send_allowlist: list(boundedStr(320), 200),
    send_hourly_limit: intRange(1, 200),
    allow_ungated_agents: bool,
  };
  add("PUT", "mail/accounts/:id/grants", grantBody, ["surface"]);
  add("PATCH", "mail/accounts/:id/grants", grantBody, ["surface"], true);

  // Content-Hashed Mail Action Requests (approve / reject from phone or desktop)
  get("mail/action-requests", { status: one(...MAIL_ACTION_REQUEST_STATUSES), account_id: id });
  add("POST", "mail/action-requests/:id/approve", { content_sha256: boundedStr(128) });
  add("POST", "mail/action-requests/:id/reject", {});

  // Import (.mbox / .eml from host path)
  add(
    "POST",
    "mail/import",
    {
      account_id: id,
      folder_id: boundedStr(128),
      format: one("eml", "mbox"),
      file_path: boundedStr(4096),
    },
    ["account_id", "format", "file_path"],
  );
}
