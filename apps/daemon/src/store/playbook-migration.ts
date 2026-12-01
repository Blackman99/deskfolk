import type { Database } from "bun:sqlite";

/**
 * Widens `playbook_revisions.op` CHECK constraint to include `'undo'` on databases created before
 * one-click engine undo shipped, rebuilding the table in place (same pattern as `hold-source-migration.ts`).
 */
export function migratePlaybookRevisionOps(db: Database): void {
  const table = db.query<{ sql: string }, []>(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'playbook_revisions'`).get()?.sql;
  if (!table || table.includes("'undo'")) return;
  const widened = table.replace(
    /\bop\s+TEXT\s+NOT\s+NULL\s+CHECK\s*\(\s*op\s+IN\s*\(([^)]*)\)\s*\)/i,
    (_match, ops: string) => `op TEXT NOT NULL CHECK (op IN (${ops.trim()}, 'undo'))`,
  );
  if (widened === table) throw new Error("playbook_revisions has an op CHECK this migration does not know how to widen");
  const createNew = widened.replace(/^CREATE TABLE\s+(?:"playbook_revisions"|playbook_revisions\b)/i, "CREATE TABLE playbook_revisions_new");
  if (createNew === widened) throw new Error("playbook_revisions has a definition this migration does not know how to copy");
  const own = db
    .query<{ sql: string }, []>(`SELECT sql FROM sqlite_master WHERE tbl_name = 'playbook_revisions' AND type IN ('index', 'trigger') AND sql IS NOT NULL`)
    .all();
  const columns = db
    .query<{ name: string }, []>(`SELECT name FROM pragma_table_info('playbook_revisions')`)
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
      db.run(`INSERT INTO playbook_revisions_new (${columns}) SELECT ${columns} FROM playbook_revisions`);
      db.run(`DROP TABLE playbook_revisions`);
      db.run(`ALTER TABLE playbook_revisions_new RENAME TO playbook_revisions`);
      for (const { sql } of own) db.run(sql);
      if (dangling() > before) throw new Error("playbook_revisions rebuild broke a foreign key");
    })();
  } finally {
    db.run(`PRAGMA legacy_alter_table = OFF`);
    db.run(`PRAGMA foreign_keys = ON`);
  }
}

/**
 * Engines (ADR 0085), additive only: a conversation names the engine it runs, and a call record
 * the engine it ran under, and for a step of your own (ADR 0105) which step it was and the
 * hand-over it judged. The engine tables themselves are in schema.ts.
 */
export function migratePlaybooks(db: Database): void {
  for (const [table, definitions] of [
    ["sessions", [["playbook_id", "TEXT"]]],
    ["call_runs", [["playbook_id", "TEXT"], ["playbook_revision", "INTEGER"], ["custom_step", "TEXT"], ["submission_id", "TEXT"]]],
  ] as const) {
    const names = db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all().map((row) => row.name);
    for (const [name, definition] of definitions) {
      if (!names.includes(name)) db.run(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
    }
  }
  migratePlaybookRevisionOps(db);
}
