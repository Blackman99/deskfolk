import { FILE_DROP_SESSION_ID, FILEDROP_DESKTOP_RECEIVER, normalizeOriginDevice } from "@real-bot/protocol";
import { notBotOnlyLine } from "./check-backs";
import type { StoreContext } from "./shared";

/**
 * Seeds per-receiver read cursors for every active receiver other than the sender when a new
 * message lands in `filedrop`. Receivers without a cursor start at `seq - 1` so only this message
 * and later ones from other devices count as unread for them.
 */
export function seedFileDropCursorsOnPost(ctx: StoreContext, messageId: string, originDevice: string | null): void {
  if (!originDevice) return;
  const sender = normalizeOriginDevice(originDevice);
  const row = ctx.db.query<{ message_seq: number }, [string]>(`SELECT message_seq FROM messages WHERE id = ?`).get(messageId);
  const seq = row?.message_seq ?? 0;
  const baseline = Math.max(0, seq - 1);
  ctx.db.run(
    `INSERT OR IGNORE INTO session_read_cursors (session_id, receiver_id, read_through_seq)
     SELECT ?, r.id, ?
     FROM (
       SELECT ? AS id
       UNION ALL
       SELECT device_id AS id FROM remote_devices WHERE revoked = 0
     ) r
     WHERE r.id != ?`,
    [FILE_DROP_SESSION_ID, baseline, FILEDROP_DESKTOP_RECEIVER, sender],
  );
}

/** Advances one receiver's read cursor on `filedrop` without affecting any other device's unread count. */
export function markFileDropRead(ctx: StoreContext, receiverId: string | undefined | null, seq: number, at: string): void {
  const receiver = normalizeOriginDevice(receiverId);
  ctx.db.run(
    `INSERT INTO session_read_cursors (session_id, receiver_id, read_through_seq, last_read_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (session_id, receiver_id) DO UPDATE SET
       read_through_seq = MAX(session_read_cursors.read_through_seq, excluded.read_through_seq),
       last_read_at = CASE
         WHEN session_read_cursors.last_read_at IS NULL OR excluded.last_read_at > session_read_cursors.last_read_at
         THEN excluded.last_read_at
         ELSE session_read_cursors.last_read_at
       END`,
    [FILE_DROP_SESSION_ID, receiver, seq, at],
  );
}

/** Per-receiver unread counts for `filedrop` (`"desktop"` + non-revoked paired devices). */
export function fileDropUnreadByReceiver(ctx: StoreContext): Record<string, number> {
  const rows = ctx.db
    .query<{ receiver_id: string; unread: number }, [string, string]>(
      `SELECT c.receiver_id AS receiver_id, COUNT(m.id) AS unread
       FROM session_read_cursors c
       LEFT JOIN messages m
         ON m.session_id = c.session_id
        AND m.kind != 'profile_change'
        AND ${notBotOnlyLine("m")}
        AND m.message_seq > c.read_through_seq
        AND m.origin_device IS NOT NULL
        AND m.origin_device != c.receiver_id
       WHERE c.session_id = ?
         AND (
           c.receiver_id = ?
           OR c.receiver_id IN (SELECT device_id FROM remote_devices WHERE revoked = 0)
         )
       GROUP BY c.receiver_id`,
    )
    .all(FILE_DROP_SESSION_ID, FILEDROP_DESKTOP_RECEIVER);
  const out: Record<string, number> = {};
  for (const row of rows) out[row.receiver_id] = row.unread;
  return out;
}
