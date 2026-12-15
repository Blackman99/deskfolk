import {
  FILE_DROP_SESSION_ID,
  USER_MEMBER,
  type CreateGroupRequest,
  type Message,
  type SessionDetail,
  type SessionParticipant,
  type SessionSummary,
  type SessionWaitingOnYou,
  type Turn,
  isProjectAgent,
  isProjectEffort,
  parseConsultSetting,
  parseProjectContext,
} from "@real-bot/protocol";
import { deleteProjectApiMessages } from "./project-api-history";
import { consultantsOf } from "./project-sessions";
import { incomingPlaybookId } from "./playbooks";
import { forgetLessonSources } from "./lessons";
import { forgetQualitySources } from "./quality";
import { HttpError } from "../errors";
import { isoNow, ulid } from "../ids";
import { notBotOnlyLine, voidCheckBacks } from "./check-backs";
import { fileDropUnreadByReceiver, markFileDropRead } from "./filedrop-cursors";
import { cancelDelegationsForSession } from "./delegations";
import { forgetHoldLines, holdPlansLeavingSession } from "./holds";
import { forgetInboxSources } from "./inbox";
import { hydrateMessages, insertMessage, listMessages } from "./messages";
import { eraseQuotes, forgetQuoteSources, quoteIdsOfSession } from "./quotes";
import { forgetRequirementsSession } from "./requirements";
import { settingsCached } from "./settings";
import { dropUnreferencedTasks, setPlansDormant } from "./tasks";
import { getSessionNotificationPreference, listSessionNotificationPreferences, markNotificationsReadThroughMessage } from "./notifications";

export { isPresent } from "./shared";
import {
  aliveBot,
  isPresent,
  requireNonEmpty,
  sessionRow,
  toTurn,
  touchSession,
  type MessageRow,
  type ParticipantRow,
  type SessionRow,
  type StoreContext,
  type TurnRow,
  LIVE_TURN_STATUSES,
} from "./shared";

/**
 * The remote file drop: one you-only direct, created when the store opens — before the change
 * journal, so no read ever writes it. It has no Bot, so a message posted here cannot open a turn.
 * Idempotent across restarts.
 */
export function ensureFileDropSession(ctx: StoreContext): SessionDetail {
  const existing = ctx.db
    .query<SessionRow, [string]>(`SELECT * FROM sessions WHERE id = ?`)
    .get(FILE_DROP_SESSION_ID);
  if (existing) return getSession(ctx, FILE_DROP_SESSION_ID);
  const now = isoNow();
  ctx.db.transaction(() => {
    ctx.db.run(
      `INSERT INTO sessions (id, kind, name, last_read_at, created_at, updated_at)
       VALUES (?, 'direct', NULL, ?, ?, ?)`,
      [FILE_DROP_SESSION_ID, now, now, now],
    );
    ctx.db.run(
      `INSERT INTO session_participants (session_id, member, joined_at, left_at) VALUES (?, ?, ?, NULL)`,
      [FILE_DROP_SESSION_ID, USER_MEMBER, now],
    );
  })();
  return getSession(ctx, FILE_DROP_SESSION_ID);
}

/**
 * Where each session's entry point hangs in the conversation it came from. A direct can be opened
 * off a line the conversation never shows — the app's note to a Bot that a job finished, or a
 * check-back — and an entry keyed on that line had nothing to hang under (2026-10-16). It falls
 * back to the last shown line at or before the opener, in the transcript's own order;
 * `origin_message_id` stays the real opener, which check-backs read.
 */
function entryMessageIds(ctx: StoreContext, sessionIds?: readonly string[]): Map<string, string | null> {
  if (sessionIds && sessionIds.length === 0) return new Map();
  const filter = sessionIds ? ` AND s.id IN (${sessionIds.map(() => "?").join(", ")})` : "";
  const rows = ctx.db
    .query<{ id: string; entry_message_id: string | null }, string[]>(
      `SELECT s.id AS id,
         (SELECT m.id FROM messages m
          WHERE m.session_id = s.origin_session_id
            AND m.kind != 'profile_change' AND ${notBotOnlyLine("m")}
            AND (m.created_at < o.created_at OR (m.created_at = o.created_at AND m.id <= o.id))
          ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS entry_message_id
       FROM sessions s JOIN messages o ON o.id = s.origin_message_id
       WHERE s.origin_session_id IS NOT NULL${filter}`,
    )
    .all(...(sessionIds ?? []));
  return new Map(rows.map((row) => [row.id, row.entry_message_id]));
}

export function listSessions(ctx: StoreContext): SessionSummary[] {
  return buildSessions(ctx);
}

/**
 * Same summary shape as {@link listSessions}, scoped to `ids` so commit-time event derivation only
 * reads the conversations that actually changed instead of scanning the entire message table.
 */
export function listSessionsByIds(ctx: StoreContext, ids: Iterable<string>): SessionSummary[] {
  const list = [...new Set(ids)];
  if (list.length === 0) return [];
  return buildSessions(ctx, list);
}

