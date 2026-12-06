/**
 * How many of a conversation's lines stay in memory while no pane shows it (pure; `session-history`
 * uses it). Every new line of every conversation comes as an event and joins the snapshot, read or
 * not, and a conversation's history is kept whole once read: with Bots at work all day the window
 * held every line written since it opened, about 5 KB each in its JS heap, and only grew (ADR 0107
 * addendum 85). A conversation on screen keeps everything; one that is not keeps its newest lines,
 * and its next page of older ones starts from the oldest it kept, so scrolling up there reads them
 * again from the Mac.
 */
import type { Message } from "@real-bot/protocol";

/** At most this many lines of a conversation stay in memory while no pane shows it. */
export const MAX_HELD_LINES = 100;

/** The daemon's cursor for the lines older than `message` (`store/shared.ts`: `created_at|id`). */
export function cursorBefore(message: Pick<Message, "created_at" | "id">): string {
  return `${message.created_at}|${message.id}`;
}

function byTime(a: Message, b: Message): number {
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * The lines to keep: all of a conversation in `shown`, the newest `max` of any other; with, for each
 * conversation cut, the cursor its next older page starts from. `null` when nothing is cut.
 */
export function trimHeldLines(
  messages: readonly Message[],
  shown: ReadonlySet<string>,
  max: number = MAX_HELD_LINES,
): { messages: Message[]; cut: Map<string, string> } | null {
  const counts = new Map<string, number>();
  for (const message of messages) counts.set(message.session_id, (counts.get(message.session_id) ?? 0) + 1);
  const over = new Set<string>();
  for (const [sessionId, count] of counts) if (count > max && !shown.has(sessionId)) over.add(sessionId);
  if (over.size === 0) return null;
  const lines = new Map<string, Message[]>();
  for (const message of messages) {
    if (!over.has(message.session_id)) continue;
    const list = lines.get(message.session_id);
    if (list) list.push(message);
    else lines.set(message.session_id, [message]);
  }
  const dropped = new Set<string>();
  const cut = new Map<string, string>();
  for (const [sessionId, list] of lines) {
    list.sort(byTime);
    const from = list.length - max;
    for (let i = 0; i < from; i++) dropped.add(list[i]!.id);
    cut.set(sessionId, cursorBefore(list[from]!));
  }
  return { messages: messages.filter((message) => !dropped.has(message.id)), cut };
}
