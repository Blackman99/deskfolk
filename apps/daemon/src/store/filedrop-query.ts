import {
  FILE_DROP_SESSION_ID,
  FILEDROP_DESKTOP_RECEIVER,
  messageMatchesFileDropFilter,
  type FileDropCategory,
  type Message,
} from "@real-bot/protocol";
import { notBotOnlyLine } from "./check-backs";
import { hydrateMessage, MESSAGE_PAGE_BYTES } from "./messages";
import { clampLimit, cursorId, cursorTime, sessionRow, type MessageRow, type StoreContext } from "./shared";

export type FileDropQueryOptions = {
  cursor?: string | null;
  limit?: number;
  category?: FileDropCategory;
  q?: string;
  origin?: string;
  /** Override for tests; defaults to 600 scanned rows per call so sync SQLite stays bounded. */
  scanBudget?: number;
};

const DEFAULT_SCAN_BUDGET = 600;

/**
 * Filtered pagination over the file-drop session using coarse SQL narrowing + the shared protocol
 * classifier. Loops within a bounded row scan budget so sparse filters fill pages cleanly, and
 * advances `next` to the last *scanned* row so pagination never skips or duplicates items.
 */
export function listFileDropMessages(
  ctx: StoreContext,
  opts: FileDropQueryOptions = {},
): { items: Message[]; next: string | null } {
  sessionRow(ctx, FILE_DROP_SESSION_ID);
  const limit = clampLimit(opts.limit);
  const category = opts.category ?? "all";
  const q = opts.q?.trim() ?? "";
  const origin = opts.origin && opts.origin !== "all" ? opts.origin : undefined;
  const scanBudget = Math.max(1, opts.scanBudget ?? DEFAULT_SCAN_BUDGET);
  const batchSize = Math.min(scanBudget, Math.max(limit, 100));

  const clauses = [
    "session_id = ?",
    "kind = 'user'",
    notBotOnlyLine(),
  ];
  const baseParams: (string | number)[] = [FILE_DROP_SESSION_ID];

  if (origin === FILEDROP_DESKTOP_RECEIVER) {
    clauses.push("origin_device = ?");
    baseParams.push(FILEDROP_DESKTOP_RECEIVER);
  } else if (origin === "remote") {
    clauses.push("origin_device IS NOT NULL AND origin_device != ?");
    baseParams.push(FILEDROP_DESKTOP_RECEIVER);
  } else if (origin) {
    clauses.push("origin_device = ?");
    baseParams.push(origin);
  }

  if (category === "image" || category === "file") {
    clauses.push("EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = messages.id)");
  } else if (category === "link") {
    clauses.push("body LIKE '%://%'");
  } else if (category === "text") {
    clauses.push("TRIM(body) != ''");
  }

  const baseWhere = clauses.join(" AND ");
  const items: Message[] = [];
  let bytes = 0;
  let scanned = 0;
  let scanCursor: string | null = opts.cursor ?? null;
  let lastScanned: MessageRow | null = null;
  let hasMore = false;

  while (items.length < limit && scanned < scanBudget) {
    const remainingBudget = scanBudget - scanned;
    const take = Math.min(batchSize, remainingBudget);
    const rows = scanCursor
      ? ctx.db
          .query<MessageRow, (string | number)[]>(
            `SELECT * FROM messages
             WHERE ${baseWhere}
               AND (created_at < ? OR (created_at = ? AND id < ?))
             ORDER BY created_at DESC, id DESC
             LIMIT ?`,
          )
          .all(...baseParams, cursorTime(scanCursor), cursorTime(scanCursor), cursorId(scanCursor), take + 1)
      : ctx.db
          .query<MessageRow, (string | number)[]>(
            `SELECT * FROM messages
             WHERE ${baseWhere}
             ORDER BY created_at DESC, id DESC
             LIMIT ?`,
          )
          .all(...baseParams, take + 1);

    const dbHasMore = rows.length > take;
    const batch = rows.slice(0, take);
    if (batch.length === 0) {
      hasMore = false;
      break;
    }

    let stoppedMidBatch = false;
    for (let i = 0; i < batch.length; i++) {
      const row = batch[i]!;
      const hydrated = hydrateMessage(ctx, row);
      const matched = messageMatchesFileDropFilter(hydrated, { category, q, origin });
      if (matched && items.length > 0 && bytes + row.body.length >= MESSAGE_PAGE_BYTES) {
        // Stop before consuming this row so the next page starts cleanly here.
        stoppedMidBatch = true;
        break;
      }
      lastScanned = row;
      scanned += 1;
      if (matched) {
        items.push(hydrated);
        bytes += row.body.length;
        if (items.length >= limit) {
          stoppedMidBatch = i + 1 < batch.length;
          break;
        }
      }
      if (scanned >= scanBudget) {
        stoppedMidBatch = i + 1 < batch.length;
        break;
      }
    }

    hasMore = stoppedMidBatch || dbHasMore;
    if (!hasMore || items.length >= limit || scanned >= scanBudget) break;
    if (!lastScanned) break;
    scanCursor = `${lastScanned.created_at}|${lastScanned.id}`;
  }

  const next = hasMore && lastScanned ? `${lastScanned.created_at}|${lastScanned.id}` : null;
  return { items, next };
}