function buildSessions(ctx: StoreContext, filterIds?: readonly string[]): SessionSummary[] {
  const marks = filterIds ? filterIds.map(() => "?").join(", ") : "";
  const args = filterIds ? [...filterIds] : [];
  const deletedBotIds = new Set(
    ctx.db
      .query<{ id: string }, []>(`SELECT id FROM bots WHERE deleted_at IS NOT NULL`)
      .all()
      .map((r) => r.id),
  );
  // A consultant (ADR 0116) is no conversation of its own: no window, phone or Bot lists it.
  const sessions = filterIds
    ? ctx.db
        .query<SessionRow, string[]>(
          `SELECT * FROM sessions WHERE project_parent_id IS NULL AND id IN (${marks}) ORDER BY updated_at DESC, id DESC`,
        )
        .all(...args)
    : ctx.db
        .query<SessionRow, []>(`SELECT * FROM sessions WHERE project_parent_id IS NULL ORDER BY updated_at DESC, id DESC`)
        .all();
  if (sessions.length === 0) return [];
  const matchedIds = filterIds ? sessions.map((s) => s.id) : undefined;
  const matchedMarks = matchedIds ? matchedIds.map(() => "?").join(", ") : "";
  const matchedArgs = matchedIds ?? [];
  const participants = matchedIds
    ? ctx.db
        .query<ParticipantRow, string[]>(`SELECT * FROM session_participants WHERE session_id IN (${matchedMarks}) ORDER BY rowid`)
        .all(...matchedArgs)
    : ctx.db
        .query<ParticipantRow, []>(`SELECT * FROM session_participants ORDER BY rowid`)
        .all();
  const bySession = new Map<string, SessionParticipant[]>();
  for (const p of participants) {
    const list = bySession.get(p.session_id) ?? [];
    list.push({ member: p.member, joined_at: p.joined_at, left_at: p.left_at });
    bySession.set(p.session_id, list);
  }
  const visible = sessions.filter((s) => {
    const parts = bySession.get(s.id) ?? [];
    const active = parts.filter((p) => p.left_at === null).map((p) => p.member);
    if (s.kind === "direct") {
      const peer = active.find((m) => m !== USER_MEMBER);
      if (peer && deletedBotIds.has(peer)) return false;
      // For bot-bot direct, if any bot is deleted, hide
      if (active.some((m) => deletedBotIds.has(m))) return false;
    }
    return true;
  });
  if (visible.length === 0) return [];
  const visibleIds = matchedIds ? visible.map((s) => s.id) : undefined;
  const visibleMarks = visibleIds ? visibleIds.map(() => "?").join(", ") : "";
  const visibleArgs = visibleIds ?? [];
  // Per-session index seeks on `messages_session_created (session_id, created_at DESC, id DESC)`:
  // O(sessions * log N) instead of scanning & window-sorting the entire `messages` table.
  const lastMsgStmt = ctx.db.query<MessageRow, [string]>(
    `SELECT * FROM messages
     WHERE session_id = ? AND kind != 'profile_change' AND ${notBotOnlyLine()}
     ORDER BY created_at DESC, id DESC LIMIT 1`,
  );
  const lastMsgRows: MessageRow[] = [];
  for (const s of visible) {
    const row = lastMsgStmt.get(s.id);
    if (row) lastMsgRows.push(row);
  }
  const lastMessagesBySession = new Map<string, Message>();
  for (const msg of hydrateMessages(ctx, lastMsgRows)) {
    lastMessagesBySession.set(msg.session_id, msg);
  }
  const liveTurnRows = visibleIds
    ? ctx.db
        .query<TurnRow, string[]>(
          `SELECT * FROM turns
           WHERE session_id IN (${visibleMarks}) AND status IN ${LIVE_TURN_STATUSES}
           ORDER BY last_activity_at DESC, id DESC`,
        )
        .all(...visibleArgs)
    : ctx.db
        .query<TurnRow, []>(
          `SELECT * FROM turns
           WHERE status IN ${LIVE_TURN_STATUSES}
           ORDER BY last_activity_at DESC, id DESC`,
        )
        .all();
  const liveTurnsBySession = new Map<string, Turn[]>();
  for (const row of liveTurnRows) {
    const list = liveTurnsBySession.get(row.session_id) ?? [];
    list.push(toTurn(row));
    liveTurnsBySession.set(row.session_id, list);
  }
  const unreadBySession = unreadCountsBySession(ctx, visible);
  const waitingBySession = waitingOnYouBySession(ctx, visibleIds);
  const entries = entryMessageIds(ctx, visibleIds);
  const prefs = listSessionNotificationPreferences(ctx, visibleIds);
  const defaultPref = { muted: false, revision: 0 };
  return visible.map((s) => ({
    ...s,
    project_effort: storedProjectEffort(s),
    project_consult: parseConsultSetting(s.project_consult),
    project_context: parseProjectContext(s.project_context),
    last_read_at: s.last_read_at ?? null,
    archived_at: s.archived_at ?? null,
    entry_message_id: entries.get(s.id) ?? null,
    participants: bySession.get(s.id) ?? [],
    last_message: lastMessagesBySession.get(s.id) ?? null,
    live_turns: liveTurnsBySession.get(s.id) ?? [],
    unread_count: unreadBySession.get(s.id) ?? 0,
    ...(s.id === FILE_DROP_SESSION_ID ? { unread_by_receiver: fileDropUnreadByReceiver(ctx) } : {}),
    waiting_on_you: waitingBySession.get(s.id) ?? null,
    notification_preference: prefs.get(s.id) ?? defaultPref,
  }));
}

