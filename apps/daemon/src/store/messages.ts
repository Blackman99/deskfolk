import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { basename, extname, join, posix, win32 } from "node:path";
import {
  FILE_DROP_SESSION_ID,
  FILEDROP_DESKTOP_RECEIVER,
  USER_MEMBER,
  isHiddenTranscriptKind,
  normalizeOriginDevice,
  type AskAnswer,
  type AskSpec,
  type Attachment,
  type Message,
  type MessageControl,
  type Reaction,
} from "@real-bot/protocol";
import { attachmentMime } from "../artifact-mime";
import { askAnswerText, readAskAnswer, readAskSpec } from "../ask";
import { HttpError } from "../errors";
import { isoNow, ulid } from "../ids";
import { ensureReplyMention } from "../mentions";
import { classifyBotMessage } from "../notification-policy";
import { classifyPath, createMemoizedPathHost, type PathHost } from "../workspace-paths";
import { prepareFile, commitPreparedFile, discardFile, type FileCommit } from "./files";
import { getBot, listBots } from "./bots";
import { notBotOnlyLine } from "./check-backs";
import { messageDeliveries, messageDelivery } from "./inbox";
import { seedFileDropCursorsOnPost } from "./filedrop-cursors";
import { markLineFromMail } from "./mail-taint";
import { createNotification } from "./notifications";
import { recordQuote } from "./quotes";
import {
  clampLimit,
  cursorId,
  cursorTime,
  isPresent,
  messageRow,
  requireString,
  sessionRow,
  statOrMissing,
  touchSession,
  workspacePath,
  type AttachmentRow,
  type MessageRow,
  type StoreContext,
} from "./shared";
import { taskOfTurn } from "./tasks";
import { filingsOfMessage, filingsOfMessages } from "./filing";

export type AttachmentInput = {
  originalFilename: string;
  buffer: Uint8Array | Buffer;
  staged?: FileCommit;
};

/** Body bytes per page, well inside the remote link's one-megabyte logical message. */
export const MESSAGE_PAGE_BYTES = 256 * 1024;

export function listMessages(
  ctx: StoreContext,
  sessionId: string,
  opts: { cursor?: string | null; limit?: number } = {},
): { items: Message[]; next: string | null } {
  sessionRow(ctx, sessionId);
  const limit = clampLimit(opts.limit);
  const cursor = opts.cursor ?? null;
  const rows = cursor
    ? ctx.db
        .query<MessageRow, [string, string, string, string, number]>(
          `SELECT * FROM messages
           WHERE session_id = ? AND kind != 'profile_change' AND ${notBotOnlyLine()}
             AND (created_at < ? OR (created_at = ? AND id < ?))
           ORDER BY created_at DESC, id DESC
           LIMIT ?`,
        )
        .all(sessionId, cursorTime(cursor), cursorTime(cursor), cursorId(cursor), limit + 1)
    : ctx.db
        .query<MessageRow, [string, number]>(
          `SELECT * FROM messages
           WHERE session_id = ? AND kind != 'profile_change' AND ${notBotOnlyLine()}
           ORDER BY created_at DESC, id DESC LIMIT ?`,
        )
        .all(sessionId, limit + 1);
  const page = rows.slice(0, limit);
  // A page also has to fit the remote link, which carries one response as a single logical
  // message of at most a megabyte. Bodies are the only part that grows without bound, so the
  // page stops once they pass the budget and the cursor picks up from there — a conversation of
  // very long messages arrives in more, smaller pages instead of failing to arrive at all.
  let bytes = 0;
  let kept = page.length;
  for (let i = 0; i < page.length; i++) {
    bytes += page[i]!.body.length;
    if (bytes >= MESSAGE_PAGE_BYTES && i + 1 < page.length) {
      kept = i + 1;
      break;
    }
  }
  const window = page.slice(0, kept);
  const last = window[window.length - 1];
  const more = rows.length > limit || kept < page.length;
  const next = more && last ? `${last.created_at}|${last.id}` : null;
  const items = hydrateMessages(ctx, window);
  return { items, next };
}

