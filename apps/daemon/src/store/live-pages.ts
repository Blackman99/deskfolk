import type { LivePageRecord } from "@real-bot/protocol";
import { isoNow, ulid } from "../ids";
import type { StoreContext } from "./shared";

type LivePageRow = {
  id: string;
  session_id: string;
  path: string;
  title: string;
  turn_id: string | null;
  run_id: string | null;
  shown_at: string;
  updated_at: string;
};

function toRecord(row: LivePageRow): LivePageRecord {
  return {
    id: row.id,
    session_id: row.session_id,
    path: row.path,
    title: row.title,
    turn_id: row.turn_id,
    run_id: row.run_id,
    shown_at: row.shown_at,
    updated_at: row.updated_at,
  };
}

export function getLivePage(ctx: StoreContext, id: string): LivePageRecord | null {
  const row = ctx.db.query<LivePageRow, [string]>(`SELECT * FROM live_pages WHERE id = ?`).get(id);
  return row ? toRecord(row) : null;
}

export function listLivePages(ctx: StoreContext, sessionId: string): LivePageRecord[] {
  return ctx.db
    .query<LivePageRow, [string]>(`SELECT * FROM live_pages WHERE session_id = ? ORDER BY shown_at ASC, id ASC`)
    .all(sessionId)
    .map(toRecord);
}

/**
 * Records or updates a live page presented in a session. Keyed by `(session_id, path)` so calling
 * `show_page` again for the same path updates the existing row in place and stamps the latest
 * turn/run and `shown_at` (`isoNow()`).
 */
export function upsertLivePage(
  ctx: StoreContext,
  input: {
    sessionId: string;
    path: string;
    title: string;
    turnId?: string | null;
    runId?: string | null;
  },
): LivePageRecord {
  const now = isoNow();
  const existing = ctx.db
    .query<LivePageRow, [string, string]>(`SELECT * FROM live_pages WHERE session_id = ? AND path = ?`)
    .get(input.sessionId, input.path);
  if (existing) {
    ctx.db.run(
      `UPDATE live_pages
       SET title = ?, turn_id = ?, run_id = ?, shown_at = ?, updated_at = ?
       WHERE id = ?`,
      [input.title, input.turnId ?? null, input.runId ?? null, now, now, existing.id],
    );
    return getLivePage(ctx, existing.id)!;
  }
  const id = ulid();
  ctx.db.run(
    `INSERT INTO live_pages (id, session_id, path, title, turn_id, run_id, shown_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, input.sessionId, input.path, input.title, input.turnId ?? null, input.runId ?? null, now, now],
  );
  return getLivePage(ctx, id)!;
}

export function deleteLivePage(ctx: StoreContext, id: string): boolean {
  const res = ctx.db.run(`DELETE FROM live_pages WHERE id = ?`, [id]);
  return res.changes > 0;
}