/**
 * What still waits on your press in each conversation, by its open notifications: a hand-over's
 * card (`review_item`) or a tool approval reads as one to approve, anything else as one to answer.
 * Read or not, the badge counts it; a sample's card read the moment it landed held the Dock badge
 * at 1 with nothing on its row to say where (2026-10-05).
 */
function waitingOnYouBySession(ctx: StoreContext, sessionIds?: readonly string[]): Map<string, SessionWaitingOnYou> {
  if (sessionIds && sessionIds.length === 0) return new Map();
  const filter = sessionIds ? ` AND session_id IN (${sessionIds.map(() => "?").join(", ")})` : "";
  const rows = ctx.db
    .query<{ session_id: string; approval: number }, string[]>(
      `SELECT session_id, MAX(kind = 'approval' OR semantic_key LIKE 'review_item:%') AS approval
       FROM notifications
       WHERE action_state = 'open' AND kind IN ('approval', 'ask') AND session_id IS NOT NULL${filter}
       GROUP BY session_id`,
    )
    .all(...(sessionIds ?? []));
  return new Map(rows.map((row) => [row.session_id, row.approval ? "approval" : "ask"]));
}

function storedProjectEffort(row: Pick<SessionRow, "kind" | "project_agent" | "project_effort">): string | null {
  if (row.kind !== "project") return row.project_effort ?? null;
  if (row.project_agent !== null && !isProjectAgent(row.project_agent)) return null;
  const agent = row.project_agent ?? "claude_code";
  return isProjectEffort(agent, row.project_effort) ? row.project_effort : null;
}

/** `messageLimit` sizes the first page of history; a phone asks for fewer and pages back as it scrolls. */
export function getSession(ctx: StoreContext, id: string, opts: { messageLimit?: number } = {}): SessionDetail {
  const session = sessionRow(ctx, id);
  const participants = listParticipants(ctx, id);
  const messages = listMessages(ctx, id, { limit: opts.messageLimit ?? 50 });
  const turns = ctx.db
    .query<TurnRow, [string]>(
      `SELECT * FROM turns
       WHERE session_id = ? AND status IN ${LIVE_TURN_STATUSES}
       ORDER BY last_activity_at DESC`,
    )
    .all(id)
    .map(toTurn);
  return {
    ...session,
    project_effort: storedProjectEffort(session),
    project_consult: parseConsultSetting(session.project_consult),
    project_context: parseProjectContext(session.project_context),
    last_read_at: session.last_read_at ?? null,
    archived_at: session.archived_at ?? null,
    entry_message_id: entryMessageIds(ctx, [id]).get(id) ?? null,
    participants,
    messages,
    turns,
    unread_count: unreadCount(ctx, id),
    ...(id === FILE_DROP_SESSION_ID ? { unread_by_receiver: fileDropUnreadByReceiver(ctx) } : {}),
    notification_preference: getSessionNotificationPreference(ctx, id),
  };
}

export function markSessionRead(
  ctx: StoreContext,
  id: string,
  options?: { through_message_id?: string; at?: string; receiver_id?: string } | string,
): SessionDetail {
  sessionRow(ctx, id);
  const opts = typeof options === "string" ? { at: options } : options;
  const now = opts?.at ?? isoNow();
  ctx.db.transaction(() => {
    if (opts?.through_message_id) {
      const msg = ctx.db
        .query<
          { id: string; session_id: string; message_seq: number; created_at: string },
          [string]
        >("SELECT id, session_id, message_seq, created_at FROM messages WHERE id = ?")
        .get(opts.through_message_id);
      if (!msg || msg.session_id !== id) {
        throw new HttpError(422, "invalid_args", "through_message_id not in this session");
      }
      if (id === FILE_DROP_SESSION_ID) {
        markFileDropRead(ctx, opts.receiver_id, msg.message_seq, msg.created_at);
      } else {
        ctx.db.run(
          `UPDATE sessions
           SET read_through_seq = MAX(read_through_seq, ?),
               last_read_at = CASE WHEN last_read_at IS NULL OR ? > last_read_at THEN ? ELSE last_read_at END
           WHERE id = ?`,
          [msg.message_seq, msg.created_at, msg.created_at, id],
        );
        markNotificationsReadThroughMessage(ctx, id, msg.message_seq, msg.created_at);
      }
    } else {
      const maxSeq =
        ctx.db
          .query<{ max_seq: number | null }, [string]>(
            "SELECT MAX(message_seq) as max_seq FROM messages WHERE session_id = ?",
          )
          .get(id)?.max_seq ?? 0;
      if (id === FILE_DROP_SESSION_ID) {
        markFileDropRead(ctx, opts?.receiver_id, maxSeq, now);
      } else {
        ctx.db.run(
          `UPDATE sessions
           SET last_read_at = ?,
               read_through_seq = MAX(read_through_seq, ?)
           WHERE id = ?`,
          [now, maxSeq, id],
        );
        markNotificationsReadThroughMessage(ctx, id, maxSeq, now);
      }
    }
  })();
  return getSession(ctx, id);
}

