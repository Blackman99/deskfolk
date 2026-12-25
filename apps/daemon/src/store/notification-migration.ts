/** Schema catch-up for notifications: the tables, columns and first rows older databases lack. */
import type { Database } from "bun:sqlite";
import { ulid } from "../ids";

function backfillInitialNotifications(db: Database): void {
  const pendingApprovals = db.query<{
    id: string;
    turn_id: string;
    message_id: string | null;
    created_at: string;
    session_id: string;
  }, []>(`
    SELECT a.id, a.turn_id, a.message_id, a.created_at, t.session_id
    FROM approvals a
    JOIN turns t ON t.id = a.turn_id
    WHERE a.status = 'pending'
  `).all();

  for (const app of pendingApprovals) {
    const semKey = `approval:${app.id}`;
    const exists = db.query("SELECT 1 FROM notifications WHERE semantic_key = ?").get(semKey);
    if (!exists) {
      db.run("UPDATE notification_counters SET val = val + 1 WHERE name = 'ordinal'");
      const ord = db.query<{ val: number }, []>("SELECT val FROM notification_counters WHERE name = 'ordinal'").get()!.val;
      db.run(`
        INSERT INTO notifications (
          id, ordinal, semantic_key, kind, session_id, message_id, turn_id, approval_id, created_at, action_state, revision
        ) VALUES (?, ?, ?, 'approval', ?, ?, ?, ?, ?, 'open', 1)
      `, [ulid(), ord, semKey, app.session_id, app.message_id, app.turn_id, app.id, app.created_at]);
    }
  }
}

