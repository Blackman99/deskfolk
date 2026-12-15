/**
 * Query performance indexes and FTS5 trigram full-text index for messages.
 *
 * Kept out of `SCHEMA_SQL` per `docs/agents/code-structure.md`: indexes and virtual tables belong
 * in migrations so opening any older fixture or production database succeeds cleanly.
 *
 * Note on `messages_fts` rowid coupling: `messages` uses a TEXT primary key (`id`), so its
 * implicit `rowid` can be renumbered by `VACUUM` / `VACUUM INTO` or a table rebuild. Do not run
 * `VACUUM` without rebuilding `messages_fts`; `migratePerfIndexes` also checks `messages` vs
 * `messages_fts_docsize` row count and min/max rowid on open and automatically calls
 * {@link rebuildMessageFts} whenever drift is detected.
 */
import type { Database } from "bun:sqlite";

/**
 * Rebuilds the external-content `messages_fts` index from scratch. Safe to call after `VACUUM`,
 * `VACUUM INTO`, or any bulk table rebuild that may renumber implicit `messages.rowid` values.
 */
export function rebuildMessageFts(db: Database): void {
  db.run(`INSERT INTO messages_fts(messages_fts) VALUES('delete-all')`);
  db.run(`
    INSERT INTO messages_fts(rowid, body, ask_answer)
    SELECT rowid, body, ask_answer FROM messages
    WHERE kind != 'profile_change' AND COALESCE(bot_only, 0) = 0
  `);
}

/**
 * Whether `messages_fts` still points at the right rows: `VACUUM` and table rebuilds renumber
 * `messages.rowid` without any trigger seeing it, so the index goes on answering for rows that
 * moved. The full comparison counts every indexed message — a scan of the whole table — so the
 * cheap test comes first: both sides' highest rowid is a b-tree end read, and they disagree as
 * soon as renumbering happened. Only then (or when the newest message is a hidden line that never
 * entered the index) is the full count paid for.
 */
function ftsNeedsRebuild(db: Database): boolean {
  try {
    const srcHi = db.query<{ hi: number }, []>(`SELECT COALESCE(MAX(rowid), 0) AS hi FROM messages`).get()?.hi ?? 0;
    const ftsHi = db.query<{ hi: number }, []>(`SELECT COALESCE(MAX(id), 0) AS hi FROM messages_fts_docsize`).get()?.hi ?? 0;
    if (srcHi === ftsHi) return false;
    const src = db
      .query<{ n: number; lo: number; hi: number }, []>(
        `SELECT COUNT(*) AS n, COALESCE(MIN(rowid), 0) AS lo, COALESCE(MAX(rowid), 0) AS hi
         FROM messages
         WHERE kind != 'profile_change' AND COALESCE(bot_only, 0) = 0`,
      )
      .get()!;
    const fts = db
      .query<{ n: number; lo: number; hi: number }, []>(
        `SELECT COUNT(*) AS n, COALESCE(MIN(id), 0) AS lo, COALESCE(MAX(id), 0) AS hi
         FROM messages_fts_docsize`,
      )
      .get()!;
    return src.n !== fts.n || src.lo !== fts.lo || src.hi !== fts.hi;
  } catch {
    return true;
  }
}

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
  // The catch-up passes that look for a control card to settle or an offer to add run on every
  // open so they keep catching rows an older build writes. Control is on a small share of lines
  // (cards, receipts, status answers), so this partial index reads only those instead of every
  // message row.
  db.run(`CREATE INDEX IF NOT EXISTS messages_with_control ON messages (id) WHERE control IS NOT NULL`);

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
  } else if (ftsNeedsRebuild(db)) {
    rebuildMessageFts(db);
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