export function createGroup(ctx: StoreContext, input: CreateGroupRequest): SessionDetail {
  const name = requireNonEmpty("name", input.name);
  if (!Array.isArray(input.members) || input.members.length === 0) {
    throw new HttpError(422, "invalid_args", "members must include at least two bots");
  }
  const unique = [...new Set(input.members)];
  const bots = unique.map((id) => aliveBot(ctx, id));
  if (bots.length < 2) {
    throw new HttpError(422, "invalid_args", "a group needs at least two bots");
  }
  const playbookId = incomingPlaybookId(ctx, input.playbook_id);
  const now = isoNow();
  const sessionId = ulid();
  ctx.db.transaction(() => {
    ctx.db.run(
      `INSERT INTO sessions (id, kind, name, last_read_at, playbook_id, created_at, updated_at) VALUES (?, 'group', ?, ?, ?, ?, ?)`,
      [sessionId, name, now, playbookId, now, now],
    );
    ctx.db.run(
      `INSERT INTO session_participants (session_id, member, joined_at, left_at) VALUES (?, ?, ?, NULL)`,
      [sessionId, USER_MEMBER, now],
    );
    for (const bot of bots) {
      ctx.db.run(
        `INSERT INTO session_participants (session_id, member, joined_at, left_at) VALUES (?, ?, ?, NULL)`,
        [sessionId, bot.id, now],
      );
    }
  })();
  return getSession(ctx, sessionId);
}

export function renameSession(ctx: StoreContext, id: string, name: string): SessionDetail {
  const session = sessionRow(ctx, id);
  // A group's name, or a project session's (ADR 0095): your first line names one until you rename it.
  if (session.kind !== "group" && session.kind !== "project") {
    throw new HttpError(422, "invalid_args", "only groups and project sessions have a name");
  }
  const next = requireNonEmpty("name", name);
  const now = isoNow();
  ctx.db.run(`UPDATE sessions SET name = ?, updated_at = ? WHERE id = ?`, [next, now, id]);
  return getSession(ctx, id);
}

export function archiveSession(ctx: StoreContext, id: string): SessionDetail {
  if (id === FILE_DROP_SESSION_ID) {
    throw new HttpError(422, "invalid_args", "the file drop cannot be archived");
  }
  const session = sessionRow(ctx, id);
  if (session.archived_at) return getSession(ctx, id);
  const now = isoNow();
  return ctx.commit(() => {
    cancelDelegationsForSession(ctx, { sessionId: id, now });
    ctx.db.run(`UPDATE sessions SET archived_at = ?, updated_at = ? WHERE id = ?`, [now, now, id]);
    return getSession(ctx, id);
  });
}

export function restoreSession(ctx: StoreContext, id: string): SessionDetail {
  const session = sessionRow(ctx, id);
  if (!session.archived_at) return getSession(ctx, id);
  const now = isoNow();
  ctx.db.run(`UPDATE sessions SET archived_at = NULL, updated_at = ? WHERE id = ?`, [now, id]);
  return getSession(ctx, id);
}

/**
 * Deletes a group. What you said there is kept, as clearing keeps it (ADR 0040): the quotes lose the
 * lines and the place they point at, the plans it held are set aside, and a requirement of the whole
 * conversation keeps standing with no conversation to name. `eraseQuotes` erases what you said
 * there as well. Returns the plans set aside, for the engine to drop what it had pending for them.
 */
