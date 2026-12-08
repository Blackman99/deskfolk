import {
  isHiddenTranscriptKind,
  type Message,
  type PendingJudgement,
  type SessionKind,
  type SessionSummary,
  type Turn,
  type TurnStatus,
} from "@real-bot/protocol";
import { messagesForSession } from "../snapshot.ts";

/**
 * A Bot still deciding whether to join in on a line. A Bot at work is a streaming item of its own,
 * whatever runs it and whether it has said anything (2026-10-06), so this is all the compact row shows.
 */
export type ReplyingEntry = {
  bot_id: string;
  created_at: string;
  judgement_id: string;
};

export type TranscriptItem =
  | { type: "message"; message: Message; replying?: ReplyingEntry[] }
  | { type: "streaming"; turn: Turn }
  | { type: "replying"; trigger_message_id: string; entries: ReplyingEntry[] };

export function isLiveStatus(status: TurnStatus): boolean {
  return status === "running" || status === "waiting_approval" || status === "waiting_ask";
}

export function transcriptItemKey(item: TranscriptItem): string {
  if (item.type === "message") return item.message.id;
  if (item.type === "streaming") return item.turn.id;
  return `replying-${item.trigger_message_id}`;
}

/**
 * One wrapper per message, reused for as long as that message object is.
 *
 * The transcript is rebuilt whenever anything in the snapshot moves — a streamed token does it
 * several times a second — and the view keys its rows by message id. Handing back the same item
 * object for an unchanged message means those rows compare equal and the row's own work is
 * skipped; a fresh wrapper each time made every bubble in a long history re-evaluate instead.
 */
const messageItems = new WeakMap<Message, TranscriptItem>();

function messageItem(message: Message): TranscriptItem {
  const reused = messageItems.get(message);
  if (reused) return reused;
  const item: TranscriptItem = { type: "message", message };
  messageItems.set(message, item);
  return item;
}

/**
 * Per-session sorted transcript cache keyed by each session's stable message bucket array.
 *
 * Unlike a single global slot, split panes showing multiple conversations never thrash each other's
 * cache, and events in unrelated sessions keep the bucket array identity intact (O(1) cache hit).
 */
const sortedByBucket = new WeakMap<readonly Message[], readonly TranscriptItem[]>();

function mainItems(messages: readonly Message[], sessionId: string): TranscriptItem[] {
  const bucket = messagesForSession(messages, sessionId);
  let items = sortedByBucket.get(bucket);
  if (!items) {
    const visible: Message[] = [];
    let ordered = true;
    let prev: Message | null = null;
    for (let i = 0; i < bucket.length; i++) {
      const m = bucket[i]!;
      if (isHiddenTranscriptKind(m.kind)) continue;
      if (ordered && prev && byTime(prev, m) > 0) ordered = false;
      visible.push(m);
      prev = m;
    }
    if (!ordered) visible.sort(byTime);
    items = visible.map(messageItem);
    sortedByBucket.set(bucket, items);
  }
  // The caller splices live turns into this list, so it never gets the cached array itself.
  return items.slice();
}

export function composeTranscript(
  messages: readonly Message[],
  turns: readonly Turn[],
  sessionId: string,
  pendingJudgements: readonly PendingJudgement[] = [],
): TranscriptItem[] {
  const items: TranscriptItem[] = mainItems(messages, sessionId);
  const running = turns
    .filter((turn) => turn.session_id === sessionId && turn.status === "running")
    .slice()
    .sort(byTime);
  // Every running turn is a bubble from its first moment, whatever runs it and whether it has said
  // anything yet: the compact row is only for a Bot still deciding whether to join (2026-10-06).
  for (const turn of running) {
    const stream: TranscriptItem = { type: "streaming", turn };
    const at = lastIndexForTrigger(items, turn.trigger_message_id, turn.id);
    if (at >= 0) items.splice(at + 1, 0, stream);
    else items.push(stream);
  }

  const occupied = new Set(
    running.map((turn) => occupancyKey(turn.trigger_message_id, turn.bot_id)),
  );
  const byTrigger = new Map<string, ReplyingEntry[]>();

  function addEntry(trigger: string, entry: ReplyingEntry): void {
    const list = byTrigger.get(trigger) ?? [];
    if (list.some((existing) => existing.bot_id === entry.bot_id)) return;
    list.push(entry);
    byTrigger.set(trigger, list);
  }

  // A Bot reading your lines shows once: under the first line it is reading while it has no turn
  // here yet, and in its own bubble once it does. Lines you send in a row are read for it one after
  // another, and would draw it replying under each of them (连发, ADR 0063).
  const working = new Set(running.map((turn) => turn.bot_id));
  const reading = new Set<string>();
  const inOrder = [...pendingJudgements].sort((a, b) => byTime({ created_at: a.created_at, id: a.id }, { created_at: b.created_at, id: b.id }));
  for (const pending of inOrder) {
    if (pending.session_id !== sessionId) continue;
    if (occupied.has(occupancyKey(pending.message_id, pending.bot_id))) continue;
    if (pending.stage === "organizing") {
      if (working.has(pending.bot_id) || reading.has(pending.bot_id)) continue;
      reading.add(pending.bot_id);
    }
    addEntry(pending.message_id, {
      bot_id: pending.bot_id,
      created_at: pending.created_at,
      judgement_id: pending.id,
    });
  }

  const triggers = [...byTrigger.keys()].sort((a, b) => {
    const left = byTrigger.get(a)![0];
    const right = byTrigger.get(b)![0];
    return byTime(
      { created_at: left.created_at, id: a },
      { created_at: right.created_at, id: b },
    );
  });
  for (const trigger of triggers) {
    const entries = byTrigger
      .get(trigger)!
      .slice()
      .sort((a, b) =>
        byTime({ created_at: a.created_at, id: a.bot_id }, { created_at: b.created_at, id: b.bot_id }),
      );
    const block: TranscriptItem = { type: "replying", trigger_message_id: trigger, entries };
    const at = lastIndexForTrigger(items, trigger);
    if (at >= 0) items.splice(at + 1, 0, block);
    else items.push(block);
  }
  return items;
}