export function migrateNotifications(db: Database): void {
  const tables = db
    .query<{ name: string }, []>(`SELECT name FROM sqlite_master WHERE type = 'table'`)
    .all()
    .map((row) => row.name);

  if (!tables.includes("notification_counters")) {
    db.run(`
      CREATE TABLE IF NOT EXISTS notification_counters (
        name TEXT PRIMARY KEY,
        val INTEGER NOT NULL
      )
    `);
  }
  db.run(`INSERT OR IGNORE INTO notification_counters (name, val) VALUES ('ordinal', 0), ('message_seq', 0), ('cleanup_revision', 1)`);

  const messageCols = db
    .query<{ name: string }, []>(`PRAGMA table_info(messages)`)
    .all()
    .map((row) => row.name);
  if (!messageCols.includes("message_seq")) {
    db.run(`ALTER TABLE messages ADD COLUMN message_seq INTEGER NOT NULL DEFAULT 0`);
  }
  // Empty once every line has a number, so the check below reads an empty index instead of all of
  // `messages` on every open (a line waits in it only between its insert and its own trigger).
  db.run(`CREATE INDEX IF NOT EXISTS messages_unsequenced ON messages (created_at, id) WHERE message_seq = 0`);
  const unsequenced = db
    .query<{ id: string }, []>(`SELECT id FROM messages WHERE message_seq = 0 ORDER BY created_at ASC, id ASC`)
    .all();
  if (unsequenced.length > 0) {
    const currentMax = db.query<{ max_seq: number | null }, []>(`SELECT MAX(message_seq) as max_seq FROM messages`).get()?.max_seq ?? 0;
    let seq = currentMax;
    db.transaction(() => {
      for (const row of unsequenced) {
        seq += 1;
        db.run(`UPDATE messages SET message_seq = ? WHERE id = ?`, [seq, row.id]);
      }
      db.run(`UPDATE notification_counters SET val = MAX(val, ?) WHERE name = 'message_seq'`, [seq]);
    })();
  }
  db.run(`CREATE INDEX IF NOT EXISTS messages_session_seq ON messages (session_id, message_seq)`);
  db.run(`
    CREATE TRIGGER IF NOT EXISTS messages_assign_seq AFTER INSERT ON messages
    WHEN NEW.message_seq IS NULL OR NEW.message_seq = 0
    BEGIN
      UPDATE notification_counters SET val = val + 1 WHERE name = 'message_seq';
      UPDATE messages SET message_seq = (SELECT val FROM notification_counters WHERE name = 'message_seq')
        WHERE id = NEW.id;
    END
  `);

  const sessionCols = db
    .query<{ name: string }, []>(`PRAGMA table_info(sessions)`)
    .all()
    .map((row) => row.name);
  if (!sessionCols.includes("read_through_seq")) {
    db.run(`ALTER TABLE sessions ADD COLUMN read_through_seq INTEGER NOT NULL DEFAULT 0`);
    db.run(`
      UPDATE sessions
      SET read_through_seq = COALESCE(
        (SELECT MAX(message_seq) FROM messages WHERE messages.session_id = sessions.id AND messages.created_at <= sessions.last_read_at),
        0
      )
      WHERE last_read_at IS NOT NULL
    `);
  }

  const turnCols = db
    .query<{ name: string }, []>(`PRAGMA table_info(turns)`)
    .all()
    .map((row) => row.name);
  if (!turnCols.includes("pending_ask_id")) {
    db.run(`ALTER TABLE turns ADD COLUMN pending_ask_id TEXT REFERENCES messages (id) ON DELETE SET NULL`);
  }
  if (!turnCols.includes("routine_id")) {
    db.run(`ALTER TABLE turns ADD COLUMN routine_id TEXT REFERENCES routines (id) ON DELETE SET NULL`);
  }
  if (!turnCols.includes("routine_due_at")) {
    db.run(`ALTER TABLE turns ADD COLUMN routine_due_at TEXT`);
  }

  const pushCols = db
    .query<{ name: string }, []>(`PRAGMA table_info(remote_push_subs)`)
    .all()
    .map((row) => row.name);
  if (!pushCols.includes("generation")) {
    db.run(`ALTER TABLE remote_push_subs ADD COLUMN generation INTEGER NOT NULL DEFAULT 1`);
  }
  if (!pushCols.includes("vapid_fingerprint")) {
    db.run(`ALTER TABLE remote_push_subs ADD COLUMN vapid_fingerprint TEXT`);
  }
  if (!pushCols.includes("last_diagnostics")) {
    db.run(`ALTER TABLE remote_push_subs ADD COLUMN last_diagnostics TEXT`);
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      ordinal INTEGER NOT NULL UNIQUE,
      semantic_key TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL CHECK (kind IN ('approval', 'ask', 'failure', 'interrupted', 'reply', 'routine_result', 'mail')),
      session_id TEXT REFERENCES sessions (id) ON DELETE CASCADE,
      message_id TEXT REFERENCES messages (id) ON DELETE CASCADE,
      turn_id TEXT REFERENCES turns (id) ON DELETE CASCADE,
      approval_id TEXT REFERENCES approvals (id) ON DELETE CASCADE,
      routine_id TEXT REFERENCES routines (id) ON DELETE SET NULL,
      routine_due_at TEXT,
      mail_account_id TEXT,
      mail_thread_id TEXT,
      mail_title TEXT,
      mail_summary TEXT,
      created_at TEXT NOT NULL,
      read_at TEXT,
      terminal_at TEXT,
      action_state TEXT NOT NULL CHECK (action_state IN ('none', 'open', 'resolved', 'voided')),
      resolution_reason TEXT,
      fail_kind TEXT,
      revision INTEGER NOT NULL DEFAULT 1
    )
  `);
  widenNotificationsForMail(db);
  db.run(`CREATE INDEX IF NOT EXISTS notifications_ordinal ON notifications (ordinal)`);
  db.run(`CREATE INDEX IF NOT EXISTS notifications_kind_action ON notifications (kind, action_state)`);
  db.run(`CREATE INDEX IF NOT EXISTS notifications_unread ON notifications (read_at, ordinal)`);
  db.run(`CREATE INDEX IF NOT EXISTS notifications_session ON notifications (session_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS notifications_mail_thread ON notifications (mail_thread_id) WHERE mail_thread_id IS NOT NULL`);
  db.run(`CREATE INDEX IF NOT EXISTS notifications_retention ON notifications (terminal_at, ordinal) WHERE action_state != 'open'`);

  db.run(`
    CREATE TABLE IF NOT EXISTS notification_retention_notice (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      pruned_at TEXT NOT NULL,
      read_at TEXT
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS notification_policy (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      revision INTEGER NOT NULL DEFAULT 1,
      cat_approval INTEGER NOT NULL DEFAULT 1,
      cat_ask INTEGER NOT NULL DEFAULT 1,
      cat_failure INTEGER NOT NULL DEFAULT 1,
      cat_interrupted INTEGER NOT NULL DEFAULT 1,
      cat_reply INTEGER NOT NULL DEFAULT 1,
      cat_routine_result INTEGER NOT NULL DEFAULT 1,
      cat_mail INTEGER NOT NULL DEFAULT 1,
      quiet_enabled INTEGER NOT NULL DEFAULT 0,
      quiet_start TEXT NOT NULL DEFAULT '22:00',
      quiet_end TEXT NOT NULL DEFAULT '08:00',
      quiet_tz TEXT NOT NULL DEFAULT 'UTC'
    )
  `);
  const policyCols = db
    .query<{ name: string }, []>(`PRAGMA table_info(notification_policy)`)
    .all()
    .map((row) => row.name);
  if (!policyCols.includes("cat_mail")) {
    db.run(`ALTER TABLE notification_policy ADD COLUMN cat_mail INTEGER NOT NULL DEFAULT 1`);
  }
  db.run(`
    INSERT OR IGNORE INTO notification_policy (singleton, revision, cat_approval, cat_ask, cat_failure, cat_interrupted, cat_reply, cat_routine_result, cat_mail, quiet_enabled, quiet_start, quiet_end, quiet_tz)
    VALUES (1, 1, 1, 1, 1, 1, 1, 1, 1, 0, '22:00', '08:00', 'UTC')
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS notification_push_config (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      contact_uri TEXT,
      revision INTEGER NOT NULL DEFAULT 1
    )
  `);
  db.run(`
    INSERT OR IGNORE INTO notification_push_config (singleton, contact_uri, revision)
    VALUES (1, NULL, 1)
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS notification_gotify_config (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      enabled INTEGER NOT NULL DEFAULT 0,
      server_url TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      last_diagnostics TEXT
    )
  `);
  db.run(`
    INSERT OR IGNORE INTO notification_gotify_config (singleton, enabled, server_url, revision, last_diagnostics)
    VALUES (1, 0, NULL, 1, NULL)
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS session_notification_preferences (
      session_id TEXT PRIMARY KEY REFERENCES sessions (id) ON DELETE CASCADE,
      muted INTEGER NOT NULL DEFAULT 0,
      revision INTEGER NOT NULL DEFAULT 1
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS notification_devices (
      receiver_id TEXT PRIMARY KEY,
      revision INTEGER NOT NULL DEFAULT 1,
      enabled INTEGER NOT NULL DEFAULT 0,
      sound TEXT NOT NULL DEFAULT 'default',
      preview TEXT NOT NULL DEFAULT 'generic',
      badge INTEGER NOT NULL DEFAULT 1,
      push_generation INTEGER NOT NULL DEFAULT 1,
      planned_ordinal INTEGER NOT NULL DEFAULT 0,
      last_invalid_endpoint_hash TEXT,
      last_invalid_reason TEXT,
      last_attempt_at INTEGER,
      next_send_at INTEGER,
      last_diagnostics TEXT
    )
  `);

  const devCols = db
    .query<{ name: string }, []>(`PRAGMA table_info(notification_devices)`)
    .all()
    .map((row) => row.name);
  if (!devCols.includes("planned_ordinal")) {
    db.run(`ALTER TABLE notification_devices ADD COLUMN planned_ordinal INTEGER NOT NULL DEFAULT 0`);
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS notification_deliveries (
      delivery_id TEXT PRIMARY KEY,
      receiver_id TEXT NOT NULL,
      channel TEXT NOT NULL,
      batch_key TEXT NOT NULL,
      upper_ordinal INTEGER NOT NULL,
      click_ref TEXT NOT NULL UNIQUE,
      state TEXT NOT NULL CHECK (state IN ('pending', 'claimed', 'accepted', 'retry_wait', 'suppressed', 'expired', 'failed', 'unknown')),
      attempt INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER,
      absolute_expires_at INTEGER NOT NULL,
      claim_token TEXT,
      claim_expires_at INTEGER,
      permit TEXT,
      push_generation INTEGER NOT NULL DEFAULT 1,
      trust_generation INTEGER NOT NULL DEFAULT 1,
      error_code TEXT,
      created_at INTEGER NOT NULL,
      UNIQUE(receiver_id, channel, batch_key)
    )
  `);
  const deliveryCols = db
    .query<{ name: string }, []>(`PRAGMA table_info(notification_deliveries)`)
    .all()
    .map((row) => row.name);
  if (!deliveryCols.includes("permit")) {
    db.run(`ALTER TABLE notification_deliveries ADD COLUMN permit TEXT`);
  }
  db.run(`CREATE INDEX IF NOT EXISTS notification_deliveries_state ON notification_deliveries (state, next_attempt_at)`);
  db.run(`CREATE INDEX IF NOT EXISTS notification_deliveries_receiver ON notification_deliveries (receiver_id, channel)`);
  db.run(`
    CREATE UNIQUE INDEX IF NOT EXISTS notification_deliveries_active
      ON notification_deliveries (receiver_id, channel)
      WHERE state IN ('pending', 'claimed', 'retry_wait')
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS notification_delivery_items (
      delivery_id TEXT NOT NULL REFERENCES notification_deliveries (delivery_id) ON DELETE CASCADE,
      notification_id TEXT NOT NULL REFERENCES notifications (id) ON DELETE CASCADE,
      PRIMARY KEY (delivery_id, notification_id)
    )
  `);

  backfillInitialNotifications(db);
  markReadStaleMessagelessNotifications(db);
}

/**
 * Catch-up for session notifications without a message (`agent_failure`, voided `agent_approval`)
 * that `markNotificationsReadThroughMessage` previously skipped: mark them read once the session
 * has already been read past their creation time, and mark already-voided `agent_approval` rows
 * read since their transient prompt is gone.
 */
function markReadStaleMessagelessNotifications(db: Database): void {
  const voided = db.run(
    `UPDATE notifications
     SET read_at = COALESCE(terminal_at, created_at), revision = revision + 1
     WHERE message_id IS NULL
       AND read_at IS NULL
       AND semantic_key LIKE 'agent_approval:%'
       AND action_state = 'voided'`,
  ).changes;

  const alreadyRead = db.run(
    `UPDATE notifications
     SET read_at = (SELECT s.last_read_at FROM sessions s WHERE s.id = notifications.session_id),
         revision = revision + 1
     WHERE message_id IS NULL
       AND read_at IS NULL
       AND session_id IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM sessions s
         WHERE s.id = notifications.session_id
           AND s.last_read_at IS NOT NULL
           AND s.last_read_at >= notifications.created_at
       )`,
  ).changes;

  if (voided > 0 || alreadyRead > 0) {
    db.run("UPDATE notification_counters SET val = val + 1 WHERE name = 'cleanup_revision'");
  }
}

/**
 * Widens pre-mail `notifications` tables so `kind` accepts `'mail'` and adds the nullable mail
 * metadata columns (`mail_account_id`, `mail_thread_id`, `mail_title`, `mail_summary`).
 */
function widenNotificationsForMail(db: Database): void {
  const table = db
    .query<{ sql: string }, []>(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notifications'`)
    .get()?.sql;
  if (!table) return;
  if (!table.includes("'mail'")) {
    const widened = table.replace(
      /\bkind\s+TEXT\s+NOT\s+NULL\s+CHECK\s*\(\s*kind\s+IN\s*\(([^)]*)\)\s*\)/i,
      (_match, kinds: string) => `kind TEXT NOT NULL CHECK (kind IN (${kinds.trim()}, 'mail'))`,
    );
    if (widened === table) throw new Error("notifications has a kind CHECK this migration does not know how to widen");
    const createNew = widened.replace(/^CREATE TABLE\s+(?:"notifications"|notifications\b)/i, "CREATE TABLE notifications_new");
    if (createNew === widened) throw new Error("notifications has a definition this migration does not know how to copy");
    const own = db
      .query<{ sql: string }, []>(
        `SELECT sql FROM sqlite_master WHERE tbl_name = 'notifications' AND type IN ('index', 'trigger') AND sql IS NOT NULL`,
      )
      .all();
    const columns = db
      .query<{ name: string }, []>(`SELECT name FROM pragma_table_info('notifications')`)
      .all()
      .map((col) => `"${col.name}"`)
      .join(", ");
    const dangling = () => db.query(`PRAGMA foreign_key_check`).all().length;
    db.run(`PRAGMA foreign_keys = OFF`);
    db.run(`PRAGMA legacy_alter_table = ON`);
    try {
      db.transaction(() => {
        const before = dangling();
        db.run(createNew);
        db.run(`INSERT INTO notifications_new (${columns}) SELECT ${columns} FROM notifications`);
        db.run(`DROP TABLE notifications`);
        db.run(`ALTER TABLE notifications_new RENAME TO notifications`);
        for (const { sql } of own) db.run(sql);
        if (dangling() > before) throw new Error("notifications rebuild broke a foreign key");
      })();
    } finally {
      db.run(`PRAGMA legacy_alter_table = OFF`);
      db.run(`PRAGMA foreign_keys = ON`);
    }
  }
  const cols = db
    .query<{ name: string }, []>(`PRAGMA table_info(notifications)`)
    .all()
    .map((row) => row.name);
  for (const col of ["mail_account_id", "mail_thread_id", "mail_title", "mail_summary"]) {
    if (!cols.includes(col)) db.run(`ALTER TABLE notifications ADD COLUMN ${col} TEXT`);
  }
}