export function deleteSession(ctx: StoreContext, id: string, opts: { eraseQuotes?: boolean } = {}): string[] {
  const session = sessionRow(ctx, id);
  if (id === FILE_DROP_SESSION_ID) {
    throw new HttpError(422, "invalid_args", "the file drop cannot be deleted");
  }
  // A project session (ADR 0095) goes too: it has no Bot whose direct it would be.
  if (session.kind !== "group" && session.kind !== "project") {
    throw new HttpError(422, "invalid_args", "only groups and project sessions can be deleted");
  }
  const now = isoNow();
  return ctx.db.transaction(() => {
    cancelDelegationsForSession(ctx, { sessionId: id, now });
    ctx.db.run(
      `UPDATE profile_revisions SET message_id = NULL WHERE message_id IN (SELECT id FROM messages WHERE session_id = ?)`,
      [id],
    );
    // A stop outlives the history it was said in; only the line it points at goes (ADR 0040).
    forgetHoldLines(ctx, id);
    if (opts.eraseQuotes) eraseQuotes(ctx, quoteIdsOfSession(ctx, id), now);
    forgetQuoteSources(ctx, id, { sessionGone: true });
    // What waited to be heard here never will be; the rest of the inbox keeps its words (ADR 0040 P4a).
    forgetInboxSources(ctx, id, { sessionGone: true }, now);
    // Annotations hang on this session's messages from either end: sent here, or about a delivery here.
    ctx.db.run(`DELETE FROM annotations WHERE session_id = ? OR target_session_id = ?`, [id, id]);
    ctx.db.run(
      `DELETE FROM attachments WHERE message_id IN (SELECT id FROM messages WHERE session_id = ?)`,
      [id],
    );
    ctx.db.run(
      `DELETE FROM reactions WHERE message_id IN (SELECT id FROM messages WHERE session_id = ?)`,
      [id],
    );
    ctx.db.run(
      `DELETE FROM approvals WHERE turn_id IN (SELECT id FROM turns WHERE session_id = ?) OR message_id IN (SELECT id FROM messages WHERE session_id = ?)`,
      [id, id],
    );
    ctx.db.run(
      `DELETE FROM route_feedback WHERE turn_id IN (SELECT id FROM turns WHERE session_id = ?)`,
      [id],
    );
    // Reviews FK the turn and session; leaving them rolls the whole delete back.
    ctx.db.run(`DELETE FROM route_reviews WHERE session_id = ?`, [id]);
    ctx.db.run(`DELETE FROM route_learnings WHERE session_id = ?`, [id]);
    // Quality events and lessons outlive the history they came from (ADR 0050); only the links go.
    forgetQualitySources(ctx, id);
    forgetLessonSources(ctx, id);
    ctx.db.run(`DELETE FROM turn_route_decisions WHERE session_id = ?`, [id]);
    ctx.db.run(`DELETE FROM turn_runs WHERE session_id = ?`, [id]);
    ctx.db.run(`DELETE FROM judgements WHERE session_id = ?`, [id]);
    // Unlike spend (a ledger, kept on purpose), the organizer's run log is a per-session diagnostic
    // like the rows above it: raw answers can paraphrase what you said, so it goes with the session.
    ctx.db.run(`DELETE FROM organizer_runs WHERE session_id = ?`, [id]);
    ctx.db.run(`DELETE FROM call_runs WHERE session_id = ?`, [id]);
    ctx.db.run(`DELETE FROM tool_places WHERE session_id = ?`, [id]);
    ctx.db.run(`DELETE FROM live_pages WHERE session_id = ?`, [id]);
    ctx.db.run(`DELETE FROM notifications WHERE session_id = ?`, [id]);
    ctx.db.run(`DELETE FROM session_notification_preferences WHERE session_id = ?`, [id]);
    ctx.db.run(`DELETE FROM check_backs WHERE session_id = ?`, [id]);
    rehomeForeignTriggers(ctx, id);
    ctx.db.run(`DELETE FROM turns WHERE session_id = ?`, [id]);
    ctx.db.run(`DELETE FROM messages WHERE session_id = ?`, [id]);
    // Spend is a ledger. Deleting the session leaves the rows, with the names they were written with.
    // Work dirs opened here: the ones only this session's turns belonged to go with it. A dir a
    // handoff carried into another session outlives it and just loses the session link, the way
    // an origin does — the folder on disk is the user's either way.
    dropUnreferencedTasks(ctx, id);
    const dormant = setPlansDormant(ctx, id, "deleted", now);
    // A hold on this conversation stops reaching its plans once they no longer name it; the ones it
    // parks each keep a hold of their own (ADR 0040).
    holdPlansLeavingSession(ctx, id);
    ctx.db.run(`UPDATE tasks SET session_id = NULL WHERE session_id = ?`, [id]);
    forgetRequirementsSession(ctx, id, now);
    ctx.db.run(
      `UPDATE sessions SET origin_session_id = NULL, origin_message_id = NULL WHERE origin_session_id = ?`,
      [id],
    );
    // Memories formed here outlive the session; only the receipt they point at is gone.
    ctx.db.run(
      `UPDATE memories SET source_session_id = NULL, source_message_id = NULL WHERE source_session_id = ?`,
      [id],
    );
    deleteProjectApiMessages(ctx, id);
    ctx.db.run(`DELETE FROM agent_runs WHERE session_id = ?`, [id]);
    ctx.db.run(`DELETE FROM session_participants WHERE session_id = ?`, [id]);
    ctx.db.run(`DELETE FROM sessions WHERE id = ?`, [id]);
    return dormant;
  })();
}

/**
 * A turn in another conversation that a line here woke keeps a line to point at once this history
 * goes: your answer to a job's card, given where the card was, wakes its Bot in the job's own
 * thread on the card itself. Each such turn gets a stand-in in its own conversation that only its
 * Bot reads (`messages.bot_only`), dated as the line was. The words go with the history. Left
 * pointing here, the turn's `trigger_message_id` rolls the whole clear or delete back.
 */
function rehomeForeignTriggers(ctx: StoreContext, sessionId: string): void {
  const woken = ctx.db
    .query<{ session_id: string; bot_id: string; trigger_message_id: string; created_at: string }, [string]>(
      `SELECT DISTINCT t.session_id, t.bot_id, t.trigger_message_id, m.created_at
       FROM turns t JOIN messages m ON m.id = t.trigger_message_id
       WHERE m.session_id = ?1 AND t.session_id <> ?1`,
    )
    .all(sessionId);
  if (woken.length === 0) return;
  const body = settingsCached(ctx).locale === "en"
    ? "(The line that woke this turn is gone: its conversation was cleared or deleted.)"
    : "（唤起这一轮的那句已不在：它所在的会话被清空或删除了。）";
  for (const row of woken) {
    const standIn = insertMessage(ctx, { sessionId: row.session_id, kind: "system", author: row.bot_id, body, botOnly: true });
    ctx.db.run(`UPDATE messages SET created_at = ? WHERE id = ?`, [row.created_at, standIn.id]);
    ctx.db.run(
      `UPDATE turns SET trigger_message_id = ? WHERE trigger_message_id = ? AND session_id = ? AND bot_id = ?`,
      [standIn.id, row.trigger_message_id, row.session_id, row.bot_id],
    );
  }
  // Their routing decisions name the same line; they follow the turn they were made for.
  ctx.db.run(
    `UPDATE turn_route_decisions SET trigger_message_id = (SELECT t.trigger_message_id FROM turns t WHERE t.id = turn_route_decisions.turn_id)
     WHERE session_id <> ?1 AND trigger_message_id IN (SELECT id FROM messages WHERE session_id = ?1)`,
    [sessionId],
  );
}

