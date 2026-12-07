import { livePageStateOf, type LivePageRecord, type LivePageState } from "@real-bot/protocol";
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
  state: string;
  state_at: string | null;
};

/** How many pages the runtime snapshot lists at most, newest shown first. */
const LISTED_MAX = 500;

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
    state: livePageStateOf({ state: row.state as LivePageState }),
    state_at: row.state_at,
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
 * The pages still on the desktop's lists (ADR 0120, addendum 1): open or closed, from every
 * conversation, newest shown first. A removed one is off them until it is opened or shown again.
 */
export function listListedLivePages(ctx: StoreContext): LivePageRecord[] {
  return ctx.db
    .query<LivePageRow, [number]>(`SELECT * FROM live_pages WHERE state != 'removed' ORDER BY shown_at DESC, id DESC LIMIT ?`)
    .all(LISTED_MAX)
    .map(toRecord);
}

/**
 * Puts pages in one state (ADR 0120, addendum 1): 结束 closes one, 移除 takes it off the lists,
 * opening one again makes it open. Only `state` and `state_at` change — `shown_at` places its chip
 * under the reply and orders the lists, and `updated_at` is when the agent last presented it.
 * Unknown ids are skipped; the pages that exist come back, changed or already so.
 */
export function setLivePageState(ctx: StoreContext, ids: readonly string[], state: LivePageState): LivePageRecord[] {
  const now = isoNow();
  const out: LivePageRecord[] = [];
  for (const id of new Set(ids)) {
    const row = ctx.db.query<LivePageRow, [string]>(`SELECT * FROM live_pages WHERE id = ?`).get(id);
    if (!row) continue;
    if (row.state !== state) ctx.db.run(`UPDATE live_pages SET state = ?, state_at = ? WHERE id = ?`, [state, now, id]);
    out.push(getLivePage(ctx, id)!);
  }
  return out;
}

/**
 * Records or updates a live page presented in a session. Keyed by `(session_id, path)` so calling
 * `show_page` again for the same path updates the existing row in place and stamps the latest
 * turn/run and `shown_at` (`isoNow()`). Presented again, a page you closed or removed is open again:
 * the agent put it in front of you once more, under its newest reply.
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
       SET title = ?, turn_id = ?, run_id = ?, shown_at = ?, updated_at = ?,
           state_at = CASE WHEN state = 'open' THEN state_at ELSE ? END, state = 'open'
       WHERE id = ?`,
      [input.title, input.turnId ?? null, input.runId ?? null, now, now, now, existing.id],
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
