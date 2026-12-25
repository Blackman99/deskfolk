/**
 * Mail accounts, signatures, trusted image senders, and global mail preferences (ADR 0125).
 */
import {
  MAIL_AUTH_KINDS,
  MAIL_BOT_ACCESS_LEVELS,
  MAIL_NOTIFY_MODES,
  MAIL_OAUTH_GOOGLE_SECRET_KEYCHAIN_NAME,
  MAIL_TLS_MODES,
  mailAuthKeychainName,
  mailPresetById,
  normalizeMailAddress,
  type MailAccount,
  type MailAccountStatus,
  type MailAlias,
  type MailAuthKind,
  type MailBotAccessLevel,
  type MailGlobalPreferences,
  type MailNotifyMode,
  type MailSignature,
  type MailTlsMode,
} from "@real-bot/protocol";
import { HttpError } from "../errors";
import { isoNow, ulid } from "../ids";
import { jsonColumnOr, keyMutation, planKey, requireNonEmpty, type StoreContext } from "./shared";

type MailAccountRow = {
  id: string;
  label: string;
  email: string;
  provider_preset: string;
  auth_kind: MailAuthKind;
  imap_host: string;
  imap_port: number;
  imap_tls: MailTlsMode;
  imap_username: string;
  smtp_host: string;
  smtp_port: number;
  smtp_tls: MailTlsMode;
  smtp_username: string;
  aliases_json: string;
  sync_days: number;
  notify_mode: MailNotifyMode;
  use_system_proxy: number;
  server_auto_saves_sent: number;
  requires_imap_id: number;
  oauth_client_id: string | null;
  bot_access: MailBotAccessLevel;
  allowed_bot_ids_json: string;
  default_signature_id: string | null;
  default_smime_cert_id: string | null;
  status: MailAccountStatus;
  last_sync_at: string | null;
  last_error: string | null;
  enabled: number;
  revision: number;
  created_at: string;
  updated_at: string;
};

type SignatureRow = {
  id: string;
  account_id: string | null;
  name: string;
  text_body: string;
  html_body: string;
  is_default: number;
  created_at: string;
  updated_at: string;
};

type PreferencesRow = {
  undo_send_seconds: number;
  block_remote_images: number;
  default_sync_days: number;
  attachment_cache_mb: number;
  thread_sort: "newest_first" | "oldest_first";
  flag_names_json: string;
};

export type CreateMailAccountInput = {
  label?: string;
  email: string;
  provider_preset?: string;
  auth_kind?: MailAuthKind;
  imap?: { host?: string; port?: number; tls?: MailTlsMode; username?: string };
  smtp?: { host?: string; port?: number; tls?: MailTlsMode; username?: string };
  credential?: string;
  aliases?: MailAlias[];
  sync_days?: number;
  notify_mode?: MailNotifyMode;
  use_system_proxy?: boolean;
  server_auto_saves_sent?: boolean;
  requires_imap_id?: boolean;
  oauth_client_id?: string | null;
  bot_access?: MailBotAccessLevel;
  allowed_bot_ids?: string[];
  enabled?: boolean;
};

export type PatchMailAccountInput = Partial<CreateMailAccountInput> & {
  default_signature_id?: string | null;
  default_smime_cert_id?: string | null;
};

function toAccountCached(ctx: StoreContext, row: MailAccountRow): MailAccount {
  const keyName = mailAuthKeychainName(row.id);
  const cached = ctx.keys.peek(keyName);
  return {
    id: row.id,
    label: row.label,
    email: row.email,
    provider_preset: row.provider_preset,
    auth_kind: row.auth_kind,
    imap: {
      host: row.imap_host,
      port: row.imap_port,
      tls: row.imap_tls,
      username: row.imap_username,
    },
    smtp: {
      host: row.smtp_host,
      port: row.smtp_port,
      tls: row.smtp_tls,
      username: row.smtp_username,
    },
    aliases: jsonColumnOr<MailAlias[]>(row.aliases_json, []),
    sync_days: row.sync_days,
    notify_mode: row.notify_mode,
    use_system_proxy: row.use_system_proxy !== 0,
    server_auto_saves_sent: row.server_auto_saves_sent !== 0,
    requires_imap_id: row.requires_imap_id !== 0,
    oauth_client_id: row.oauth_client_id,
    bot_access: row.bot_access,
    allowed_bot_ids: jsonColumnOr<string[]>(row.allowed_bot_ids_json, []),
    default_signature_id: row.default_signature_id,
    default_smime_cert_id: row.default_smime_cert_id,
    has_credential: Boolean(cached && cached.length > 0),
    status: row.status,
    last_sync_at: row.last_sync_at,
    last_error: row.last_error,
    enabled: row.enabled !== 0,
    revision: row.revision,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function requireAccountRow(ctx: StoreContext, id: string): MailAccountRow {
  const row = ctx.db.query<MailAccountRow, [string]>("SELECT * FROM mail_accounts WHERE id = ?").get(id);
  if (!row) throw new HttpError(404, "not_found", `mail account ${id} not found`);
  return row;
}

function validateEnum<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    throw new HttpError(422, "invalid_args", `invalid ${field}`);
  }
  return value as T;
}