/**
 * Clears a conversation's history. What you said here is kept apart from it (ADR 0040): the quotes
 * lose only the line they point at, the requirements stand as they were, and the plans it held are
 * set aside, not ended. `eraseQuotes` erases what you said here as well. Returns the plans set
 * aside, for the engine to drop what it had pending for them.
 */
export function clearSessionMessages(ctx: StoreContext, id: string, opts: { eraseQuotes?: boolean } = {}): string[] {
  sessionRow(ctx, id);
  const now = isoNow();
  return ctx.db.transaction(() => {
    cancelDelegationsForSession(ctx, { sessionId: id, now });
    ctx.db.run(
      `UPDATE profile_revisions SET message_id = NULL WHERE message_id IN (SELECT id FROM messages WHERE session_id = ?)`,
      [id],
    );
    // A stop outlives the history it was said in; only the line it points at goes (ADR 0040).
    forgetHoldLines(ctx, id);
    if (opts.eraseQuotes) eraseQuotes(ctx, quoteIdsOfSession(ctx, id), now);
    forgetQuoteSources(ctx, id, { sessionGone: false });
    // A line still waiting for the Bot's next turn here keeps its words: the next turn reads it (ADR 0040 P4a).
    forgetInboxSources(ctx, id, { sessionGone: false }, now);
    // Annotations hang on this session's messages from either end: sent here, or about a delivery here.
    ctx.db.run(`DELETE FROM annotations WHERE session_id = ? OR target_session_id = ?`, [id, id]);
    ctx.db.run(
      `DELETE FROM attachments WHERE message_id IN (SELECT id FROM messages WHERE session_id = ?)`,
      [id],
    );
    ctx.db.run(
      `DELETE FROM reactions WHERE message_id IN (SELECT id FROM messages WHERE session_id = ?)`,
      [id],
    );
    ctx.db.run(
      `DELETE FROM approvals WHERE turn_id IN (SELECT id FROM turns WHERE session_id = ?) OR message_id IN (SELECT id FROM messages WHERE session_id = ?)`,
      [id, id],
    );
    ctx.db.run(
      `DELETE FROM route_feedback WHERE turn_id IN (SELECT id FROM turns WHERE session_id = ?)`,
      [id],
    );
    // Reviews FK the turn and session; leaving them rolls the whole clear back.
    ctx.db.run(`DELETE FROM route_reviews WHERE session_id = ?`, [id]);
    ctx.db.run(`DELETE FROM route_learnings WHERE session_id = ?`, [id]);
    // Quality events and lessons outlive the history they came from (ADR 0050); only the links go.
    forgetQualitySources(ctx, id);
    forgetLessonSources(ctx, id);
    ctx.db.run(`DELETE FROM turn_route_decisions WHERE session_id = ?`, [id]);
    ctx.db.run(`DELETE FROM turn_runs WHERE session_id = ?`, [id]);
    ctx.db.run(`DELETE FROM judgements WHERE session_id = ?`, [id]);
    // Unlike spend (a ledger, kept on purpose), the organizer's run log is a per-session diagnostic
    // like the rows above it: raw answers can paraphrase what you said, so it goes with the history.
    ctx.db.run(`DELETE FROM organizer_runs WHERE session_id = ?`, [id]);
    ctx.db.run(`DELETE FROM call_runs WHERE session_id = ?`, [id]);
    ctx.db.run(`DELETE FROM tool_places WHERE session_id = ?`, [id]);
    ctx.db.run(`DELETE FROM live_pages WHERE session_id = ?`, [id]);
    ctx.db.run(`DELETE FROM notifications WHERE session_id = ?`, [id]);
    // The jobs end with the history, so nobody comes back to them later.
    voidCheckBacks(ctx, { sessionId: id }, now);
    rehomeForeignTriggers(ctx, id);
    ctx.db.run(`DELETE FROM turns WHERE session_id = ?`, [id]);
    ctx.db.run(`DELETE FROM messages WHERE session_id = ?`, [id]);
    // Dirs nothing else belongs to go; the plans left are set aside, not ended.
    dropUnreferencedTasks(ctx, id);
    const dormant = setPlansDormant(ctx, id, "cleared", now);
    // The directs this session spawned keep their source; only the message to jump to is gone.
    ctx.db.run(`UPDATE sessions SET origin_message_id = NULL WHERE origin_session_id = ?`, [id]);
    ctx.db.run(`UPDATE memories SET source_message_id = NULL WHERE source_session_id = ?`, [id]);
    ctx.db.run(`UPDATE sessions SET last_read_at = ?, updated_at = ? WHERE id = ?`, [now, now, id]);
    // A project session starts over in its directory (ADR 0095): its agent's next run is a new session.
    deleteProjectApiMessages(ctx, id);
    ctx.db.run(`DELETE FROM agent_runs WHERE session_id = ?`, [id]);
    ctx.db.run(`UPDATE sessions SET project_agent_session = NULL, project_source = NULL, project_context = NULL WHERE id = ? AND kind = 'project'`, [id]);
    // Its consultants (ADR 0116) start over with it: the switch's note would hand the old ones back.
    for (const consultant of consultantsOf(ctx, id)) deleteSession(ctx, consultant, { eraseQuotes: false });
    return dormant;
  })();
}

