/**
 * Query performance indexes and FTS5 trigram full-text index for messages.
 *
 * Kept out of `SCHEMA_SQL` per `docs/agents/code-structure.md`: indexes and virtual tables belong
 * in migrations so opening any older fixture or production database succeeds cleanly.
 */
import type { Database } from "bun:sqlite";

export function migratePerfIndexes(db: Database): void {
  // Eliminates temp B-tree sorts on `listMessages`, `listSessions` last-message seeks,
  // `repeatsLastLine`, and `entryMessageIds`.
  db.run(`CREATE INDEX IF NOT EXISTS messages_session_created ON messages (session_id, created_at DESC, id DESC)`);
  // Lets short-query search (`< 3` chars) walk newest-first and stop immediately at LIMIT.
  db.run(`CREATE INDEX IF NOT EXISTS messages_created ON messages (created_at DESC, id DESC)`);
  db.run(`CREATE INDEX IF NOT EXISTS reactions_message ON reactions (message_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS file_commits_root_rel ON file_commits (root, final_rel)`);
  db.run(`CREATE INDEX IF NOT EXISTS notifications_open_session ON notifications (action_state, kind, session_id) WHERE action_state = 'open'`);
  db.run(`CREATE INDEX IF NOT EXISTS turns_live_activity ON turns (status, last_activity_at DESC, id DESC) WHERE status IN ('running', 'waiting_approval', 'waiting_ask')`);
  db.run(`CREATE INDEX IF NOT EXISTS message_filings_msg ON message_filings (message_id, is_primary DESC)`);

  // External-content FTS5 trigram index: stores no duplicate message bodies and supports fast
  // case-insensitive substring matching for both Latin and CJK queries (>= 3 characters).
  const hasFts = db
    .query<{ name: string }, []>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'messages_fts'`)
    .get() !== null;
  if (!hasFts) {
    db.exec(`
      CREATE VIRTUAL TABLE messages_fts USING fts5(
        body,
        ask_answer,
        content='messages',
        content_rowid='rowid',
        tokenize='trigram'
      )
    `);
    db.run(`
      INSERT INTO messages_fts(rowid, body, ask_answer)
      SELECT rowid, body, ask_answer FROM messages
      WHERE kind != 'profile_change' AND COALESCE(bot_only, 0) = 0
    `);
  }

  db.run(`DROP TRIGGER IF EXISTS messages_fts_ai`);
  db.run(`DROP TRIGGER IF EXISTS messages_fts_ad`);
  db.run(`DROP TRIGGER IF EXISTS messages_fts_au`);
  db.run(`
    CREATE TRIGGER messages_fts_ai AFTER INSERT ON messages
    WHEN NEW.kind != 'profile_change' AND COALESCE(NEW.bot_only, 0) = 0
    BEGIN
      INSERT INTO messages_fts(rowid, body, ask_answer) VALUES (NEW.rowid, NEW.body, NEW.ask_answer);
    END
  `);
  db.run(`
    CREATE TRIGGER messages_fts_ad AFTER DELETE ON messages
    WHEN OLD.kind != 'profile_change' AND COALESCE(OLD.bot_only, 0) = 0
    BEGIN
      INSERT INTO messages_fts(messages_fts, rowid, body, ask_answer)
      VALUES ('delete', OLD.rowid, OLD.body, OLD.ask_answer);
    END
  `);
  db.run(`
    CREATE TRIGGER messages_fts_au AFTER UPDATE OF body, ask_answer, kind, bot_only ON messages
    BEGIN
      INSERT INTO messages_fts(messages_fts, rowid, body, ask_answer)
      SELECT 'delete', OLD.rowid, OLD.body, OLD.ask_answer
      WHERE OLD.kind != 'profile_change' AND COALESCE(OLD.bot_only, 0) = 0;
      INSERT INTO messages_fts(rowid, body, ask_answer)
      SELECT NEW.rowid, NEW.body, NEW.ask_answer
      WHERE NEW.kind != 'profile_change' AND COALESCE(NEW.bot_only, 0) = 0;
    END
  `);
}