export function postMessage(
  ctx: StoreContext,
  sessionId: string,
  input: {
    body: string;
    parent_id?: string | null;
    attachments?: AttachmentInput[];
    paths?: string[];
    origin_device?: string | null;
    origin_name?: string | null;
  },
): Message {
  // Refuse before staging: a post that is not allowed must not put its files anywhere, even briefly.
  assertUserMayPost(ctx, sessionId);
  const paths = workspaceRefs(ctx, input.paths ?? []);
  const nested = ctx.db.inTransaction;
  if (!nested) prepareAttachments(ctx, input.attachments ?? []);
  try { return ctx.tx.run(() => postMessageRows(ctx, sessionId, { ...input, paths })); }
  finally { if (!nested) for (const att of input.attachments ?? []) if (att.staged) discardFile(ctx, att.staged); }
}

/**
 * Files you point at that are already in the workspace — dragged in from the file tree. They go
 * on the message as they are, the way a Bot's handed-over files do: no copy, nothing in `inbox/`.
 * Only a path inside the workspace is taken, and it is stored the way the workspace spells it.
 */
function workspaceRefs(ctx: StoreContext, inputs: readonly string[]): string[] {
  if (inputs.length === 0) return [];
  const root = workspacePath(ctx);
  if (!root) throw new HttpError(422, "invalid_args", "there is no workspace to point into");
  const paths: string[] = [];
  for (const input of inputs) {
    let rel: string | null = null;
    try {
      const classified = classifyPath(root, input);
      if (classified.zone === "inside" && classified.rel !== ".") rel = classified.rel;
    } catch { /* unreadable reads as outside */ }
    if (rel === null) throw new HttpError(422, "invalid_args", "path is outside the workspace");
    if (!paths.includes(rel)) paths.push(rel);
  }
  return paths;
}

/**
 * This is the user's own write — every route that posts as the user lands here. A Bot↔Bot
 * direct is theirs to read, not to join.
 */
export function assertUserMayPost(ctx: StoreContext, sessionId: string): void {
  sessionRow(ctx, sessionId);
  if (!isPresent(ctx, sessionId, USER_MEMBER)) {
    throw new HttpError(403, "not_a_member", "you are not in this session");
  }
}

function resolveOriginName(ctx: StoreContext, originDevice: string | null, explicit?: string | null): string | null {
  if (!originDevice || originDevice === FILEDROP_DESKTOP_RECEIVER) return null;
  if (explicit && explicit.trim()) return explicit.trim();
  const row = ctx.db.query<{ name: string | null }, [string]>(`SELECT name FROM remote_devices WHERE device_id = ?`).get(originDevice);
  return row?.name?.trim() || null;
}

