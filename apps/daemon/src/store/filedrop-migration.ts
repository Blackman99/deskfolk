import type { Database } from "bun:sqlite";

/**
 * Origin device columns on `messages` (`origin_device`, `origin_name`), plus per-receiver
 * read cursors for the file-drop session. Existing lines keep NULL origin and never seed unread.
 */
export function migrateFileDropOrigin(db: Database): void {
  const cols = db.query<{ name: string }, []>("PRAGMA table_info(messages)").all().map((row) => row.name);
  if (!cols.includes("origin_device")) db.run("ALTER TABLE messages ADD COLUMN origin_device TEXT");
  if (!cols.includes("origin_name")) db.run("ALTER TABLE messages ADD COLUMN origin_name TEXT");
  db.run(`
    CREATE TABLE IF NOT EXISTS session_read_cursors (
      session_id TEXT NOT NULL,
      receiver_id TEXT NOT NULL,
      read_through_seq INTEGER NOT NULL DEFAULT 0,
      last_read_at TEXT,
      PRIMARY KEY (session_id, receiver_id)
    )
  `);
}
