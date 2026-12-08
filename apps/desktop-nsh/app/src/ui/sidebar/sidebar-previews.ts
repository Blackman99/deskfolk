/**
 * Each conversation's line for its row (`latestPreview`'s answer), worked out once for all rows.
 *
 * Message previews and running turns are indexed independently and cached by array identity so
 * streaming `turns` updates never re-scan `snapshot.messages`, and `Sidebar` + `SidebarRail` share
 * a single pass over `snapshot.messages`.
 */
import { isHiddenTranscriptKind, type Message, type SessionSummary, type Turn } from "@real-bot/protocol";

export type MessagePreviewIndex = {
  /** The newest shown message of each conversation. */
  last: Map<string, Message>;
  /** The newest message of each conversation but a profile change: what its status reads (`sidebarStatus`). */
  settled: Map<string, Message>;
};

export type PreviewIndex = MessagePreviewIndex & {
  /** The first running turn of each conversation, as `latestPreview` finds it. */
  running: Map<string, Turn>;
};

/** `latestPreview`'s order: by time, then by id. */
function after(a: { created_at: string; id: string }, b: { created_at: string; id: string }): boolean {
  if (a.created_at !== b.created_at) return a.created_at > b.created_at;
  return a.id >= b.id;
}

const messagePreviewCache = new WeakMap<readonly Message[], MessagePreviewIndex>();
const runningTurnCache = new WeakMap<readonly Turn[], Map<string, Turn>>();

export function messagePreviewIndex(messages: readonly Message[]): MessagePreviewIndex {
  const cached = messagePreviewCache.get(messages);
  if (cached) return cached;
  const last = new Map<string, Message>();
  const settled = new Map<string, Message>();
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!;
    if (message.kind !== "profile_change") {
      const newest = settled.get(message.session_id);
      if (!newest || after(message, newest)) settled.set(message.session_id, message);
    }
    if (isHiddenTranscriptKind(message.kind)) continue;
    const before = last.get(message.session_id);
    if (!before || after(message, before)) last.set(message.session_id, message);
  }
  const res: MessagePreviewIndex = { last, settled };
  messagePreviewCache.set(messages, res);
  return res;
}

export function runningTurnIndex(turns: readonly Turn[]): Map<string, Turn> {
  const cached = runningTurnCache.get(turns);
  if (cached) return cached;
  const running = new Map<string, Turn>();
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i]!;
    if (turn.status === "running" && !running.has(turn.session_id)) running.set(turn.session_id, turn);
  }
  runningTurnCache.set(turns, running);
  return running;
}

export function previewIndex(messages: readonly Message[], turns: readonly Turn[]): PreviewIndex {
  const msgs = messagePreviewIndex(messages);
  return { running: runningTurnIndex(turns), last: msgs.last, settled: msgs.settled };
}

/** What `latestPreview(messages, session.id, session, turns, limit)` says, read from the index. */
export function previewOf(index: PreviewIndex, session: SessionSummary, limit = 80): string {
  const turn = index.running.get(session.id);
  if (turn?.partial_text) return turn.partial_text.slice(-limit);
  const last = index.last.get(session.id);
  if (last) return last.body.slice(0, limit);
  if (session.last_message && !isHiddenTranscriptKind(session.last_message.kind)) return session.last_message.body.slice(0, limit);
  return "";
}

/** Same as {@link previewOf}, taking split message & running-turn indexes so streaming never re-scans messages. */
export function previewFrom(messages: MessagePreviewIndex, running: ReadonlyMap<string, Turn>, session: SessionSummary, limit = 80): string {
  const turn = running.get(session.id);
  if (turn?.partial_text) return turn.partial_text.slice(-limit);
  const last = messages.last.get(session.id);
  if (last) return last.body.slice(0, limit);
  if (session.last_message && !isHiddenTranscriptKind(session.last_message.kind)) return session.last_message.body.slice(0, limit);
  return "";
}

/** The messages `sidebarStatus` needs of a conversation: its newest but a profile change, or none. */
export function statusMessages(index: MessagePreviewIndex, session: SessionSummary): readonly Message[] {
  const newest = index.settled.get(session.id);
  return newest ? [newest] : [];
}