function validatePort(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 65535) {
    throw new HttpError(422, "invalid_args", `${field} must be a port between 1 and 65535`);
  }
  return value;
}

export function listMailAccounts(ctx: StoreContext): MailAccount[] {
  return ctx.db
    .query<MailAccountRow, []>("SELECT * FROM mail_accounts ORDER BY created_at ASC, id ASC")
    .all()
    .map((row) => toAccountCached(ctx, row));
}

export async function listMailAccountsHydrated(ctx: StoreContext): Promise<MailAccount[]> {
  const rows = ctx.db.query<MailAccountRow, []>("SELECT * FROM mail_accounts ORDER BY created_at ASC, id ASC").all();
  const out: MailAccount[] = [];
  for (const row of rows) {
    const secret = await ctx.keys.read(mailAuthKeychainName(row.id));
    out.push({ ...toAccountCached(ctx, row), has_credential: Boolean(secret && secret.length > 0) });
  }
  return out;
}

export function getMailAccount(ctx: StoreContext, id: string): MailAccount {
  return toAccountCached(ctx, requireAccountRow(ctx, id));
}

export async function getMailAccountCredential(ctx: StoreContext, id: string): Promise<string | null> {
  requireAccountRow(ctx, id);
  return ctx.keys.read(mailAuthKeychainName(id));
}

export function createMailAccountSync(ctx: StoreContext, input: CreateMailAccountInput): MailAccount {
  const email = normalizeMailAddress(requireNonEmpty("email", input.email));
  if (!email.includes("@")) throw new HttpError(422, "invalid_args", "valid email address is required");
  const preset = input.provider_preset ? mailPresetById(input.provider_preset) : null;
  const presetId = preset?.id ?? "custom";
  const authKind = input.auth_kind ? validateEnum(input.auth_kind, MAIL_AUTH_KINDS, "auth_kind") : (preset?.defaultAuthKind ?? "password");
  const imapHost = requireNonEmpty("imap.host", input.imap?.host ?? preset?.imap.host ?? "");
  const imapPort = validatePort(input.imap?.port ?? preset?.imap.port ?? 993, "imap.port");
  const imapTls = validateEnum(input.imap?.tls ?? preset?.imap.tls ?? "tls", MAIL_TLS_MODES, "imap.tls");
  const imapUsername = (input.imap?.username ?? email).trim() || email;
  const smtpHost = requireNonEmpty("smtp.host", input.smtp?.host ?? preset?.smtp.host ?? "");
  const smtpPort = validatePort(input.smtp?.port ?? preset?.smtp.port ?? 465, "smtp.port");
  const smtpTls = validateEnum(input.smtp?.tls ?? preset?.smtp.tls ?? "tls", MAIL_TLS_MODES, "smtp.tls");
  const smtpUsername = (input.smtp?.username ?? email).trim() || email;
  const label = (input.label ?? email).trim() || email;
  const syncDays = typeof input.sync_days === "number" && Number.isInteger(input.sync_days) && input.sync_days >= 0 ? input.sync_days : 90;
  const notifyMode = input.notify_mode ? validateEnum(input.notify_mode, MAIL_NOTIFY_MODES, "notify_mode") : "vip";
  const botAccess = input.bot_access ? validateEnum(input.bot_access, MAIL_BOT_ACCESS_LEVELS, "bot_access") : "none";
  const allowedBotIds = Array.isArray(input.allowed_bot_ids) ? input.allowed_bot_ids.filter((id) => typeof id === "string") : [];
  const aliases = Array.isArray(input.aliases) ? input.aliases : [];
  const now = isoNow();
  const id = ulid();
  const hasCred = typeof input.credential === "string" && input.credential.length > 0;
  const status: MailAccountStatus = hasCred ? "paused" : "auth_required";

  ctx.db.run(
    `INSERT INTO mail_accounts (
      id, label, email, provider_preset, auth_kind,
      imap_host, imap_port, imap_tls, imap_username,
      smtp_host, smtp_port, smtp_tls, smtp_username,
      aliases_json, sync_days, notify_mode, use_system_proxy,
      server_auto_saves_sent, requires_imap_id, oauth_client_id,
      bot_access, allowed_bot_ids_json, default_signature_id, default_smime_cert_id,
      status, last_sync_at, last_error, enabled, revision, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, NULL, ?, 1, ?, ?)`,
    [
      id,
      label,
      email,
      presetId,
      authKind,
      imapHost,
      imapPort,
      imapTls,
      imapUsername,
      smtpHost,
      smtpPort,
      smtpTls,
      smtpUsername,
      JSON.stringify(aliases),
      syncDays,
      notifyMode,
      input.use_system_proxy === false ? 0 : 1,
      (input.server_auto_saves_sent ?? preset?.serverAutoSavesSent ?? false) ? 1 : 0,
      (input.requires_imap_id ?? preset?.requiresImapId ?? false) ? 1 : 0,
      input.oauth_client_id?.trim() || null,
      botAccess,
      JSON.stringify(allowedBotIds),
      status,
      input.enabled === false ? 0 : 1,
      now,
      now,
    ],
  );
  if (hasCred) {
    planKey(ctx, mailAuthKeychainName(id), input.credential!);
  }
  return { ...getMailAccount(ctx, id), has_credential: hasCred };
}

