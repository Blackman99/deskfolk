/**
 * Durable main-DB tables for the integrated mail client (ADR 0125).
 * Only configuration, rules, smart mailboxes, VIPs, signatures, S/MIME cert metadata,
 * reminders, outbox/drafts/scheduled sends, and pending remote write operations live here.
 * Synced headers, bodies, attachments metadata, and FTS5 index live in `<dataDir>/mail.sqlite`.
 */
import type { Database } from "bun:sqlite";

export function migrateMail(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mail_accounts (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      email TEXT NOT NULL,
      provider_preset TEXT NOT NULL DEFAULT 'custom',
      auth_kind TEXT NOT NULL DEFAULT 'password' CHECK (auth_kind IN ('password', 'oauth_google', 'oauth_microsoft')),
      imap_host TEXT NOT NULL,
      imap_port INTEGER NOT NULL DEFAULT 993,
      imap_tls TEXT NOT NULL DEFAULT 'tls' CHECK (imap_tls IN ('tls', 'starttls', 'none')),
      imap_username TEXT NOT NULL,
      smtp_host TEXT NOT NULL,
      smtp_port INTEGER NOT NULL DEFAULT 465,
      smtp_tls TEXT NOT NULL DEFAULT 'tls' CHECK (smtp_tls IN ('tls', 'starttls', 'none')),
      smtp_username TEXT NOT NULL,
      aliases_json TEXT NOT NULL DEFAULT '[]',
      sync_days INTEGER NOT NULL DEFAULT 90,
      notify_mode TEXT NOT NULL DEFAULT 'vip' CHECK (notify_mode IN ('off', 'vip', 'all')),
      use_system_proxy INTEGER NOT NULL DEFAULT 1,
      server_auto_saves_sent INTEGER NOT NULL DEFAULT 0,
      requires_imap_id INTEGER NOT NULL DEFAULT 0,
      oauth_client_id TEXT,
      bot_access TEXT NOT NULL DEFAULT 'none' CHECK (bot_access IN ('none', 'read', 'draft')),
      allowed_bot_ids_json TEXT NOT NULL DEFAULT '[]',
      default_signature_id TEXT,
      default_smime_cert_id TEXT,
      status TEXT NOT NULL DEFAULT 'paused' CHECK (status IN ('connected', 'syncing', 'auth_required', 'error', 'paused')),
      last_sync_at TEXT,
      last_error TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mail_accounts_email ON mail_accounts (email);

    CREATE TABLE IF NOT EXISTS mail_signatures (
      id TEXT PRIMARY KEY,
      account_id TEXT REFERENCES mail_accounts(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      text_body TEXT NOT NULL DEFAULT '',
      html_body TEXT NOT NULL DEFAULT '',
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mail_vips (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mail_smart_mailboxes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      icon TEXT NOT NULL DEFAULT 'inbox',
      color TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      filter_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mail_rules (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      account_id TEXT REFERENCES mail_accounts(id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      filter_json TEXT NOT NULL,
      actions_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mail_rules_order ON mail_rules (sort_order, created_at);

    CREATE TABLE IF NOT EXISTS mail_reminders (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES mail_accounts(id) ON DELETE CASCADE,
      message_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT '',
      from_label TEXT NOT NULL DEFAULT '',
      remind_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'triggered', 'done', 'dismissed')),
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mail_reminders_due ON mail_reminders (status, remind_at);

    CREATE TABLE IF NOT EXISTS mail_blocked_senders (
      id TEXT PRIMARY KEY,
      pattern TEXT NOT NULL UNIQUE,
      action TEXT NOT NULL DEFAULT 'junk' CHECK (action IN ('junk', 'trash')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mail_outbox (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES mail_accounts(id) ON DELETE CASCADE,
      from_address TEXT NOT NULL,
      from_name TEXT NOT NULL DEFAULT '',
      to_json TEXT NOT NULL DEFAULT '[]',
      cc_json TEXT NOT NULL DEFAULT '[]',
      bcc_json TEXT NOT NULL DEFAULT '[]',
      subject TEXT NOT NULL DEFAULT '',
      text_body TEXT NOT NULL DEFAULT '',
      html_body TEXT,
      in_reply_to TEXT,
      references_json TEXT NOT NULL DEFAULT '[]',
      reply_mode TEXT NOT NULL DEFAULT 'new' CHECK (reply_mode IN ('new', 'reply', 'reply_all', 'forward')),
      source_message_id TEXT,
      attachments_json TEXT NOT NULL DEFAULT '[]',
      smime_sign INTEGER NOT NULL DEFAULT 0,
      smime_encrypt INTEGER NOT NULL DEFAULT 0,
      smime_cert_id TEXT,
      message_id_header TEXT NOT NULL,
      remote_draft_uid INTEGER,
      state TEXT NOT NULL DEFAULT 'draft' CHECK (state IN (
        'draft', 'undo_wait', 'scheduled', 'queued', 'sending',
        'ambiguous_verify', 'sent', 'failed_retryable', 'failed_permanent'
      )),
      undo_until TEXT,
      scheduled_at TEXT,
      next_retry_at TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_by_bot_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mail_outbox_state ON mail_outbox (state, scheduled_at, undo_until, next_retry_at);

    CREATE TABLE IF NOT EXISTS mail_pending_ops (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES mail_accounts(id) ON DELETE CASCADE,
      source_folder_path TEXT,
      uid_validity INTEGER,
      uids_json TEXT NOT NULL DEFAULT '[]',
      message_ids_json TEXT NOT NULL,
      op_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'failed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      next_retry_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mail_pending_ops_account ON mail_pending_ops (account_id, status, created_at);

    CREATE TABLE IF NOT EXISTS mail_smime_certs (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('identity', 'peer')),
      email TEXT NOT NULL,
      subject TEXT NOT NULL,
      issuer TEXT NOT NULL,
      fingerprint TEXT NOT NULL UNIQUE,
      pem_cert TEXT NOT NULL,
      p12_relpath TEXT,
      not_before TEXT NOT NULL,
      not_after TEXT NOT NULL,
      has_private_key INTEGER NOT NULL DEFAULT 0,
      trusted INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mail_smime_email ON mail_smime_certs (email, kind);

    CREATE TABLE IF NOT EXISTS mail_trusted_image_senders (
      pattern TEXT PRIMARY KEY,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mail_preferences (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      undo_send_seconds INTEGER NOT NULL DEFAULT 10,
      block_remote_images INTEGER NOT NULL DEFAULT 1,
      default_sync_days INTEGER NOT NULL DEFAULT 90,
      attachment_cache_mb INTEGER NOT NULL DEFAULT 1024,
      thread_sort TEXT NOT NULL DEFAULT 'newest_first' CHECK (thread_sort IN ('newest_first', 'oldest_first')),
      flag_names_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mail_agent_grants (
      account_id TEXT NOT NULL REFERENCES mail_accounts(id) ON DELETE CASCADE,
      surface TEXT NOT NULL,
      can_read INTEGER NOT NULL DEFAULT 0,
      can_compose INTEGER NOT NULL DEFAULT 0,
      can_organize INTEGER NOT NULL DEFAULT 0,
      can_manage INTEGER NOT NULL DEFAULT 0,
      scope_mode TEXT NOT NULL DEFAULT 'selected',
      scope_json TEXT NOT NULL DEFAULT '[]',
      send_without_card INTEGER NOT NULL DEFAULT 0,
      send_allowlist_json TEXT NOT NULL DEFAULT '[]',
      send_hourly_limit INTEGER NOT NULL DEFAULT 10,
      allow_ungated_agents INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (account_id, surface)
    );

    CREATE TABLE IF NOT EXISTS mail_action_requests (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES mail_accounts(id) ON DELETE CASCADE,
      action_kind TEXT NOT NULL,
      draft_id TEXT,
      payload_json TEXT NOT NULL,
      content_sha256 TEXT NOT NULL,
      source_surface TEXT NOT NULL,
      source_session_id TEXT NOT NULL,
      source_actor_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      summary TEXT NOT NULL,
      created_at TEXT NOT NULL,
      decided_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_mail_action_requests_status ON mail_action_requests (status, created_at);
    CREATE INDEX IF NOT EXISTS idx_mail_action_requests_draft ON mail_action_requests (draft_id, status);

    CREATE TABLE IF NOT EXISTS mail_agent_send_log (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES mail_accounts(id) ON DELETE CASCADE,
      surface TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      draft_id TEXT,
      recipient_count INTEGER NOT NULL DEFAULT 1,
      sent_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mail_agent_send_log_rate ON mail_agent_send_log (account_id, sent_at);

    CREATE TABLE IF NOT EXISTS mail_taints (
      scope TEXT NOT NULL,
      id TEXT NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (scope, id)
    );
  `);

  // Safe additive column migrations for any DB created with the initial schema.
  ensureColumn(db, "mail_outbox", "next_retry_at", "TEXT");
  ensureColumn(db, "mail_pending_ops", "source_folder_path", "TEXT");
  ensureColumn(db, "mail_pending_ops", "uid_validity", "INTEGER");
  ensureColumn(db, "mail_pending_ops", "uids_json", "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, "mail_pending_ops", "next_retry_at", "TEXT");
  ensureColumn(db, "mail_preferences", "google_oauth_client_id", "TEXT");

  // Which agent wrote a draft: a draft of yours is not an agent's to change, throw away or send by itself.
  ensureColumn(db, "mail_outbox", "drafted_by", "TEXT");

  // One-time idempotent backfill from legacy `mail_accounts.bot_access` into `mail_agent_grants` (ADR 0126).
  // Never widens permissions: 'read' -> can_read=1; 'draft' -> can_read=1, can_compose=1.
  db.exec(`
    INSERT OR IGNORE INTO mail_agent_grants (
      account_id, surface, can_read, can_compose, can_organize, can_manage,
      scope_mode, scope_json, send_without_card, send_allowlist_json,
      send_hourly_limit, allow_ungated_agents, updated_at
    )
    SELECT
      id,
      'bot',
      CASE WHEN bot_access IN ('read', 'draft') THEN 1 ELSE 0 END,
      CASE WHEN bot_access = 'draft' THEN 1 ELSE 0 END,
      0,
      0,
      CASE WHEN allowed_bot_ids_json = '[]' AND bot_access != 'none' THEN 'all' ELSE 'selected' END,
      allowed_bot_ids_json,
      0,
      '[]',
      10,
      0,
      updated_at
    FROM mail_accounts
    WHERE bot_access != 'none';
  `);
}

function ensureColumn(db: Database, table: string, column: string, defSql: string): void {
  const cols = db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${defSql}`);
  }
}