function postMessageRows(
  ctx: StoreContext,
  sessionId: string,
  input: {
    body: string;
    parent_id?: string | null;
    attachments?: AttachmentInput[];
    paths: string[];
    origin_device?: string | null;
    origin_name?: string | null;
  },
): Message {
  assertUserMayPost(ctx, sessionId);
  const parentId = input.parent_id ?? null;
  const parent = parentId ? requireMainParent(ctx, sessionId, parentId) : null;
  const body = withReplyMention(ctx, requireString("body", input.body), parent, USER_MEMBER);
  const now = isoNow();
  const id = ulid();
  const originDevice = input.origin_device ? normalizeOriginDevice(input.origin_device) : null;
  const originName = resolveOriginName(ctx, originDevice, input.origin_name);
  ctx.db.run(
    `INSERT INTO messages (id, session_id, turn_id, parent_id, kind, author, body, source_turn_id, origin_device, origin_name, created_at)
     VALUES (?, ?, NULL, ?, 'user', ?, ?, NULL, ?, ?, ?)`,
    [id, sessionId, parentId, USER_MEMBER, body, originDevice, originName, now],
  );
  markLineFromMail(ctx, { id, body });
  // Your words are kept in the same write (ADR 0040), and outlive the transcript. The file drop has
  // no Bot, so nothing said there is asked of anyone.
  if (sessionId === FILE_DROP_SESSION_ID) seedFileDropCursorsOnPost(ctx, id, originDevice);
  else recordQuote(ctx, { via: "message", body, messageId: id, sessionId, now });

  if (input.attachments && input.attachments.length > 0) {
    for (const att of input.attachments) {
      if (!att.staged) throw new Error("attachment must be staged before transaction");
      if (realpathSync(workspacePath(ctx) || ctx.inboxRoot) !== att.staged.root) throw new HttpError(409, "conflict", "workspace changed during upload");
      commitPreparedFile(ctx, att.staged);
      const targetName = basename(att.staged.final_rel);
      const workspaceRelpath = att.staged.final_rel;
      const attId = ulid();
      const attNow = isoNow();
      ctx.db.run(
        `INSERT INTO attachments (id, message_id, workspace_relpath, original_filename, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        [attId, id, workspaceRelpath, att.originalFilename || targetName, attNow],
      );
    }
  }
  if (input.paths.length > 0) insertPathAttachments(ctx, id, input.paths, isoNow());

  touchSession(ctx, sessionId, now);
  return hydrateMessage(ctx, ctx.db.query<MessageRow, [string]>(`SELECT * FROM messages WHERE id = ?`).get(id)!);
}

/**
 * Whether a system line from `author` would only say again the last line you can see where it would
 * go — the newest listed line of the main conversation, or of the thread under `parentId` — while
 * that line still offers its Continue. On 2026-11-10 视频导演 ran out of usage and every wake after
 * that failed at once, each with its own 「这一轮没写完：Claude 的用量额度用完了（…重置）」 — ten
 * in a row, with nothing between them. A line already continued (by your press, or the supervisor's)
 * is not one to fall back on: the failure of that Continue shows, with a Continue of its own.
 */
export function repeatsLastLine(ctx: StoreContext, input: { sessionId: string; parentId: string | null; author: string; body: string }): boolean {
  const last = ctx.db.query<{ kind: string; author: string; body: string; source_turn_id: string | null }, [string, string | null]>(
    `SELECT kind, author, body, source_turn_id FROM messages
     WHERE session_id = ? AND parent_id IS ? AND kind != 'profile_change' AND withdrawn_at IS NULL AND ${notBotOnlyLine()}
     ORDER BY created_at DESC, id DESC LIMIT 1`,
  ).get(input.sessionId, input.parentId);
  return last?.kind === "system" && last.author === input.author && last.body === input.body && last.source_turn_id === null;
}

export function insertMessage(
  ctx: StoreContext,
  input: {
    sessionId: string;
    turnId?: string | null;
    parentId?: string | null;
    kind: Message["kind"];
    author: string;
    body: string;
    sourceTurnId?: string | null;
    paths?: string[];
    /** The choices on a question; only an `ask` carries them. */
    ask?: AskSpec | null;
    /** Set on a 进度询问 status line: kept out of every Bot's context window and the organizer's payload. */
    hiddenFromBots?: boolean;
    /** On the app's receipt, its status answer about your stops, or its answer to a 进度询问. */
    control?: MessageControl | null;
    /**
     * A line only the Bot it wakes reads, like a check-back's own line: the note stopped work opens
     * again on once you lift the stop (ADR 0041). Nothing lists it but the woken turn's context.
     */
    botOnly?: boolean;
  },
): Message {
  sessionRow(ctx, input.sessionId);
  const parentId = input.parentId ?? null;
  const parent = parentId ? requireMainParent(ctx, input.sessionId, parentId) : null;
  const body =
    input.kind === "bot" || input.kind === "user"
      ? withReplyMention(ctx, input.body, parent, input.author)
      : input.body;
  const now = isoNow();
  const id = ulid();
  // A message a turn produced belongs to that turn's plan and ticket, which is what carries the
  // work dir across a handoff: the woken turn reads it off this row's turn.
  const lineage = input.turnId
    ? ctx.db
        .query<{ task_id: string | null; ticket_id: string | null }, [string]>(
          `SELECT task_id, ticket_id FROM turns WHERE id = ?`,
        )
        .get(input.turnId)
    : null;
  ctx.db.run(
    `INSERT INTO messages (id, session_id, turn_id, parent_id, kind, author, body, source_turn_id, task_id, ticket_id, ask_spec, hidden_from_bots, control, bot_only, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.sessionId,
      input.turnId ?? null,
      parentId,
      input.kind,
      input.author,
      body,
      input.sourceTurnId ?? null,
      lineage?.task_id ?? null,
      lineage?.ticket_id ?? null,
      input.kind === "ask" && input.ask ? JSON.stringify(input.ask) : null,
      input.hiddenFromBots ? 1 : 0,
      input.control ? JSON.stringify(input.control) : null,
      input.botOnly ? 1 : 0,
      now,
    ],
  );
  markLineFromMail(ctx, { id, turnId: input.turnId ?? null, body });
  if (input.paths && input.paths.length > 0) {
    insertPathAttachments(ctx, id, input.paths, now);
  }
  if (input.kind === "bot") {
    const session = sessionRow(ctx, input.sessionId);
    const isUserPresent = Boolean(
      ctx.db
        .query(
          "SELECT 1 FROM session_participants WHERE session_id = ? AND member = ? AND left_at IS NULL",
        )
        .get(input.sessionId, USER_MEMBER),
    );
    let triggerAuthor: string | null = null;
    let isRoutineRoot = false;
    let turnIdForNotif: string | null = null;
    const effectiveTurnId = input.turnId ?? input.sourceTurnId;
    if (effectiveTurnId) {
      const turn = ctx.db
        .query<{ id: string; trigger_message_id: string; routine_id: string | null }, [string]>(
          "SELECT id, trigger_message_id, routine_id FROM turns WHERE id = ?",
        )
        .get(effectiveTurnId);
      if (turn) {
        turnIdForNotif = turn.id;
        isRoutineRoot = Boolean(turn.routine_id);
        if (session.kind === "group") {
          const triggerMsg = ctx.db
            .query<{ author: string }, [string]>("SELECT author FROM messages WHERE id = ?")
            .get(turn.trigger_message_id);
          triggerAuthor = triggerMsg?.author ?? null;
        }
      }
    }
    const parentAuthor = session.kind === "group" ? (parent?.author ?? null) : null;
    const rosterNames =
      session.kind === "group"
        ? ctx.db
            .query<{ name: string }, []>("SELECT name FROM bots WHERE deleted_at IS NULL")
            .all()
            .map((b) => b.name)
        : [];

    const category = classifyBotMessage({
      kind: input.kind,
      body,
      author: input.author,
      sessionKind: session.kind as "direct" | "group",
      isUserPresent,
      triggerAuthor,
      parentAuthor,
      rosterNames,
      isRoutineRoot,
    });

    if (category) {
      createNotification(ctx, {
        semantic_key: `reply:${id}`,
        kind: category,
        session_id: input.sessionId,
        message_id: id,
        turn_id: turnIdForNotif,
        created_at: now,
        action_state: "none",
      });
    }
  }
  touchSession(ctx, input.sessionId, now);
  return getMessage(ctx, id);
}

export function getMessage(ctx: StoreContext, id: string): Message {
  return hydrateMessage(ctx, messageRow(ctx, id));
}

/**
 * A session's transcript for a Bot to read: what `context.ts` builds turns, judgements and composer
 * suggestions from. A 进度询问 status line is left out here (but not from `listMessages`, search or
 * unread — you can see it, a Bot never does) the same way a check-back's own note is: it is the
 * app answering you, not something said in the conversation.
 */
export function listMainMessages(ctx: StoreContext, sessionId: string, limit: number): Message[] {
  sessionRow(ctx, sessionId);
  const rows = ctx.db
    .query<MessageRow, [string, number]>(
      `SELECT * FROM messages
       WHERE session_id = ? AND kind != 'profile_change' AND hidden_from_bots = 0 AND ${notBotOnlyLine()}
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`,
    )
    .all(sessionId, limit);
  return hydrateMessages(ctx, rows);
}

export function requireMainParent(ctx: StoreContext, sessionId: string, parentId: string): MessageRow {
  const parent = ctx.db
    .query<MessageRow, [string]>(`SELECT * FROM messages WHERE id = ?`)
    .get(parentId);
  if (!parent || parent.session_id !== sessionId) {
    throw new HttpError(422, "invalid_args", "parent_id must be a message in this session");
  }
  if (parent.parent_id) {
    throw new HttpError(422, "invalid_args", "threads are one level deep");
  }
  return parent;
}

export function withReplyMention(
  ctx: StoreContext,
  body: string,
  parent: MessageRow | null,
  selfAuthor: string,
): string {
  if (!parent || parent.author === USER_MEMBER) return body;
  let parentName: string | null = null;
  try {
    parentName = getBot(ctx, parent.author).name;
  } catch {
    parentName = null;
  }
  return ensureReplyMention(body, {
    parentAuthor: parent.author,
    parentName,
    selfAuthor,
    rosterNames: listBots(ctx).map((b) => b.name),
  });
}

export function listThreadMessages(ctx: StoreContext, parentId: string): Message[] {
  const parent = getMessage(ctx, parentId);
  const replies = hydrateMessages(
    ctx,
    ctx.db
      .query<MessageRow, [string]>(
        `SELECT * FROM messages WHERE parent_id = ? ORDER BY created_at ASC, id ASC`,
      )
      .all(parentId),
  ).filter((m) => !isHiddenTranscriptKind(m.kind));
  return isHiddenTranscriptKind(parent.kind) ? replies : [parent, ...replies];
}

export function putReaction(ctx: StoreContext, messageId: string, emoji: string): void {
  messageRow(ctx, messageId);
  const now = isoNow();
  ctx.db.run(
    `INSERT OR IGNORE INTO reactions (message_id, actor, emoji, created_at) VALUES (?, ?, ?, ?)`,
    [messageId, USER_MEMBER, emoji, now],
  );
}

export function deleteReaction(ctx: StoreContext, messageId: string, emoji: string): void {
  messageRow(ctx, messageId);
  ctx.db.run(`DELETE FROM reactions WHERE message_id = ? AND actor = ? AND emoji = ?`, [
    messageId,
    USER_MEMBER,
    emoji,
  ]);
}

export function getAttachment(ctx: StoreContext, id: string): Attachment {
  const row = ctx.db.query<AttachmentRow, [string]>(`SELECT * FROM attachments WHERE id = ?`).get(id);
  if (!row) throw new HttpError(404, "not_found", "attachment not found");
  return hydrateAttachment(ctx, row);
}

/**
 * On-disk location for an attachment that is still allowed to be read.
 * Workspace-relative paths must stay inside the workspace. Inbox copies
 * without a workspace still live under Application Support.
 */
export function resolveAttachmentLocation(
  ctx: StoreContext,
  relpath: string,
): { abs: string; isDir: boolean } | null {
  const root = workspacePath(ctx);
  if (root) {
    try {
      const classified = classifyPath(root, relpath);
      if (classified.zone !== "inside") return null;
      return statOrMissing(classified.abs);
    } catch { return null; }
  }
  try {
    const inbox = classifyPath(ctx.inboxRoot, "inbox");
    const classified = classifyPath(ctx.inboxRoot, relpath);
    if (inbox.zone !== "inside" || classified.zone !== "inside") return null;
    // Compared as paths under the same root, which are `/`-separated on every platform.
    if (inbox.rel === ".") return null;
    if (classified.rel !== inbox.rel && !classified.rel.startsWith(`${inbox.rel}/`)) return null;
    return statOrMissing(classified.abs);
  } catch { return null; }
}

export function getAttachmentFilePath(ctx: StoreContext, attachment: Attachment): string {
  const located = resolveAttachmentLocation(ctx, attachment.workspace_relpath);
  if (located) return located.abs;
  throw new HttpError(404, "not_found", "attachment is outside its permitted root");
}

export function insertPathAttachments(
  ctx: StoreContext,
  messageId: string,
  paths: string[],
  now: string,
): void {
  for (const rel of paths) {
    const filename = rel === "." ? "." : basename(rel) || rel;
    ctx.db.run(
      `INSERT INTO attachments (id, message_id, workspace_relpath, original_filename, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [ulid(), messageId, rel, filename, now],
    );
  }
}

/** A file commit that has not landed yet: the path is taken, its bytes still sit at `temp_rel`. */
function stagedCommit(ctx: StoreContext, relpath: string): { temp_rel: string; root: string } | null {
  const root = workspacePath(ctx) || ctx.inboxRoot;
  return ctx.db
    .query<{ temp_rel: string; root: string }, [string, string]>("SELECT temp_rel, root FROM file_commits WHERE root = ? AND final_rel = ?")
    .get(root, relpath) ?? null;
}

/** The same answer an attachment's `exists` gives, for a path that is only known as cited. */
export function citedPathExists(ctx: StoreContext, relpath: string): boolean {
  const located = resolveAttachmentLocation(ctx, relpath);
  if (located && existsSync(located.abs)) return true;
  return stagedCommit(ctx, relpath) !== null;
}

type ResolvedAttachmentStat = { exists: boolean; is_dir: boolean; size: number | null };

function statAttachmentPath(
  wsRoot: string | null,
  inboxRoot: string,
  relpath: string,
  cache?: Map<string, ResolvedAttachmentStat>,
  pathHost?: PathHost,
): ResolvedAttachmentStat {
  const hit = cache?.get(relpath);
  if (hit) return hit;
  let abs: string | null = null;
  if (wsRoot) {
    try {
      const classified = classifyPath(wsRoot, relpath, pathHost);
      if (classified.zone === "inside") abs = classified.abs;
    } catch { /* unreadable */ }
  } else {
    try {
      const inbox = classifyPath(inboxRoot, "inbox", pathHost);
      const classified = classifyPath(inboxRoot, relpath, pathHost);
      if (inbox.zone === "inside" && classified.zone === "inside" && inbox.rel !== "." && (classified.rel === inbox.rel || classified.rel.startsWith(`${inbox.rel}/`))) {
        abs = classified.abs;
      }
    } catch { /* unreadable */ }
  }
  let res: ResolvedAttachmentStat = { exists: false, is_dir: false, size: null };
  if (abs) {
    try {
      const st = statSync(abs);
      res = { exists: true, is_dir: st.isDirectory(), size: st.size };
    } catch {
      res = { exists: false, is_dir: false, size: null };
    }
  }
  cache?.set(relpath, res);
  return res;
}

export function hydrateAttachment(ctx: StoreContext, row: AttachmentRow): Attachment {
  const wsRoot = workspacePath(ctx);
  let { exists, is_dir, size } = statAttachmentPath(wsRoot, ctx.inboxRoot, row.workspace_relpath);
  if (!exists) {
    const staged = stagedCommit(ctx, row.workspace_relpath);
    if (staged) {
      size = statSync(join(staged.root, staged.temp_rel)).size;
      exists = true;
    }
  }
  return {
    ...row,
    exists,
    is_dir,
    size,
    mime: attachmentMime(row.original_filename, row.workspace_relpath),
  };
}

function hydrateAttachmentsBatch(ctx: StoreContext, rows: AttachmentRow[]): Map<string, Attachment[]> {
  const out = new Map<string, Attachment[]>();
  if (rows.length === 0) return out;
  const wsRoot = workspacePath(ctx);
  const statCache = new Map<string, ResolvedAttachmentStat>();
  const pathHost = createMemoizedPathHost();
  const missingRelpaths = new Set<string>();
  const prelim = rows.map((row) => {
    const st = statAttachmentPath(wsRoot, ctx.inboxRoot, row.workspace_relpath, statCache, pathHost);
    if (!st.exists) missingRelpaths.add(row.workspace_relpath);
    return { row, st };
  });
  const stagedMap = new Map<string, { temp_rel: string; root: string }>();
  if (missingRelpaths.size > 0) {
    const root = wsRoot || ctx.inboxRoot;
    const rels = [...missingRelpaths];
    const marks = rels.map(() => "?").join(", ");
    const stagedRows = ctx.db
      .query<{ final_rel: string; temp_rel: string; root: string }, string[]>(
        `SELECT final_rel, temp_rel, root FROM file_commits WHERE root = ? AND final_rel IN (${marks})`,
      )
      .all(root, ...rels);
    for (const sr of stagedRows) stagedMap.set(sr.final_rel, { temp_rel: sr.temp_rel, root: sr.root });
  }
  for (const { row, st } of prelim) {
    let { exists, is_dir, size } = st;
    if (!exists) {
      const staged = stagedMap.get(row.workspace_relpath);
      if (staged) {
        size = statSync(join(staged.root, staged.temp_rel)).size;
        exists = true;
      }
    }
    const list = out.get(row.message_id) ?? [];
    list.push({
      ...row,
      exists,
      is_dir,
      size,
      mime: attachmentMime(row.original_filename, row.workspace_relpath),
    });
    out.set(row.message_id, list);
  }
  return out;
}

/**
 * Batch-hydrates a list of message rows in O(1) SQL queries instead of N+1 per-row queries
 * (attachments, reactions, filings, user delivery, and staged file commits).
 */
export function hydrateMessages(ctx: StoreContext, rows: MessageRow[]): Message[] {
  if (rows.length === 0) return [];
  if (rows.length === 1) return [hydrateMessage(ctx, rows[0]!)];
  const ids = rows.map((r) => r.id);
  const marks = ids.map(() => "?").join(", ");
  const attRows = ctx.db
    .query<AttachmentRow, string[]>(`SELECT * FROM attachments WHERE message_id IN (${marks})`)
    .all(...ids);
  const attachmentsByMsg = hydrateAttachmentsBatch(ctx, attRows);
  const reactionRows = ctx.db
    .query<Reaction, string[]>(`SELECT * FROM reactions WHERE message_id IN (${marks})`)
    .all(...ids);
  const reactionsByMsg = new Map<string, Reaction[]>();
  for (const r of reactionRows) {
    const list = reactionsByMsg.get(r.message_id) ?? [];
    list.push(r);
    reactionsByMsg.set(r.message_id, list);
  }
  const filedIds = rows.filter((r) => r.filing_state).map((r) => r.id);
  const filingsByMsg = filedIds.length > 0 ? filingsOfMessages(ctx, filedIds) : new Map();
  const userRows = rows.filter((r) => r.kind === "user");
  const deliveriesByMsg = userRows.length > 0 ? messageDeliveries(ctx, userRows) : new Map();

  return rows.map((row) => {
    const attachments = attachmentsByMsg.get(row.id) ?? [];
    const reactions = reactionsByMsg.get(row.id) ?? [];
    const {
      ask_spec, ask_answer, hidden_from_bots: _hiddenFromBots, bot_only: _botOnly, control,
      filing_state, filing_candidates: _candidates, filing_reading: _reading, edited_at, taken_as, withdrawn_at,
      origin_device, origin_name, ...base
    } = row;
    const filings = filing_state
      ? (filingsByMsg.get(row.id) ?? []).map((filing: { taskId: string; ticketId: string | null; partKey: string | null; filedBy: string; strength: string; isPrimary: boolean }) => ({
          task_id: filing.taskId, ticket_id: filing.ticketId, part_key: filing.partKey,
          filed_by: filing.filedBy, strength: filing.strength, is_primary: filing.isPrimary,
        }))
      : undefined;
    const rest = {
      ...base,
      ...(edited_at ? { edited_at } : {}),
      ...(taken_as ? { taken_as } : {}),
      ...(withdrawn_at ? { withdrawn_at } : {}),
      ...(origin_device ? { origin_device } : {}),
      ...(origin_name ? { origin_name } : {}),
      ...(filing_state ? { filing_state, filings } : {}),
    };
    const withControl = control ? { control: JSON.parse(control) as MessageControl } : {};
    if (row.kind === "user") {
      const delivery = deliveriesByMsg.get(row.id);
      return { ...rest, ...withControl, ...(delivery ? { delivery } : {}), attachments, reactions };
    }
    if (row.kind !== "ask") return { ...rest, ...withControl, attachments, reactions };
    return { ...rest, ...withControl, ask: readAskSpec(ask_spec), ask_answer: readAskAnswer(ask_answer), attachments, reactions };
  });
}

export function hydrateMessage(ctx: StoreContext, row: MessageRow): Message {
  const attachments = ctx.db
    .query<AttachmentRow, [string]>(`SELECT * FROM attachments WHERE message_id = ?`)
    .all(row.id)
    .map((att) => hydrateAttachment(ctx, att));
  const reactions = ctx.db
    .query<Reaction, [string]>(`SELECT * FROM reactions WHERE message_id = ?`)
    .all(row.id);
  const { ask_spec, ask_answer, hidden_from_bots: _hiddenFromBots, bot_only: _botOnly, control,
    filing_state, filing_candidates: _candidates, filing_reading: _reading, edited_at, taken_as, withdrawn_at,
    origin_device, origin_name, ...base } = row;
  // Only a line you changed, took back, or one the app took, says so: every other line reads as before.
  const rest = { ...base, ...(edited_at ? { edited_at } : {}), ...(taken_as ? { taken_as } : {}), ...(withdrawn_at ? { withdrawn_at } : {}),
    ...(origin_device ? { origin_device } : {}), ...(origin_name ? { origin_name } : {}),
    ...(filing_state ? { filing_state, filings: filingsOfMessage(ctx, row.id).map((filing) => ({
    task_id: filing.taskId, ticket_id: filing.ticketId, part_key: filing.partKey,
    filed_by: filing.filedBy, strength: filing.strength, is_primary: filing.isPrimary,
  })) } : {}) };
  // Only a line the app read or wrote about your stops carries one, so every other line reads as before.
  const withControl = control ? { control: JSON.parse(control) as MessageControl } : {};
  if (row.kind === "user") {
    // A line of yours that reached a Bot while it worked says where it stands in that turn's inbox.
    const delivery = messageDelivery(ctx, row.id, row.session_id);
    return { ...rest, ...withControl, ...(delivery ? { delivery } : {}), attachments, reactions };
  }
  if (row.kind !== "ask") return { ...rest, ...withControl, attachments, reactions };
  return { ...rest, ...withControl, ask: readAskSpec(ask_spec), ask_answer: readAskAnswer(ask_answer), attachments, reactions };
}

/** Marks a line with what the app made of your stops on it (`MessageControl`), and returns it as it now reads. */
export function setMessageControl(ctx: StoreContext, id: string, control: MessageControl): Message {
  messageRow(ctx, id);
  ctx.db.run(`UPDATE messages SET control = ? WHERE id = ?`, [JSON.stringify(control), id]);
  return getMessage(ctx, id);
}

/**
 * Your answer, written onto the question it answers. There is no message of yours: the question
 * card carries it, and every later reader learns it from there. Answering twice is refused.
 */
export function recordAskAnswer(ctx: StoreContext, askId: string, answer: AskAnswer): Message {
  const row = messageRow(ctx, askId);
  if (row.kind !== "ask") throw new HttpError(422, "invalid_args", "only a question takes an answer");
  if (row.ask_answer) throw new HttpError(422, "invalid_args", "ask is no longer pending");
  ctx.db.run(`UPDATE messages SET ask_answer = ? WHERE id = ?`, [JSON.stringify(answer), askId]);
  // Kept apart from the question, which clearing the conversation deletes (ADR 0040).
  recordQuote(ctx, {
    via: "ask_answer",
    body: askAnswerText(answer),
    messageId: askId,
    sessionId: row.session_id,
    taskId: row.task_id,
    ticketId: row.ticket_id,
    now: answer.answered_at,
  });
  touchSession(ctx, row.session_id, answer.answered_at);
  return getMessage(ctx, askId);
}

/** Device names Windows opens in any folder and with any extension: `CON.txt` is the console. */
const WINDOWS_DEVICE_NAME = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:[ .].*)?$/i;

/**
 * The name an uploaded file is kept under: its own base name with anything unusual replaced. On
 * Windows a name also cannot end in a dot or a space (Win32 trims them, so two names would land on
 * one file) or be a device name.
 */
export function attachmentFileName(originalFilename: string, platform: NodeJS.Platform = process.platform): string {
  const path = platform === "win32" ? win32 : posix;
  let name = path.basename(originalFilename).replace(/[^\w.\- 一-龥]/g, "_").trim() || "attachment";
  if (platform === "win32") {
    name = name.replace(/[. ]+$/, "") || "attachment";
    if (WINDOWS_DEVICE_NAME.test(name)) name = `_${name}`;
  }
  return name;
}

export function reserveAttachmentName(ctx: StoreContext, originalFilename: string): { root: string; abs: string; rel: string } {
  const root = realpathSync(workspacePath(ctx) || ctx.inboxRoot);
  const inboxDir = join(root, "inbox");
  const inbox = classifyPath(root, "inbox");
  if (inbox.zone !== "inside" || (!workspacePath(ctx) && inbox.rel === ".")) throw new HttpError(422, "invalid_args", "inbox is outside its permitted root");
  mkdirSync(inboxDir, { recursive: true });
  const raw = attachmentFileName(originalFilename);
  const ext = extname(raw);
  const base = basename(raw, ext);
  let name = raw;
  let counter = 1;
  for (;;) {
    const candidate = classifyPath(root, join(inboxDir, name));
    if (candidate.zone !== "inside" || (!workspacePath(ctx) && !candidate.rel.startsWith(`${inbox.rel}/`))) throw new HttpError(422, "invalid_args", "attachment is outside its permitted root");
    if (!existsSync(candidate.abs) && !ctx.db.query("SELECT 1 FROM file_stages WHERE root = ? AND final_rel = ? UNION ALL SELECT 1 FROM file_commits WHERE root = ? AND final_rel = ?").get(root, candidate.rel, root, candidate.rel)) {
      return { root, abs: candidate.abs, rel: candidate.rel };
    }
    name = `${base}-${counter++}${ext}`;
  }
}

export function prepareAttachments(ctx: StoreContext, attachments: AttachmentInput[]): void {
  if (!attachments.length) return;
  try {
    for (const att of attachments) {
      if (att.staged) continue;
      const reserved = reserveAttachmentName(ctx, att.originalFilename);
      att.staged = prepareFile(ctx, reserved.root, reserved.abs, att.buffer);
    }
  } catch (error) {
    for (const att of attachments) if (att.staged) discardFile(ctx, att.staged);
    throw error;
  }
}