export async function createMailAccount(ctx: StoreContext, input: CreateMailAccountInput): Promise<MailAccount> {
  return keyMutation(ctx, () => createMailAccountSync(ctx, input));
}

export function patchMailAccountSync(ctx: StoreContext, id: string, patch: PatchMailAccountInput): MailAccount {
  const row = requireAccountRow(ctx, id);
  const label = patch.label !== undefined ? requireNonEmpty("label", patch.label) : row.label;
  const email = patch.email !== undefined ? normalizeMailAddress(requireNonEmpty("email", patch.email)) : row.email;
  const authKind = patch.auth_kind !== undefined ? validateEnum(patch.auth_kind, MAIL_AUTH_KINDS, "auth_kind") : row.auth_kind;
  const imapHost = patch.imap?.host !== undefined ? requireNonEmpty("imap.host", patch.imap.host) : row.imap_host;
  const imapPort = patch.imap?.port !== undefined ? validatePort(patch.imap.port, "imap.port") : row.imap_port;
  const imapTls = patch.imap?.tls !== undefined ? validateEnum(patch.imap.tls, MAIL_TLS_MODES, "imap.tls") : row.imap_tls;
  const imapUsername = patch.imap?.username !== undefined ? requireNonEmpty("imap.username", patch.imap.username) : row.imap_username;
  const smtpHost = patch.smtp?.host !== undefined ? requireNonEmpty("smtp.host", patch.smtp.host) : row.smtp_host;
  const smtpPort = patch.smtp?.port !== undefined ? validatePort(patch.smtp.port, "smtp.port") : row.smtp_port;
  const smtpTls = patch.smtp?.tls !== undefined ? validateEnum(patch.smtp.tls, MAIL_TLS_MODES, "smtp.tls") : row.smtp_tls;
  const smtpUsername = patch.smtp?.username !== undefined ? requireNonEmpty("smtp.username", patch.smtp.username) : row.smtp_username;
  const syncDays = patch.sync_days !== undefined ? Math.max(0, Math.floor(patch.sync_days)) : row.sync_days;
  const notifyMode = patch.notify_mode !== undefined ? validateEnum(patch.notify_mode, MAIL_NOTIFY_MODES, "notify_mode") : row.notify_mode;
  const botAccess = patch.bot_access !== undefined ? validateEnum(patch.bot_access, MAIL_BOT_ACCESS_LEVELS, "bot_access") : row.bot_access;
  const aliasesJson = patch.aliases !== undefined ? JSON.stringify(patch.aliases) : row.aliases_json;
  const allowedBotIdsJson = patch.allowed_bot_ids !== undefined ? JSON.stringify(patch.allowed_bot_ids) : row.allowed_bot_ids_json;
  const useProxy = patch.use_system_proxy !== undefined ? (patch.use_system_proxy ? 1 : 0) : row.use_system_proxy;
  const autoSaveSent = patch.server_auto_saves_sent !== undefined ? (patch.server_auto_saves_sent ? 1 : 0) : row.server_auto_saves_sent;
  const reqImapId = patch.requires_imap_id !== undefined ? (patch.requires_imap_id ? 1 : 0) : row.requires_imap_id;
  const oauthClientId = patch.oauth_client_id !== undefined ? (patch.oauth_client_id?.trim() || null) : row.oauth_client_id;
  const defaultSig = patch.default_signature_id !== undefined ? patch.default_signature_id : row.default_signature_id;
  const defaultSmime = patch.default_smime_cert_id !== undefined ? patch.default_smime_cert_id : row.default_smime_cert_id;
  const enabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : row.enabled;
  const now = isoNow();

  ctx.db.run(
    `UPDATE mail_accounts SET
      label = ?, email = ?, auth_kind = ?,
      imap_host = ?, imap_port = ?, imap_tls = ?, imap_username = ?,
      smtp_host = ?, smtp_port = ?, smtp_tls = ?, smtp_username = ?,
      aliases_json = ?, sync_days = ?, notify_mode = ?, use_system_proxy = ?,
      server_auto_saves_sent = ?, requires_imap_id = ?, oauth_client_id = ?,
      bot_access = ?, allowed_bot_ids_json = ?,
      default_signature_id = ?, default_smime_cert_id = ?,
      enabled = ?, revision = revision + 1, updated_at = ?
     WHERE id = ?`,
    [
      label, email, authKind,
      imapHost, imapPort, imapTls, imapUsername,
      smtpHost, smtpPort, smtpTls, smtpUsername,
      aliasesJson, syncDays, notifyMode, useProxy,
      autoSaveSent, reqImapId, oauthClientId,
      botAccess, allowedBotIdsJson,
      defaultSig, defaultSmime,
      enabled, now, id,
    ],
  );
  if (patch.credential !== undefined) {
    planKey(ctx, mailAuthKeychainName(id), patch.credential);
    if (patch.credential.length > 0 && row.status === "auth_required") {
      ctx.db.run("UPDATE mail_accounts SET status = 'paused', last_error = NULL WHERE id = ?", [id]);
    }
  }
  const updated = getMailAccount(ctx, id);
  if (patch.credential !== undefined) {
    return { ...updated, has_credential: patch.credential.length > 0 };
  }
  return updated;
}

