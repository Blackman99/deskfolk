/**
 * One-time catch-up passes that already ran on this database.
 *
 * A few passes in `migrate.ts` are backfills whose rows can no longer tell whether they ran: once
 * the old rows are filled in, every later open still has to check them, and checking means reading
 * all of `messages`. Each of those records its name here, in the same transaction as its work, so
 * a later open skips it in O(1) instead of scanning the table again.
 *
 * Only passes whose whole job is one-time go here. A pass that has a cheap guard of its own (a
 * probe of one row, a partial index) or that has to keep catching rows an older build sharing this
 * database writes stays with that guard — a mark would stop it from ever seeing them.
 */
import type { Database } from "bun:sqlite";
import { isoNow } from "../ids";

/** Creates the ledger; called at the start of `migrateSchema`, before any step runs. */
export function createSchemaSteps(db: Database): void {
  db.run(`CREATE TABLE IF NOT EXISTS schema_steps (name TEXT PRIMARY KEY, done_at TEXT NOT NULL)`);
}

export function stepDone(db: Database, name: string): boolean {
  return db.query<{ name: string }, [string]>(`SELECT name FROM schema_steps WHERE name = ?`).get(name) !== null;
}

/**
 * Runs `work` and records `name` in one transaction the first time; false when it had already run.
 * Inside a caller's transaction the mark commits with it rather than opening a nested one.
 */
export function runStep(db: Database, name: string, work: () => void): boolean {
  if (stepDone(db, name)) return false;
  const run = () => {
    work();
    db.run(`INSERT OR IGNORE INTO schema_steps (name, done_at) VALUES (?, ?)`, [name, isoNow()]);
  };
  if (db.inTransaction) run();
  else db.transaction(run)();
  return true;
}
