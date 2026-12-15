import type { Database } from "bun:sqlite";

/**
 * Schema migration for model-endpoint project sessions:
 * - `sessions.project_provider_id`: which configured endpoint (`providers.id`) an `endpoint`
 *   project session (or consultant) targets; null falls back to Settings' default endpoint.
 * - `project_api_messages`: durable multi-hop conversation history (user lines, assistant tool
 *   calls, tool results, reasoning carry, and compaction summaries) for `endpoint` project
 *   sessions, plus place/decision metadata for task-map replay. Intentionally omitted from
 *   `data-query/catalog.ts` so Bots cannot query raw file contents or shell outputs.
 */
export function migrateProjectApiSessions(db: Database): void {
  const sessionCols = db.query<{ name: string }, []>(`PRAGMA table_info(sessions)`).all().map((row) => row.name);
  if (sessionCols.length > 0 && !sessionCols.includes("project_provider_id")) {
    db.run(`ALTER TABLE sessions ADD COLUMN project_provider_id TEXT`);
  }
  db.run(`
    CREATE TABLE IF NOT EXISTS project_api_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      run_id TEXT,
      epoch INTEGER NOT NULL DEFAULT 0,
      seq INTEGER NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'tool', 'summary')),
      content_json TEXT,
      tool_calls_json TEXT,
      tool_call_id TEXT,
      tool_name TEXT,
      carry_json TEXT,
      model TEXT,
      provider_id TEXT,
      place_json TEXT,
      action TEXT,
      decision_json TEXT,
      ok INTEGER,
      started_at TEXT NOT NULL,
      ended_at TEXT
    )
  `);
  db.run(`
    CREATE INDEX IF NOT EXISTS idx_project_api_messages_session_epoch_seq
      ON project_api_messages(session_id, epoch, seq)
  `);
  db.run(`
    CREATE INDEX IF NOT EXISTS idx_project_api_messages_session_started
      ON project_api_messages(session_id, started_at)
  `);
}