export async function patchMailAccount(ctx: StoreContext, id: string, patch: PatchMailAccountInput): Promise<MailAccount> {
  return keyMutation(ctx, () => patchMailAccountSync(ctx, id, patch));
}

export function setMailAccountSyncState(
  ctx: StoreContext,
  id: string,
  state: { status: MailAccountStatus; last_sync_at?: string | null; last_error?: string | null },
): MailAccount | null {
  const row = ctx.db.query<MailAccountRow, [string]>("SELECT * FROM mail_accounts WHERE id = ?").get(id);
  if (!row) return null;
  const nextSyncAt = state.last_sync_at !== undefined ? state.last_sync_at : row.last_sync_at;
  const nextError = state.last_error !== undefined ? state.last_error : row.last_error;
  ctx.db.run(
    "UPDATE mail_accounts SET status = ?, last_sync_at = ?, last_error = ?, updated_at = ? WHERE id = ?",
    [state.status, nextSyncAt, nextError, isoNow(), id],
  );
  return getMailAccount(ctx, id);
}

export function deleteMailAccountSync(ctx: StoreContext, id: string): void {
  requireAccountRow(ctx, id);
  ctx.db.run("DELETE FROM mail_accounts WHERE id = ?", [id]);
  planKey(ctx, mailAuthKeychainName(id), "");
}

export async function deleteMailAccount(ctx: StoreContext, id: string): Promise<void> {
  await keyMutation(ctx, () => {
    deleteMailAccountSync(ctx, id);
  });
}

// Signatures ------------------------------------------------------------------------------