export function addMember(ctx: StoreContext, sessionId: string, botId: string): SessionDetail {
  const session = sessionRow(ctx, sessionId);
  if (session.kind !== "group") {
    throw new HttpError(422, "invalid_args", "only groups have members you can add");
  }
  aliveBot(ctx, botId);
  const existing = ctx.db
    .query<ParticipantRow, [string, string]>(
      `SELECT * FROM session_participants WHERE session_id = ? AND member = ?`,
    )
    .get(sessionId, botId);
  const now = isoNow();
  if (!existing) {
    ctx.db.run(
      `INSERT INTO session_participants (session_id, member, joined_at, left_at) VALUES (?, ?, ?, NULL)`,
      [sessionId, botId, now],
    );
  } else if (existing.left_at) {
    ctx.db.run(
      `UPDATE session_participants SET left_at = NULL, joined_at = ? WHERE session_id = ? AND member = ?`,
      [now, sessionId, botId],
    );
  }
  touchSession(ctx, sessionId, now);
  return getSession(ctx, sessionId);
}

export function removeMember(ctx: StoreContext, sessionId: string, botId: string): SessionDetail {
  const session = sessionRow(ctx, sessionId);
  if (session.kind !== "group") {
    throw new HttpError(422, "invalid_args", "only groups have members you can remove");
  }
  if (botId === USER_MEMBER) {
    throw new HttpError(422, "invalid_args", "you stay in every group");
  }
  const existing = ctx.db
    .query<ParticipantRow, [string, string]>(
      `SELECT * FROM session_participants WHERE session_id = ? AND member = ?`,
    )
    .get(sessionId, botId);
  if (!existing || existing.left_at) {
    throw new HttpError(404, "not_found", "member not in this group");
  }
  const presentBots = ctx.db
    .query<{ n: number }, [string]>(
      `SELECT COUNT(*) AS n FROM session_participants
       WHERE session_id = ? AND member != 'user' AND left_at IS NULL`,
    )
    .get(sessionId);
  if ((presentBots?.n ?? 0) <= 2) {
    throw new HttpError(422, "invalid_args", "a group needs at least two bots");
  }
  const now = isoNow();
  ctx.db.run(
    `UPDATE session_participants SET left_at = ? WHERE session_id = ? AND member = ?`,
    [now, sessionId, botId],
  );
  touchSession(ctx, sessionId, now);
  return getSession(ctx, sessionId);
}

export function listParticipants(ctx: StoreContext, sessionId: string): SessionParticipant[] {
  return ctx.db
    .query<ParticipantRow, [string]>(
      `SELECT * FROM session_participants WHERE session_id = ? ORDER BY joined_at ASC`,
    )
    .all(sessionId)
    .map((p) => ({ member: p.member, joined_at: p.joined_at, left_at: p.left_at }));
}

export function presentParticipants(ctx: StoreContext, sessionId: string): SessionParticipant[] {
  return listParticipants(ctx, sessionId).filter((p) => p.left_at === null);
}

export function presentBotIds(ctx: StoreContext, sessionId: string): string[] {
  return presentParticipants(ctx, sessionId)
    .map((p) => p.member)
    .filter((m) => m !== USER_MEMBER);
}

export function findDirectSession(
  ctx: StoreContext,
  memberA: string,
  memberB: string,
): SessionDetail | null {
  const row = ctx.db
    .query<SessionRow, [string, string]>(
      `SELECT s.* FROM sessions s
       JOIN session_participants p1
         ON p1.session_id = s.id AND p1.member = ? AND p1.left_at IS NULL
       JOIN session_participants p2
         ON p2.session_id = s.id AND p2.member = ? AND p2.left_at IS NULL
       WHERE s.kind = 'direct'
         AND (
           SELECT COUNT(*) FROM session_participants p
           WHERE p.session_id = s.id AND p.left_at IS NULL
         ) = 2
       ORDER BY s.created_at ASC, s.id ASC
       LIMIT 1`,
    )
    .get(memberA, memberB);
  return row ? getSession(ctx, row.id) : null;
}

export function createDirect(ctx: StoreContext, memberA: string, memberB: string): SessionDetail {
  if (memberA === memberB) {
    throw new HttpError(422, "invalid_args", "a direct session needs two different members");
  }
  // You keep one direct per Bot. Two Bots open one per trigger instead, so that door is shut
  // here rather than re-opened by a future caller reaching for the nearest function.
  if (memberA !== USER_MEMBER && memberB !== USER_MEMBER) {
    throw new HttpError(422, "invalid_args", "a Bot↔Bot direct opens per trigger; use createBotDirect");
  }
  const existing = findDirectSession(ctx, memberA, memberB);
  if (existing) return existing;
  if (memberA !== USER_MEMBER) aliveBot(ctx, memberA);
  if (memberB !== USER_MEMBER) aliveBot(ctx, memberB);
  const now = isoNow();
  const sessionId = ulid();
  ctx.db.transaction(() => {
    ctx.db.run(
      `INSERT INTO sessions (id, kind, name, last_read_at, created_at, updated_at) VALUES (?, 'direct', NULL, ?, ?, ?)`,
      [sessionId, now, now, now],
    );
    ctx.db.run(
      `INSERT INTO session_participants (session_id, member, joined_at, left_at) VALUES (?, ?, ?, NULL)`,
      [sessionId, memberA, now],
    );
    ctx.db.run(
      `INSERT INTO session_participants (session_id, member, joined_at, left_at) VALUES (?, ?, ?, NULL)`,
      [sessionId, memberB, now],
    );
  })();
  return getSession(ctx, sessionId);
}