function occupancyKey(triggerId: string, botId: string): string {
  return `${triggerId}\0${botId}`;
}

export function isPendingAsk(
  message: Message,
  turns: readonly Turn[],
  capability?: boolean,
): boolean {
  if (message.kind !== "ask" || !message.turn_id) return false;
  const turn = turns.find((t) => t.id === message.turn_id);
  if (!turn || turn.status !== "waiting_ask") return false;
  if (capability === false) return false;
  const pendingId = (turn as { pending_ask_id?: string | null }).pending_ask_id;
  if (capability === true) {
    return typeof pendingId === "string" && pendingId === message.id;
  }
  if (pendingId !== undefined) {
    return pendingId === message.id;
  }
  return true;
}

/**
 * The line a list row shows. `limit` is generous by default and larger still for a caller that
 * strips markdown afterwards — cutting first would leave half a link or an unclosed `**`.
 */
export function latestPreview(
  messages: readonly Message[],
  sessionId: string,
  session?: SessionSummary | null,
  liveTurns?: readonly Turn[],
  limit = 80,
): string {
  const runningTurn = liveTurns?.find(
    (turn) => turn.session_id === sessionId && turn.status === "running",
  );
  if (runningTurn?.partial_text) {
    return runningTurn.partial_text.slice(-limit);
  }
  const bucket = messagesForSession(messages, sessionId);
  let last: Message | null = null;
  for (let i = 0; i < bucket.length; i++) {
    const m = bucket[i]!;
    if (isHiddenTranscriptKind(m.kind)) continue;
    if (!last || byTime(last, m) <= 0) last = m;
  }
  if (last) return last.body.slice(0, limit);
  if (session?.last_message && !isHiddenTranscriptKind(session.last_message.kind)) {
    return session.last_message.body.slice(0, limit);
  }
  return "";
}

export function stopTarget(
  turns: readonly Turn[],
  sessionId: string | null,
  focusedTurnId: string | null,
  sessionKind?: SessionKind | null,
): string | null {
  if (!sessionId || sessionKind === "group") return null;
  const liveHere = (turn: Turn) => turn.session_id === sessionId && isLiveStatus(turn.status);
  if (focusedTurnId) {
    const focused = turns.find((turn) => turn.id === focusedTurnId && liveHere(turn));
    if (focused) return focused.id;
  }
  const newest = turns
    .filter(liveHere)
    .slice()
    .sort((a, b) =>
      a.last_activity_at < b.last_activity_at ? 1 : a.last_activity_at > b.last_activity_at ? -1 : 0,
    )[0];
  return newest?.id ?? null;
}

function lastIndexForTrigger(
  items: readonly TranscriptItem[],
  triggerId: string,
  turnId?: string,
): number {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.type === "message") {
      if (item.message.id === triggerId || (turnId && item.message.turn_id === turnId)) return i;
    } else if (item.type === "streaming") {
      if (item.turn.id === turnId || item.turn.trigger_message_id === triggerId) return i;
    } else if (item.trigger_message_id === triggerId) {
      return i;
    }
  }
  return -1;
}

function byTime(a: { created_at: string; id: string }, b: { created_at: string; id: string }): number {
  if (a.created_at < b.created_at) return -1;
  if (a.created_at > b.created_at) return 1;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}