function toSignature(row: SignatureRow): MailSignature {
  return {
    id: row.id,
    account_id: row.account_id,
    name: row.name,
    text_body: row.text_body,
    html_body: row.html_body,
    is_default: row.is_default !== 0,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function listMailSignatures(ctx: StoreContext): MailSignature[] {
  return ctx.db
    .query<SignatureRow, []>("SELECT * FROM mail_signatures ORDER BY is_default DESC, created_at ASC")
    .all()
    .map(toSignature);
}

export function upsertMailSignature(
  ctx: StoreContext,
  input: { id?: string; account_id?: string | null; name: string; text_body: string; html_body: string; is_default?: boolean },
): MailSignature {
  const name = requireNonEmpty("name", input.name);
  const now = isoNow();
  const id = input.id && input.id.length > 0 ? input.id : ulid();
  const accountId = input.account_id ?? null;
  const isDefault = input.is_default ? 1 : 0;
  if (isDefault) {
    if (accountId) ctx.db.run("UPDATE mail_signatures SET is_default = 0 WHERE account_id = ?", [accountId]);
    else ctx.db.run("UPDATE mail_signatures SET is_default = 0 WHERE account_id IS NULL");
  }
  const existing = ctx.db.query<SignatureRow, [string]>("SELECT * FROM mail_signatures WHERE id = ?").get(id);
  if (existing) {
    ctx.db.run(
      "UPDATE mail_signatures SET account_id = ?, name = ?, text_body = ?, html_body = ?, is_default = ?, updated_at = ? WHERE id = ?",
      [accountId, name, input.text_body ?? "", input.html_body ?? "", isDefault, now, id],
    );
  } else {
    ctx.db.run(
      "INSERT INTO mail_signatures (id, account_id, name, text_body, html_body, is_default, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [id, accountId, name, input.text_body ?? "", input.html_body ?? "", isDefault, now, now],
    );
  }
  return toSignature(ctx.db.query<SignatureRow, [string]>("SELECT * FROM mail_signatures WHERE id = ?").get(id)!);
}

export function deleteMailSignature(ctx: StoreContext, id: string): void {
  const res = ctx.db.run("DELETE FROM mail_signatures WHERE id = ?", [id]);
  if (res.changes === 0) throw new HttpError(404, "not_found", `signature ${id} not found`);
}

// Trusted Remote Image Senders ------------------------------------------------------------

export function listTrustedMailImageSenders(ctx: StoreContext): string[] {
  return ctx.db
    .query<{ pattern: string }, []>("SELECT pattern FROM mail_trusted_image_senders ORDER BY pattern ASC")
    .all()
    .map((r) => r.pattern);
}

export function addTrustedMailImageSender(ctx: StoreContext, pattern: string): void {
  const clean = normalizeMailAddress(requireNonEmpty("pattern", pattern));
  ctx.db.run("INSERT OR IGNORE INTO mail_trusted_image_senders (pattern, created_at) VALUES (?, ?)", [clean, isoNow()]);
}

export function removeTrustedMailImageSender(ctx: StoreContext, pattern: string): void {
  ctx.db.run("DELETE FROM mail_trusted_image_senders WHERE pattern = ?", [normalizeMailAddress(pattern)]);
}

// Global Mail Preferences -----------------------------------------------------------------

const DEFAULT_PREFERENCES: MailGlobalPreferences = {
  undo_send_seconds: 10,
  block_remote_images: true,
  default_sync_days: 90,
  attachment_cache_mb: 1024,
  thread_sort: "newest_first",
  flag_names: {},
};

export function getMailPreferences(ctx: StoreContext): MailGlobalPreferences {
  const row = ctx.db.query<PreferencesRow, []>("SELECT * FROM mail_preferences WHERE id = 1").get();
  if (!row) return { ...DEFAULT_PREFERENCES };
  return {
    undo_send_seconds: row.undo_send_seconds,
    block_remote_images: row.block_remote_images !== 0,
    default_sync_days: row.default_sync_days,
    attachment_cache_mb: row.attachment_cache_mb,
    thread_sort: row.thread_sort,
    flag_names: jsonColumnOr(row.flag_names_json, {}),
  };
}

export function patchMailPreferences(ctx: StoreContext, patch: Partial<MailGlobalPreferences>): MailGlobalPreferences {
  const current = getMailPreferences(ctx);
  const next: MailGlobalPreferences = {
    undo_send_seconds:
      patch.undo_send_seconds !== undefined
        ? Math.max(0, Math.min(60, Math.floor(patch.undo_send_seconds)))
        : current.undo_send_seconds,
    block_remote_images: patch.block_remote_images ?? current.block_remote_images,
    default_sync_days:
      patch.default_sync_days !== undefined
        ? Math.max(0, Math.floor(patch.default_sync_days))
        : current.default_sync_days,
    attachment_cache_mb:
      patch.attachment_cache_mb !== undefined
        ? Math.max(64, Math.min(20480, Math.floor(patch.attachment_cache_mb)))
        : current.attachment_cache_mb,
    thread_sort: patch.thread_sort === "oldest_first" ? "oldest_first" : patch.thread_sort === "newest_first" ? "newest_first" : current.thread_sort,
    flag_names: patch.flag_names ?? current.flag_names,
  };
  ctx.db.run(
    `INSERT INTO mail_preferences (id, undo_send_seconds, block_remote_images, default_sync_days, attachment_cache_mb, thread_sort, flag_names_json, updated_at)
     VALUES (1, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       undo_send_seconds = excluded.undo_send_seconds,
       block_remote_images = excluded.block_remote_images,
       default_sync_days = excluded.default_sync_days,
       attachment_cache_mb = excluded.attachment_cache_mb,
       thread_sort = excluded.thread_sort,
       flag_names_json = excluded.flag_names_json,
       updated_at = excluded.updated_at`,
    [
      next.undo_send_seconds,
      next.block_remote_images ? 1 : 0,
      next.default_sync_days,
      next.attachment_cache_mb,
      next.thread_sort,
      JSON.stringify(next.flag_names),
      isoNow(),
    ],
  );
  return next;
}

// Saved Google OAuth App Credentials (client_id in DB, client_secret in Keychain) ---------

export type SavedGoogleOAuthApp = {
  client_id: string | null;
  has_client_secret: boolean;
};

export function getSavedGoogleOAuthApp(ctx: StoreContext): SavedGoogleOAuthApp {
  const row = ctx.db
    .query<{ google_oauth_client_id: string | null }, []>(
      "SELECT google_oauth_client_id FROM mail_preferences WHERE id = 1",
    )
    .get();
  const planned = ctx.keyPlan?.find((op) => op.name === MAIL_OAUTH_GOOGLE_SECRET_KEYCHAIN_NAME);
  const hasSecret = planned
    ? planned.value.length > 0
    : Boolean(ctx.keys.peek(MAIL_OAUTH_GOOGLE_SECRET_KEYCHAIN_NAME));
  const clientId = row?.google_oauth_client_id?.trim() || null;
  return {
    client_id: clientId,
    has_client_secret: hasSecret,
  };
}

export async function getSavedGoogleOAuthAppHydrated(ctx: StoreContext): Promise<SavedGoogleOAuthApp> {
  await ctx.keys.read(MAIL_OAUTH_GOOGLE_SECRET_KEYCHAIN_NAME);
  return getSavedGoogleOAuthApp(ctx);
}

export async function getSavedGoogleOAuthSecret(ctx: StoreContext): Promise<string | null> {
  const value = await ctx.keys.read(MAIL_OAUTH_GOOGLE_SECRET_KEYCHAIN_NAME);
  return value && value.length > 0 ? value : null;
}

export function setSavedGoogleOAuthAppSync(
  ctx: StoreContext,
  input: { client_id?: string | null; client_secret?: string | null },
): SavedGoogleOAuthApp {
  const current = getSavedGoogleOAuthApp(ctx);
  const nextClientId =
    input.client_id !== undefined ? (input.client_id?.trim() || null) : current.client_id;
  const clearing = nextClientId === null;
  const prefs = getMailPreferences(ctx);
  ctx.db.run(
    `INSERT INTO mail_preferences (id, undo_send_seconds, block_remote_images, default_sync_days, attachment_cache_mb, thread_sort, flag_names_json, google_oauth_client_id, updated_at)
     VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       google_oauth_client_id = excluded.google_oauth_client_id,
       updated_at = excluded.updated_at`,
    [
      prefs.undo_send_seconds,
      prefs.block_remote_images ? 1 : 0,
      prefs.default_sync_days,
      prefs.attachment_cache_mb,
      prefs.thread_sort,
      JSON.stringify(prefs.flag_names),
      nextClientId,
      isoNow(),
    ],
  );
  if (clearing) {
    planKey(ctx, MAIL_OAUTH_GOOGLE_SECRET_KEYCHAIN_NAME, "");
  } else if (input.client_secret !== undefined) {
    planKey(ctx, MAIL_OAUTH_GOOGLE_SECRET_KEYCHAIN_NAME, input.client_secret?.trim() ?? "");
  }
  return getSavedGoogleOAuthApp(ctx);
}

export async function setSavedGoogleOAuthApp(
  ctx: StoreContext,
  input: { client_id?: string | null; client_secret?: string | null },
): Promise<SavedGoogleOAuthApp> {
  return keyMutation(ctx, () => setSavedGoogleOAuthAppSync(ctx, input));
}