function findDirectByOrigin(
  ctx: StoreContext,
  botA: string,
  botB: string,
  originMessageId: string,
): SessionDetail | null {
  const row = ctx.db
    .query<SessionRow, [string, string, string]>(
      `SELECT s.* FROM sessions s
       JOIN session_participants p1
         ON p1.session_id = s.id AND p1.member = ? AND p1.left_at IS NULL
       JOIN session_participants p2
         ON p2.session_id = s.id AND p2.member = ? AND p2.left_at IS NULL
       WHERE s.kind = 'direct'
         AND s.origin_message_id = ?
         AND (
           SELECT COUNT(*) FROM session_participants p
           WHERE p.session_id = s.id AND p.left_at IS NULL
         ) = 2
       ORDER BY s.created_at ASC, s.id ASC
       LIMIT 1`,
    )
    .get(botA, botB, originMessageId);
  return row ? getSession(ctx, row.id) : null;
}

/**
 * A Bot↔Bot direct is one session per trigger, not one thread per pair: each time a Bot opens
 * one it gets a fresh session stamped with the message that set it off, and the entry point to
 * it hangs under that message.
 *
 * Asking twice off the same trigger returns the one already open, so a Bot that calls the tool
 * twice in a turn — or retries it — does not litter the sidebar with duplicates.
 */
export function createBotDirect(
  ctx: StoreContext,
  botA: string,
  botB: string,
  origin: { sessionId: string; messageId: string } | null,
): SessionDetail {
  if (botA === botB) {
    throw new HttpError(422, "invalid_args", "a direct session needs two different members");
  }
  if (botA === USER_MEMBER || botB === USER_MEMBER) {
    throw new HttpError(422, "invalid_args", "createBotDirect takes two bots");
  }
  aliveBot(ctx, botA);
  aliveBot(ctx, botB);
  const again = origin ? findDirectByOrigin(ctx, botA, botB, origin.messageId) : null;
  if (again) return again;
  const now = isoNow();
  const sessionId = ulid();
  ctx.db.transaction(() => {
    ctx.db.run(
      `INSERT INTO sessions
         (id, kind, name, last_read_at, origin_session_id, origin_message_id, created_at, updated_at)
       VALUES (?, 'direct', NULL, ?, ?, ?, ?, ?)`,
      [sessionId, now, origin?.sessionId ?? null, origin?.messageId ?? null, now, now],
    );
    for (const member of [botA, botB]) {
      ctx.db.run(
        `INSERT INTO session_participants (session_id, member, joined_at, left_at) VALUES (?, ?, ?, NULL)`,
        [sessionId, member, now],
      );
    }
  })();
  return getSession(ctx, sessionId);
}

export function unreadCount(ctx: StoreContext, sessionId: string): number {
  sessionRow(ctx, sessionId);
  const row = ctx.db
    .query<{ n: number }, [string, string]>(
      `SELECT COUNT(*) AS n
       FROM messages m
       JOIN sessions s ON s.id = m.session_id
       WHERE m.session_id = ?
         AND m.kind != 'profile_change'
         AND ${notBotOnlyLine("m")}
         AND m.author != ?
         AND (
           (s.read_through_seq > 0 AND m.message_seq > s.read_through_seq)
           OR (s.read_through_seq = 0 AND (s.last_read_at IS NULL OR m.created_at > s.last_read_at))
         )`,
    )
    .get(sessionId, USER_MEMBER);
  return row?.n ?? 0;
}

function unreadCountsBySession(ctx: StoreContext, visible: readonly SessionRow[]): Map<string, number> {
  const out = new Map<string, number>();
  if (visible.length === 0) return out;
  // Separate range-seek queries avoid SQLite OR-disjunction full-table scans:
  // `read_through_seq > 0` seeks `messages_session_seq`, `last_read_at` seeks `messages_session_created`.
  const bySeq = ctx.db.query<{ n: number }, [string, number, string]>(
    `SELECT COUNT(*) AS n FROM messages
     WHERE session_id = ? AND message_seq > ?
       AND kind != 'profile_change' AND ${notBotOnlyLine()} AND author != ?`,
  );
  const byTime = ctx.db.query<{ n: number }, [string, string, string]>(
    `SELECT COUNT(*) AS n FROM messages
     WHERE session_id = ? AND created_at > ?
       AND kind != 'profile_change' AND ${notBotOnlyLine()} AND author != ?`,
  );
  const byAll = ctx.db.query<{ n: number }, [string, string]>(
    `SELECT COUNT(*) AS n FROM messages
     WHERE session_id = ? AND kind != 'profile_change' AND ${notBotOnlyLine()} AND author != ?`,
  );
  for (const s of visible) {
    const readThrough = s.read_through_seq ?? 0;
    const row = readThrough > 0
      ? bySeq.get(s.id, readThrough, USER_MEMBER)
      : s.last_read_at !== null
        ? byTime.get(s.id, s.last_read_at, USER_MEMBER)
        : byAll.get(s.id, USER_MEMBER);
    if (row && row.n > 0) out.set(s.id, row.n);
  }
  return out;
}
