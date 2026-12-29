/**
 * Independent rebuildable mail cache database (`<dataDir>/mail.sqlite`, ADR 0125).
 * Holds synced folders, message headers, threads, sanitized HTML/text bodies,
 * attachment metadata, FTS5 trigram search index, contacts autocomplete, and rule dedup log.
 * Never accessed by Bot `query_data`; schema version mismatch drops & rebuilds cleanly.
 */
import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, rmSync, statSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  MailAddress,
  MailAttachmentMeta,
  MailFlagColor,
  MailFolder,
  MailMessageDetail,
  MailMessageHeader,
  MailSmimeInfo,
  MailSmimeState,
  MailSpecialUse,
  MailThreadSummary,
  MailUnifiedView,
} from "@real-bot/protocol";
import type { MailFilterCondition, MailFilterGroup } from "@real-bot/protocol";
import { normalizeThreadSubject } from "./threader";

const CACHE_SCHEMA_VERSION = 3;
const SHORT_QUERY_SCAN_LIMIT = 10_000;
const SUBJECT_THREAD_MAX_AGE_MS = 30 * 86_400_000;

export type CachedFolderInput = {
  id: string;
  account_id: string;
  path: string;
  delimiter: string;
  name: string;
  special_use: MailSpecialUse;
  uid_validity: number | null;
  highest_modseq?: string | null;
  sort_order?: number;
};

export type CachedMessageInput = {
  id: string;
  account_id: string;
  folder_id: string;
  folder_role: MailSpecialUse;
  uid: number;
  message_id: string;
  thread_id: string;
  from: MailAddress[];
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  reply_to: MailAddress[];
  subject: string;
  snippet: string;
  date_ms: number;
  size: number;
  is_unread: boolean;
  is_flagged: boolean;
  flag_color: MailFlagColor | null;
  is_answered: boolean;
  is_forwarded: boolean;
  is_muted: boolean;
  has_attachments: boolean;
  smime_state: MailSmimeState;
  smime_info?: MailSmimeInfo;
  text_body: string;
  html_body: string | null;
  has_remote_images: boolean;
  raw_headers: Array<{ name: string; value: string }>;
  body_fetched: boolean;
  attachments?: Array<{
    id: string;
    part_id: string;
    cid: string | null;
    filename: string;
    mime_type: string;
    size: number;
    is_inline: boolean;
    local_path?: string | null;
  }>;
};

type MessageRow = {
  rowid: number;
  id: string;
  account_id: string;
  folder_id: string;
  folder_role: MailSpecialUse;
  uid: number;
  message_id: string;
  thread_id: string;
  from_json: string;
  to_json: string;
  cc_json: string;
  bcc_json: string;
  reply_to_json: string;
  from_text: string;
  to_text: string;
  cc_text: string;
  subject: string;
  norm_subject: string;
  snippet: string;
  date_ms: number;
  size: number;
  is_unread: number;
  is_flagged: number;
  flag_color: MailFlagColor | null;
  is_answered: number;
  is_forwarded: number;
  is_muted: number;
  has_attachments: number;
  smime_state: MailSmimeState;
  smime_info_json: string;
  text_body: string;
  html_body: string | null;
  has_remote_images: number;
  raw_headers_json: string;
  body_fetched: number;
  attachment_names: string;
};

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function addrSearchText(addrs: MailAddress[]): string {
  return addrs.map((a) => `${a.name} ${a.address}`.trim()).join(", ").toLowerCase();
}

function codePointLen(text: string): number {
  let n = 0;
  for (const _ of text) n++;
  return n;
}

export class MailCacheDb {
  readonly db: Database;
  readonly dbPath: string;
  readonly blobDir: string;

  constructor(dbPath: string, blobDir: string) {
    this.dbPath = dbPath;
    this.blobDir = blobDir;
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
      mkdirSync(blobDir, { recursive: true, mode: 0o700 });
    }
    this.db = this.openAndEnsureSchema();
  }

  private openAndEnsureSchema(): Database {
    let db = new Database(this.dbPath);
    db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;");
    const existingVer = db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
    if (existingVer !== 0 && existingVer !== CACHE_SCHEMA_VERSION && this.dbPath !== ":memory:") {
      db.close();
      try {
        rmSync(this.dbPath, { force: true });
        rmSync(`${this.dbPath}-wal`, { force: true });
        rmSync(`${this.dbPath}-shm`, { force: true });
      } catch {
        // ignore
      }
      db = new Database(this.dbPath);
      db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;");
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS folders (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        path TEXT NOT NULL,
        delimiter TEXT NOT NULL DEFAULT '/',
        name TEXT NOT NULL,
        special_use TEXT NOT NULL DEFAULT 'custom',
        uid_validity INTEGER,
        highest_modseq TEXT,
        last_synced_uid INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 100,
        UNIQUE(account_id, path)
      );
      CREATE INDEX IF NOT EXISTS idx_folders_account ON folders (account_id, sort_order);

      CREATE TABLE IF NOT EXISTS messages (
        rowid INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT UNIQUE NOT NULL,
        account_id TEXT NOT NULL,
        folder_id TEXT NOT NULL,
        folder_role TEXT NOT NULL DEFAULT 'custom',
        uid INTEGER NOT NULL,
        message_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        from_json TEXT NOT NULL DEFAULT '[]',
        to_json TEXT NOT NULL DEFAULT '[]',
        cc_json TEXT NOT NULL DEFAULT '[]',
        bcc_json TEXT NOT NULL DEFAULT '[]',
        reply_to_json TEXT NOT NULL DEFAULT '[]',
        from_text TEXT NOT NULL DEFAULT '',
        to_text TEXT NOT NULL DEFAULT '',
        cc_text TEXT NOT NULL DEFAULT '',
        subject TEXT NOT NULL DEFAULT '',
        norm_subject TEXT NOT NULL DEFAULT '',
        snippet TEXT NOT NULL DEFAULT '',
        date_ms INTEGER NOT NULL,
        size INTEGER NOT NULL DEFAULT 0,
        is_unread INTEGER NOT NULL DEFAULT 1,
        is_flagged INTEGER NOT NULL DEFAULT 0,
        flag_color TEXT,
        is_answered INTEGER NOT NULL DEFAULT 0,
        is_forwarded INTEGER NOT NULL DEFAULT 0,
        is_muted INTEGER NOT NULL DEFAULT 0,
        has_attachments INTEGER NOT NULL DEFAULT 0,
        smime_state TEXT NOT NULL DEFAULT 'none',
        smime_info_json TEXT NOT NULL DEFAULT '{"state":"none"}',
        text_body TEXT NOT NULL DEFAULT '',
        html_body TEXT,
        has_remote_images INTEGER NOT NULL DEFAULT 0,
        raw_headers_json TEXT NOT NULL DEFAULT '[]',
        body_fetched INTEGER NOT NULL DEFAULT 0,
        attachment_names TEXT NOT NULL DEFAULT '',
        UNIQUE(account_id, folder_id, uid)
      );
      CREATE INDEX IF NOT EXISTS idx_messages_folder_date ON messages (folder_id, date_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages (thread_id, date_ms ASC);
      CREATE INDEX IF NOT EXISTS idx_messages_msgid ON messages (message_id);
      CREATE INDEX IF NOT EXISTS idx_messages_account_role_date ON messages (account_id, folder_role, date_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_messages_norm_subject ON messages (norm_subject, date_ms DESC);

      CREATE TABLE IF NOT EXISTS attachments (
        id TEXT PRIMARY KEY,
        message_id TEXT NOT NULL,
        part_id TEXT NOT NULL,
        cid TEXT,
        filename TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size INTEGER NOT NULL DEFAULT 0,
        is_inline INTEGER NOT NULL DEFAULT 0,
        local_path TEXT,
        fetched_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_attachments_msg ON attachments (message_id);

      CREATE VIRTUAL TABLE IF NOT EXISTS mail_fts USING fts5(
        subject, from_text, to_text, text_body, attachment_names,
        content='messages', content_rowid='rowid', tokenize='trigram'
      );

      CREATE TRIGGER IF NOT EXISTS mail_fts_ai AFTER INSERT ON messages BEGIN
        INSERT INTO mail_fts(rowid, subject, from_text, to_text, text_body, attachment_names)
        VALUES (new.rowid, new.subject, new.from_text, new.to_text, new.text_body, new.attachment_names);
      END;
      CREATE TRIGGER IF NOT EXISTS mail_fts_ad AFTER DELETE ON messages BEGIN
        INSERT INTO mail_fts(mail_fts, rowid, subject, from_text, to_text, text_body, attachment_names)
        VALUES ('delete', old.rowid, old.subject, old.from_text, old.to_text, old.text_body, old.attachment_names);
      END;
      CREATE TRIGGER IF NOT EXISTS mail_fts_au AFTER UPDATE OF subject, from_text, to_text, text_body, attachment_names ON messages BEGIN
        INSERT INTO mail_fts(mail_fts, rowid, subject, from_text, to_text, text_body, attachment_names)
        VALUES ('delete', old.rowid, old.subject, old.from_text, old.to_text, old.text_body, old.attachment_names);
        INSERT INTO mail_fts(rowid, subject, from_text, to_text, text_body, attachment_names)
        VALUES (new.rowid, new.subject, new.from_text, new.to_text, new.text_body, new.attachment_names);
      END;

      CREATE TABLE IF NOT EXISTS contacts_seen (
        email TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT '',
        count INTEGER NOT NULL DEFAULT 1,
        last_seen_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS rule_applied_messages (
        rule_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        applied_at INTEGER NOT NULL,
        PRIMARY KEY (rule_id, message_id)
      );
    `);
    db.exec(`PRAGMA user_version = ${CACHE_SCHEMA_VERSION}`);
    if (this.dbPath !== ":memory:" && existsSync(this.dbPath)) {
      try {
        chmodSync(this.dbPath, 0o600);
      } catch {
        // ignore on Windows
      }
    }
    return db;
  }

  close(): void {
    this.db.close();
  }

  // Folders ---------------------------------------------------------------------------------

  upsertFolder(folder: CachedFolderInput): MailFolder {
    const existing = this.db
      .query<{ id: string; uid_validity: number | null }, [string, string]>(
        "SELECT id, uid_validity FROM folders WHERE account_id = ? AND path = ?",
      )
      .get(folder.account_id, folder.path);

    // If UIDVALIDITY changed, drop cached messages & reset sync cursor for that folder per RFC 3501.
    let uidValidityChanged = false;
    if (existing && folder.uid_validity != null && existing.uid_validity != null && existing.uid_validity !== folder.uid_validity) {
      this.clearFolderMessages(existing.id);
      uidValidityChanged = true;
    }

    const id = existing?.id ?? folder.id;
    this.db.run(
      `INSERT INTO folders (id, account_id, path, delimiter, name, special_use, uid_validity, highest_modseq, last_synced_uid, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
       ON CONFLICT(account_id, path) DO UPDATE SET
         delimiter = excluded.delimiter,
         name = excluded.name,
         special_use = excluded.special_use,
         uid_validity = COALESCE(excluded.uid_validity, folders.uid_validity),
         highest_modseq = COALESCE(excluded.highest_modseq, folders.highest_modseq),
         last_synced_uid = CASE WHEN ? = 1 THEN 0 ELSE folders.last_synced_uid END,
         sort_order = excluded.sort_order`,
      [
        id,
        folder.account_id,
        folder.path,
        folder.delimiter || "/",
        folder.name,
        folder.special_use,
        folder.uid_validity,
        folder.highest_modseq ?? null,
        folder.sort_order ?? roleSortOrder(folder.special_use),
        uidValidityChanged ? 1 : 0,
      ],
    );
    return this.getFolder(id)!;
  }

  getFolder(id: string): MailFolder | null {
    const row = this.db
      .query<
        { id: string; account_id: string; path: string; delimiter: string; name: string; special_use: MailSpecialUse; uid_validity: number | null; sort_order: number },
        [string]
      >("SELECT id, account_id, path, delimiter, name, special_use, uid_validity, sort_order FROM folders WHERE id = ?")
      .get(id);
    if (!row) return null;
    const counts = this.db
      .query<{ total: number; unread: number }, [string]>(
        "SELECT COUNT(*) AS total, SUM(CASE WHEN is_unread = 1 THEN 1 ELSE 0 END) AS unread FROM messages WHERE folder_id = ?",
      )
      .get(id);
    return { ...row, unread_count: counts?.unread ?? 0, total_count: counts?.total ?? 0 };
  }

  listFolders(accountId?: string): MailFolder[] {
    const rows = accountId
      ? this.db
          .query<
            { id: string; account_id: string; path: string; delimiter: string; name: string; special_use: MailSpecialUse; uid_validity: number | null; sort_order: number },
            [string]
          >("SELECT id, account_id, path, delimiter, name, special_use, uid_validity, sort_order FROM folders WHERE account_id = ? ORDER BY sort_order ASC, name ASC")
          .all(accountId)
      : this.db
          .query<
            { id: string; account_id: string; path: string; delimiter: string; name: string; special_use: MailSpecialUse; uid_validity: number | null; sort_order: number },
            []
          >("SELECT id, account_id, path, delimiter, name, special_use, uid_validity, sort_order FROM folders ORDER BY account_id ASC, sort_order ASC, name ASC")
          .all();
    const countRows = this.db
      .query<{ folder_id: string; total: number; unread: number }, []>(
        "SELECT folder_id, COUNT(*) AS total, SUM(CASE WHEN is_unread = 1 THEN 1 ELSE 0 END) AS unread FROM messages GROUP BY folder_id",
      )
      .all();
    const map = new Map(countRows.map((c) => [c.folder_id, c]));
    return rows.map((row) => ({
      ...row,
      unread_count: map.get(row.id)?.unread ?? 0,
      total_count: map.get(row.id)?.total ?? 0,
    }));
  }

  clearFolderMessages(folderId: string): void {
    const ids = this.db.query<{ id: string }, [string]>("SELECT id FROM messages WHERE folder_id = ?").all(folderId);
    for (const m of ids) {
      this.db.run("DELETE FROM attachments WHERE message_id = ?", [m.id]);
      this.removeMessageBlobs(m.id);
    }
    this.db.run("DELETE FROM messages WHERE folder_id = ?", [folderId]);
    this.db.run("UPDATE folders SET last_synced_uid = 0 WHERE id = ?", [folderId]);
  }

  deleteAccountCache(accountId: string): void {
    const ids = this.db.query<{ id: string }, [string]>("SELECT id FROM messages WHERE account_id = ?").all(accountId);
    for (const m of ids) {
      this.db.run("DELETE FROM attachments WHERE message_id = ?", [m.id]);
      this.removeMessageBlobs(m.id);
    }
    this.db.run("DELETE FROM messages WHERE account_id = ?", [accountId]);
    this.db.run("DELETE FROM folders WHERE account_id = ?", [accountId]);
  }

  private removeMessageBlobs(messageId: string): void {
    if (this.dbPath === ":memory:") return;
    try {
      rmSync(join(this.blobDir, messageId), { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  highestUidInFolder(folderId: string): number {
    const row = this.db
      .query<{ max_uid: number | null }, [string]>("SELECT MAX(uid) AS max_uid FROM messages WHERE folder_id = ? AND uid > 0")
      .get(folderId);
    const cursor = this.getFolderSyncCursor(folderId);
    return Math.max(row?.max_uid ?? 0, cursor);
  }

  getFolderSyncCursor(folderId: string): number {
    return this.db.query<{ last_synced_uid: number }, [string]>("SELECT last_synced_uid FROM folders WHERE id = ?").get(folderId)?.last_synced_uid ?? 0;
  }

  setFolderSyncCursor(folderId: string, lastSyncedUid: number): void {
    this.db.run("UPDATE folders SET last_synced_uid = MAX(last_synced_uid, ?) WHERE id = ?", [lastSyncedUid, folderId]);
  }

  /** Reconcile remote flag updates and remote deletions/moves out of a folder. */
  reconcileFolderState(
    folderId: string,
    remoteItems: Array<{
      uid: number;
      isUnread: boolean;
      isFlagged: boolean;
      flagColor: MailFlagColor | null;
      isAnswered: boolean;
      isForwarded: boolean;
    }>,
  ): boolean {
    const remoteByUid = new Map(remoteItems.map((r) => [r.uid, r]));
    const localRows = this.db
      .query<{ id: string; uid: number; is_unread: number; is_flagged: number; flag_color: MailFlagColor | null; is_answered: number; is_forwarded: number }, [string]>(
        "SELECT id, uid, is_unread, is_flagged, flag_color, is_answered, is_forwarded FROM messages WHERE folder_id = ? AND uid > 0",
      )
      .all(folderId);
    let changed = false;
    const toDelete: string[] = [];
    for (const row of localRows) {
      const remote = remoteByUid.get(row.uid);
      if (!remote) {
        toDelete.push(row.id);
        changed = true;
        continue;
      }
      const nextUnread = remote.isUnread ? 1 : 0;
      const nextFlagged = remote.isFlagged ? 1 : 0;
      const nextAnswered = remote.isAnswered ? 1 : 0;
      const nextForwarded = remote.isForwarded ? 1 : 0;
      if (
        row.is_unread !== nextUnread ||
        row.is_flagged !== nextFlagged ||
        row.flag_color !== remote.flagColor ||
        row.is_answered !== nextAnswered ||
        row.is_forwarded !== nextForwarded
      ) {
        this.db.run(
          "UPDATE messages SET is_unread = ?, is_flagged = ?, flag_color = ?, is_answered = ?, is_forwarded = ? WHERE id = ?",
          [nextUnread, nextFlagged, remote.flagColor, nextAnswered, nextForwarded, row.id],
        );
        changed = true;
      }
    }
    if (toDelete.length) this.deleteLocalMessages(toDelete);
    return changed;
  }

  // Messages --------------------------------------------------------------------------------

  lookupThreadByMessageId(accountId: string, normMsgId: string): string | null {
    return (
      this.db
        .query<{ thread_id: string }, [string, string, string]>(
          "SELECT thread_id FROM messages WHERE account_id = ? AND (lower(message_id) = ? OR lower(message_id) = ?) LIMIT 1",
        )
        .get(accountId, `<${normMsgId}>`, normMsgId)?.thread_id ?? null
    );
  }

  lookupThreadBySubject(accountId: string, normSubject: string, refDateMs = Date.now()): string | null {
    if (!normSubject) return null;
    const minDateMs = refDateMs - SUBJECT_THREAD_MAX_AGE_MS;
    const maxDateMs = refDateMs + SUBJECT_THREAD_MAX_AGE_MS;
    return (
      this.db
        .query<{ thread_id: string }, [string, string, number, number]>(
          "SELECT thread_id FROM messages WHERE account_id = ? AND norm_subject = ? AND date_ms BETWEEN ? AND ? ORDER BY date_ms DESC LIMIT 1",
        )
        .get(accountId, normSubject, minDateMs, maxDateMs)?.thread_id ?? null
    );
  }

  upsertMessage(msg: CachedMessageInput): void {
    // If a real server UID arrives for a message that was optimistically moved into this folder
    // with a negative placeholder UID, remove the placeholder first to avoid duplicates.
    if (msg.uid > 0 && msg.message_id) {
      const placeholders = this.db
        .query<{ id: string }, [string, string, string]>(
          "SELECT id FROM messages WHERE account_id = ? AND folder_id = ? AND uid < 0 AND lower(message_id) = ?",
        )
        .all(msg.account_id, msg.folder_id, msg.message_id.toLowerCase());
      if (placeholders.length) {
        this.deleteLocalMessages(placeholders.map((p) => p.id));
      }
    }
    const attNames = (msg.attachments ?? []).map((a) => a.filename).join(" ");
    const fromText = addrSearchText(msg.from);
    const toText = addrSearchText(msg.to);
    const ccText = addrSearchText(msg.cc);
    const normSubj = normalizeThreadSubject(msg.subject);

    this.db.run(
      `INSERT INTO messages (
        id, account_id, folder_id, folder_role, uid, message_id, thread_id,
        from_json, to_json, cc_json, bcc_json, reply_to_json,
        from_text, to_text, cc_text, subject, norm_subject, snippet, date_ms, size,
        is_unread, is_flagged, flag_color, is_answered, is_forwarded, is_muted,
        has_attachments, smime_state, smime_info_json, text_body, html_body,
        has_remote_images, raw_headers_json, body_fetched, attachment_names
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(account_id, folder_id, uid) DO UPDATE SET
        folder_role = excluded.folder_role,
        is_unread = excluded.is_unread,
        is_flagged = excluded.is_flagged,
        flag_color = excluded.flag_color,
        is_answered = excluded.is_answered,
        is_forwarded = excluded.is_forwarded,
        is_muted = MAX(messages.is_muted, excluded.is_muted),
        smime_state = CASE WHEN excluded.body_fetched = 1 THEN excluded.smime_state ELSE messages.smime_state END,
        smime_info_json = CASE WHEN excluded.body_fetched = 1 THEN excluded.smime_info_json ELSE messages.smime_info_json END,
        text_body = CASE WHEN excluded.body_fetched = 1 THEN excluded.text_body ELSE messages.text_body END,
        html_body = CASE WHEN excluded.body_fetched = 1 THEN excluded.html_body ELSE messages.html_body END,
        has_remote_images = CASE WHEN excluded.body_fetched = 1 THEN excluded.has_remote_images ELSE messages.has_remote_images END,
        raw_headers_json = CASE WHEN excluded.body_fetched = 1 THEN excluded.raw_headers_json ELSE messages.raw_headers_json END,
        body_fetched = MAX(messages.body_fetched, excluded.body_fetched),
        attachment_names = CASE WHEN excluded.attachment_names != '' THEN excluded.attachment_names ELSE messages.attachment_names END`,
      [
        msg.id,
        msg.account_id,
        msg.folder_id,
        msg.folder_role,
        msg.uid,
        msg.message_id,
        msg.thread_id,
        JSON.stringify(msg.from),
        JSON.stringify(msg.to),
        JSON.stringify(msg.cc),
        JSON.stringify(msg.bcc),
        JSON.stringify(msg.reply_to),
        fromText,
        toText,
        ccText,
        msg.subject,
        normSubj,
        msg.snippet,
        msg.date_ms,
        msg.size,
        msg.is_unread ? 1 : 0,
        msg.is_flagged ? 1 : 0,
        msg.flag_color,
        msg.is_answered ? 1 : 0,
        msg.is_forwarded ? 1 : 0,
        msg.is_muted ? 1 : 0,
        msg.has_attachments ? 1 : 0,
        msg.smime_state,
        JSON.stringify(msg.smime_info ?? { state: msg.smime_state }),
        msg.text_body,
        msg.html_body,
        msg.has_remote_images ? 1 : 0,
        JSON.stringify(msg.raw_headers),
        msg.body_fetched ? 1 : 0,
        attNames,
      ],
    );

    if (msg.body_fetched && msg.attachments) {
      const actualId = this.db
        .query<{ id: string }, [string, string, number]>(
          "SELECT id FROM messages WHERE account_id = ? AND folder_id = ? AND uid = ?",
        )
        .get(msg.account_id, msg.folder_id, msg.uid)?.id ?? msg.id;
      const prevRows = this.db
        .query<{ id: string; local_path: string | null }, [string]>(
          "SELECT id, local_path FROM attachments WHERE message_id = ?",
        )
        .all(actualId);
      const nextPaths = new Set(msg.attachments.map((a) => a.local_path).filter((p): p is string => Boolean(p)));
      this.db.run("DELETE FROM attachments WHERE message_id = ?", [actualId]);
      for (const att of msg.attachments) {
        this.db.run(
          `INSERT INTO attachments (id, message_id, part_id, cid, filename, mime_type, size, is_inline, local_path, fetched_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            att.id,
            actualId,
            att.part_id,
            att.cid,
            att.filename,
            att.mime_type,
            att.size,
            att.is_inline ? 1 : 0,
            att.local_path ?? null,
            att.local_path ? Date.now() : null,
          ],
        );
      }
      for (const old of prevRows) {
        if (old.local_path && !nextPaths.has(old.local_path) && existsSync(old.local_path)) {
          try {
            unlinkSync(old.local_path);
          } catch {
            // best-effort orphan cleanup
          }
        }
      }
    } else if (msg.attachments?.length) {
      const actualId = this.db
        .query<{ id: string }, [string, string, number]>(
          "SELECT id FROM messages WHERE account_id = ? AND folder_id = ? AND uid = ?",
        )
        .get(msg.account_id, msg.folder_id, msg.uid)?.id ?? msg.id;
      for (const att of msg.attachments) {
        this.db.run(
          `INSERT OR REPLACE INTO attachments (id, message_id, part_id, cid, filename, mime_type, size, is_inline, local_path, fetched_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            att.id,
            actualId,
            att.part_id,
            att.cid,
            att.filename,
            att.mime_type,
            att.size,
            att.is_inline ? 1 : 0,
            att.local_path ?? null,
            att.local_path ? Date.now() : null,
          ],
        );
      }
    }

    for (const addr of [...msg.from, ...msg.to, ...msg.cc]) {
      if (!addr.address) continue;
      this.db.run(
        `INSERT INTO contacts_seen (email, name, count, last_seen_ms) VALUES (?, ?, 1, ?)
         ON CONFLICT(email) DO UPDATE SET
           name = CASE WHEN excluded.name != '' THEN excluded.name ELSE contacts_seen.name END,
           count = contacts_seen.count + 1,
           last_seen_ms = MAX(contacts_seen.last_seen_ms, excluded.last_seen_ms)`,
        [addr.address.toLowerCase(), addr.name, msg.date_ms],
      );
    }
  }

  /** Optimistically apply local state mutation so the UI reflects changes immediately. */
  applyLocalFlags(
    messageIds: string[],
    patch: { is_unread?: boolean; is_flagged?: boolean; flag_color?: MailFlagColor | null; is_muted?: boolean },
  ): void {
    if (!messageIds.length) return;
    const sets: string[] = [];
    const params: Array<string | number | null> = [];
    if (patch.is_unread !== undefined) {
      sets.push("is_unread = ?");
      params.push(patch.is_unread ? 1 : 0);
    }
    if (patch.is_flagged !== undefined) {
      sets.push("is_flagged = ?");
      params.push(patch.is_flagged ? 1 : 0);
    }
    if (patch.flag_color !== undefined) {
      sets.push("flag_color = ?");
      params.push(patch.flag_color);
    }
    if (patch.is_muted !== undefined) {
      sets.push("is_muted = ?");
      params.push(patch.is_muted ? 1 : 0);
    }
    if (!sets.length) return;
    const setSql = sets.join(", ");
    // Chunk updates so large mark-all-read operations never exceed SQLite's bound-parameter limit.
    const chunkSize = 500;
    const tx = this.db.transaction(() => {
      for (let i = 0; i < messageIds.length; i += chunkSize) {
        const chunk = messageIds.slice(i, i + chunkSize);
        const marks = chunk.map(() => "?").join(", ");
        this.db.run(`UPDATE messages SET ${setSql} WHERE id IN (${marks})`, [...params, ...chunk]);
      }
    });
    tx();
  }

  moveLocalMessages(messageIds: string[], targetFolderId: string, targetRole: MailSpecialUse): void {
    if (!messageIds.length) return;
    // Assign unique negative placeholder UIDs in the target folder so optimistic moves never collide
    // with UNIQUE(account_id, folder_id, uid) before the server assigns real target UIDs.
    const tx = this.db.transaction(() => {
      let nextPlaceholder =
        (this.db
          .query<{ min_uid: number | null }, [string]>("SELECT MIN(uid) AS min_uid FROM messages WHERE folder_id = ?")
          .get(targetFolderId)?.min_uid ?? 0);
      if (nextPlaceholder > 0) nextPlaceholder = 0;
      for (const id of messageIds) {
        nextPlaceholder -= 1;
        this.db.run("UPDATE messages SET folder_id = ?, folder_role = ?, uid = ? WHERE id = ?", [
          targetFolderId,
          targetRole,
          nextPlaceholder,
          id,
        ]);
      }
    });
    tx();
  }

  deleteLocalMessages(messageIds: string[]): void {
    if (!messageIds.length) return;
    const marks = messageIds.map(() => "?").join(", ");
    this.db.run(`DELETE FROM attachments WHERE message_id IN (${marks})`, messageIds);
    this.db.run(`DELETE FROM messages WHERE id IN (${marks})`, messageIds);
    for (const id of messageIds) this.removeMessageBlobs(id);
  }

  // Queries ---------------------------------------------------------------------------------

  private buildScopeClauses(
    options: {
      view?: MailUnifiedView | string;
      accountId?: string;
      accountIds?: string[];
      folderId?: string;
      smartFilter?: MailFilterGroup;
      vipEmails?: Set<string>;
      reminderMap?: Map<string, string>;
      onlyUnread?: boolean;
      onlyFlagged?: boolean;
      onlyWithAttachments?: boolean;
      flagColor?: MailFlagColor;
    },
    alias = "",
  ): { empty: boolean; clauses: string[]; params: Array<string | number> } {
    const col = (name: string) => (alias ? `${alias}.${name}` : name);
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (options.accountId) {
      clauses.push(`${col("account_id")} = ?`);
      params.push(options.accountId);
    } else if (options.accountIds !== undefined) {
      if (options.accountIds.length === 0) return { empty: true, clauses, params };
      clauses.push(`${col("account_id")} IN (${options.accountIds.map(() => "?").join(", ")})`);
      params.push(...options.accountIds);
    }
    if (options.folderId) {
      clauses.push(`${col("folder_id")} = ?`);
      params.push(options.folderId);
    } else if (options.view) {
      switch (options.view) {
        case "unified:inbox":
          clauses.push(`${col("folder_role")} = 'inbox'`);
          break;
        case "unified:flagged":
          clauses.push(`${col("is_flagged")} = 1`);
          break;
        case "unified:sent":
          clauses.push(`${col("folder_role")} = 'sent'`);
          break;
        case "unified:drafts":
          clauses.push(`${col("folder_role")} = 'drafts'`);
          break;
        case "unified:junk":
          clauses.push(`${col("folder_role")} = 'junk'`);
          break;
        case "unified:trash":
          clauses.push(`${col("folder_role")} = 'trash'`);
          break;
        case "unified:vip": {
          const vips = [...(options.vipEmails ?? [])];
          if (vips.length === 0) return { empty: true, clauses, params };
          const vipLikes = vips.map(() => `${col("from_text")} LIKE ?`).join(" OR ");
          clauses.push(`(${vipLikes}) AND ${col("folder_role")} NOT IN ('trash', 'junk')`);
          params.push(...vips.map((e) => `%${e.toLowerCase()}%`));
          break;
        }
        case "unified:reminders": {
          const ids = [...(options.reminderMap?.keys() ?? [])];
          if (ids.length === 0) return { empty: true, clauses, params };
          clauses.push(`${col("id")} IN (${ids.map(() => "?").join(", ")})`);
          params.push(...ids);
          break;
        }
        case "unified:all":
        default:
          clauses.push(`${col("folder_role")} NOT IN ('trash', 'junk')`);
          break;
      }
    }

    if (options.smartFilter) {
      const compiled = compileFilterGroupSql(options.smartFilter, options.vipEmails ?? new Set(), alias);
      if (compiled.sql) {
        clauses.push(`(${compiled.sql})`);
        params.push(...compiled.params);
      }
    }
    if (options.onlyUnread) clauses.push(`${col("is_unread")} = 1`);
    if (options.onlyFlagged) clauses.push(`${col("is_flagged")} = 1`);
    if (options.flagColor) {
      clauses.push(`${col("flag_color")} = ?`);
      params.push(options.flagColor);
    }
    if (options.onlyWithAttachments) clauses.push(`${col("has_attachments")} = 1`);

    return { empty: false, clauses, params };
  }

  listThreads(options: {
    view?: MailUnifiedView | string;
    accountId?: string;
    folderId?: string;
    smartFilter?: MailFilterGroup;
    vipEmails?: Set<string>;
    reminderMap?: Map<string, string>;
    onlyUnread?: boolean;
    onlyFlagged?: boolean;
    onlyWithAttachments?: boolean;
    flagColor?: MailFlagColor;
    limit?: number;
    offset?: number;
  }): MailThreadSummary[] {
    const scope = this.buildScopeClauses(options);
    if (scope.empty) return [];

    const where = scope.clauses.length ? `WHERE ${scope.clauses.join(" AND ")}` : "";
    const limit = Math.min(200, Math.max(1, options.limit ?? 80));
    const offset = Math.max(0, options.offset ?? 0);

    const rows = this.db
      .query<MessageRow, Array<string | number>>(
        `SELECT * FROM messages ${where} ORDER BY date_ms DESC LIMIT ? OFFSET ?`,
      )
      .all(...scope.params, limit * 4, offset);

    return groupRowsToThreads(rows, options.vipEmails ?? new Set(), options.reminderMap ?? new Map()).slice(0, limit);
  }

  /** List all unread messages matching a mailbox/view/folder/smart-box scope with folder metadata for IMAP sync. */
  listUnreadMessageSnapshots(options: {
    view?: MailUnifiedView | string;
    accountId?: string;
    accountIds?: string[];
    folderId?: string;
    smartFilter?: MailFilterGroup;
    vipEmails?: Set<string>;
    reminderMap?: Map<string, string>;
    flagColor?: MailFlagColor;
  }): Array<{
    id: string;
    account_id: string;
    folder_id: string;
    folder_path: string;
    uid_validity: number | null;
    uid: number;
    thread_id: string;
  }> {
    const scope = this.buildScopeClauses({ ...options, onlyUnread: true }, "m");
    if (scope.empty) return [];
    const where = scope.clauses.length ? `WHERE ${scope.clauses.join(" AND ")}` : "";
    return this.db
      .query<
        {
          id: string;
          account_id: string;
          folder_id: string;
          folder_path: string;
          uid_validity: number | null;
          uid: number;
          thread_id: string;
        },
        Array<string | number>
      >(
        `SELECT m.id, m.account_id, m.folder_id, f.path AS folder_path, f.uid_validity, m.uid, m.thread_id
         FROM messages m JOIN folders f ON f.id = m.folder_id
         ${where}`,
      )
      .all(...scope.params);
  }

  getThreadMessages(
    threadId: string,
    vipEmails: Set<string>,
    reminderMap: Map<string, string>,
    trustedImageSenders: Set<string>,
    blockRemoteByDefault: boolean,
  ): MailMessageDetail[] {
    const rows = this.db
      .query<MessageRow, [string]>("SELECT * FROM messages WHERE thread_id = ? ORDER BY date_ms ASC")
      .all(threadId);
    return rows.map((row) => this.rowToDetail(row, vipEmails, reminderMap, trustedImageSenders, blockRemoteByDefault));
  }

  getMessageDetail(
    id: string,
    vipEmails: Set<string>,
    reminderMap: Map<string, string>,
    trustedImageSenders: Set<string>,
    blockRemoteByDefault: boolean,
  ): MailMessageDetail | null {
    const row = this.db.query<MessageRow, [string]>("SELECT * FROM messages WHERE id = ?").get(id);
    return row ? this.rowToDetail(row, vipEmails, reminderMap, trustedImageSenders, blockRemoteByDefault) : null;
  }

  getMessageByIdRaw(id: string): { id: string; account_id: string; folder_id: string; uid: number; message_id: string; thread_id: string } | null {
    return (
      this.db
        .query<{ id: string; account_id: string; folder_id: string; uid: number; message_id: string; thread_id: string }, [string]>(
          "SELECT id, account_id, folder_id, uid, message_id, thread_id FROM messages WHERE id = ?",
        )
        .get(id) ?? null
    );
  }

  isThreadMuted(threadId: string): boolean {
    return Boolean(
      this.db.query<{ one: number }, [string]>("SELECT 1 AS one FROM messages WHERE thread_id = ? AND is_muted = 1 LIMIT 1").get(threadId),
    );
  }

  /** Snapshot source folder path + UIDVALIDITY + UID BEFORE optimistic cache moves/deletes. */
  getMessageSnapshot(id: string): {
    id: string;
    account_id: string;
    folder_id: string;
    folder_path: string;
    uid_validity: number | null;
    uid: number;
    message_id: string;
    thread_id: string;
  } | null {
    return (
      this.db
        .query<
          {
            id: string;
            account_id: string;
            folder_id: string;
            folder_path: string;
            uid_validity: number | null;
            uid: number;
            message_id: string;
            thread_id: string;
          },
          [string]
        >(
          `SELECT m.id, m.account_id, m.folder_id, f.path AS folder_path, f.uid_validity, m.uid, m.message_id, m.thread_id
           FROM messages m JOIN folders f ON f.id = m.folder_id
           WHERE m.id = ?`,
        )
        .get(id) ?? null
    );
  }

  /** Hybrid Chinese/English search: structured operators + FTS5 trigram (>=3 cp) + bounded scan (1-2 cp). */
  searchMessages(
    rawQuery: string,
    options: { accountId?: string; limit?: number; vipEmails?: Set<string>; reminderMap?: Map<string, string> },
  ): MailThreadSummary[] {
    const parsed = parseSearchQuery(rawQuery);
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (options.accountId) {
      clauses.push("m.account_id = ?");
      params.push(options.accountId);
    }
    if (parsed.from) {
      clauses.push("m.from_text LIKE ?");
      params.push(`%${parsed.from.toLowerCase()}%`);
    }
    if (parsed.to) {
      clauses.push("(m.to_text LIKE ? OR m.cc_text LIKE ?)");
      params.push(`%${parsed.to.toLowerCase()}%`, `%${parsed.to.toLowerCase()}%`);
    }
    if (parsed.subject) {
      clauses.push("lower(m.subject) LIKE ?");
      params.push(`%${parsed.subject.toLowerCase()}%`);
    }
    if (parsed.inRole) {
      clauses.push("m.folder_role = ?");
      params.push(parsed.inRole);
    }
    if (parsed.hasAttachment) clauses.push("m.has_attachments = 1");
    if (parsed.isUnread) clauses.push("m.is_unread = 1");
    if (parsed.isFlagged) clauses.push("m.is_flagged = 1");
    if (parsed.afterMs != null) {
      clauses.push("m.date_ms >= ?");
      params.push(parsed.afterMs);
    }
    if (parsed.beforeMs != null) {
      clauses.push("m.date_ms <= ?");
      params.push(parsed.beforeMs);
    }

    const limit = Math.min(200, Math.max(1, options.limit ?? 80));
    const text = parsed.freeText.trim();
    let rows: MessageRow[];

    if (text && codePointLen(text) >= 3) {
      const ftsPhrase = `"${text.replace(/"/g, '""')}"`;
      const extraWhere = clauses.length ? `AND ${clauses.join(" AND ")}` : "";
      rows = this.db
        .query<MessageRow, Array<string | number>>(
          `SELECT m.* FROM mail_fts f JOIN messages m ON m.rowid = f.rowid
           WHERE mail_fts MATCH ? ${extraWhere}
           ORDER BY m.date_ms DESC LIMIT ?`,
        )
        .all(ftsPhrase, ...params, limit * 4);
    } else if (text) {
      // Short 1-2 character CJK or Latin query: bounded recent window scan.
      const like = `%${text.toLowerCase()}%`;
      clauses.push("(lower(m.subject) LIKE ? OR m.from_text LIKE ? OR m.to_text LIKE ? OR lower(m.text_body) LIKE ?)");
      params.push(like, like, like, like);
      const where = `WHERE ${clauses.join(" AND ")}`;
      rows = this.db
        .query<MessageRow, Array<string | number>>(
          `SELECT m.* FROM (SELECT * FROM messages ORDER BY date_ms DESC LIMIT ${SHORT_QUERY_SCAN_LIMIT}) m
           ${where} ORDER BY m.date_ms DESC LIMIT ?`,
        )
        .all(...params, limit * 4);
    } else {
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      rows = this.db
        .query<MessageRow, Array<string | number>>(
          `SELECT m.* FROM messages m ${where} ORDER BY m.date_ms DESC LIMIT ?`,
        )
        .all(...params, limit * 4);
    }

    return groupRowsToThreads(rows, options.vipEmails ?? new Set(), options.reminderMap ?? new Map()).slice(0, limit);
  }

  /** People seen in your mail; with `accountIds`, only in what those accounts hold. */
  suggestContacts(prefix: string, limit = 15, accountIds?: readonly string[]): MailAddress[] {
    const clean = prefix.trim().toLowerCase();
    if (accountIds) {
      const like = `%${clean}%`;
      const people = (column: string) => `SELECT lower(json_extract(p.value, '$.address')) AS email, json_extract(p.value, '$.name') AS name, m.date_ms AS seen
        FROM messages m, json_each(m.${column}) p WHERE m.account_id IN (SELECT value FROM json_each(?1))`;
      return this.db
        .query<{ email: string; name: string | null }, [string, string, number]>(
          `SELECT email, max(name) AS name FROM (${people("from_json")} UNION ALL ${people("to_json")})
           WHERE email LIKE ?2 OR lower(name) LIKE ?2 GROUP BY email ORDER BY count(*) DESC, max(seen) DESC LIMIT ?3`,
        )
        .all(JSON.stringify(accountIds), like, limit)
        .map((r) => ({ name: r.name ?? "", address: r.email }));
    }
    const rows = clean
      ? this.db
          .query<{ email: string; name: string }, [string, string, number]>(
            "SELECT email, name FROM contacts_seen WHERE email LIKE ? OR lower(name) LIKE ? ORDER BY count DESC, last_seen_ms DESC LIMIT ?",
          )
          .all(`%${clean}%`, `%${clean}%`, limit)
      : this.db
          .query<{ email: string; name: string }, [number]>(
            "SELECT email, name FROM contacts_seen ORDER BY count DESC, last_seen_ms DESC LIMIT ?",
          )
          .all(limit);
    return rows.map((r) => ({ name: r.name, address: r.email }));
  }

  getAttachmentRecord(id: string): { id: string; message_id: string; part_id: string; filename: string; mime_type: string; local_path: string | null } | null {
    return (
      this.db
        .query<{ id: string; message_id: string; part_id: string; filename: string; mime_type: string; local_path: string | null }, [string]>(
          "SELECT id, message_id, part_id, filename, mime_type, local_path FROM attachments WHERE id = ?",
        )
        .get(id) ?? null
    );
  }

  markAttachmentDownloaded(id: string, localPath: string): void {
    this.db.run("UPDATE attachments SET local_path = ?, fetched_at = ? WHERE id = ?", [localPath, Date.now(), id]);
  }

  /** Enforce LRU attachment cache quota (default 1024 MB). */
  pruneAttachmentCache(maxBytes: number): number {
    const rows = this.db
      .query<{ id: string; local_path: string; size: number; fetched_at: number }, []>(
        "SELECT id, local_path, size, fetched_at FROM attachments WHERE local_path IS NOT NULL ORDER BY fetched_at ASC",
      )
      .all();
    let total = 0;
    for (const r of rows) {
      try {
        total += statSync(r.local_path).size;
      } catch {
        // missing file
      }
    }
    let freed = 0;
    for (const r of rows) {
      if (total <= maxBytes) break;
      try {
        const sz = statSync(r.local_path).size;
        unlinkSync(r.local_path);
        total -= sz;
        freed += sz;
      } catch {
        // ignore
      }
      this.db.run("UPDATE attachments SET local_path = NULL, fetched_at = NULL WHERE id = ?", [r.id]);
    }
    return freed;
  }

  hasRuleApplied(ruleId: string, messageId: string): boolean {
    return Boolean(
      this.db.query<{ c: number }, [string, string]>("SELECT 1 AS c FROM rule_applied_messages WHERE rule_id = ? AND message_id = ?").get(ruleId, messageId),
    );
  }

  recordRuleApplied(ruleId: string, messageId: string): void {
    this.db.run("INSERT OR IGNORE INTO rule_applied_messages (rule_id, message_id, applied_at) VALUES (?, ?, ?)", [ruleId, messageId, Date.now()]);
  }

  private rowToDetail(
    row: MessageRow,
    vipEmails: Set<string>,
    reminderMap: Map<string, string>,
    trustedImageSenders: Set<string>,
    blockRemoteByDefault: boolean,
  ): MailMessageDetail {
    const from = parseJson<MailAddress[]>(row.from_json, []);
    const isVip = from.some((a) => vipEmails.has(a.address.toLowerCase()));
    const senderTrusted = from.some((a) => {
      const addr = a.address.toLowerCase();
      const domain = addr.includes("@") ? `@${addr.slice(addr.lastIndexOf("@") + 1)}` : "";
      return trustedImageSenders.has(addr) || (domain !== "" && trustedImageSenders.has(domain));
    });
    const atts = this.db
      .query<{ id: string; message_id: string; part_id: string; cid: string | null; filename: string; mime_type: string; size: number; is_inline: number; local_path: string | null }, [string]>(
        "SELECT id, message_id, part_id, cid, filename, mime_type, size, is_inline, local_path FROM attachments WHERE message_id = ? ORDER BY rowid ASC",
      )
      .all(row.id)
      .map<MailAttachmentMeta>((a) => ({
        id: a.id,
        message_id: a.message_id,
        part_id: a.part_id,
        cid: a.cid,
        filename: a.filename,
        mime_type: a.mime_type,
        size: a.size,
        is_inline: a.is_inline !== 0,
        downloaded: Boolean(a.local_path && existsSync(a.local_path)),
      }));

    return {
      id: row.id,
      account_id: row.account_id,
      folder_id: row.folder_id,
      folder_role: row.folder_role,
      uid: row.uid,
      message_id: row.message_id,
      thread_id: row.thread_id,
      from,
      to: parseJson<MailAddress[]>(row.to_json, []),
      cc: parseJson<MailAddress[]>(row.cc_json, []),
      bcc: parseJson<MailAddress[]>(row.bcc_json, []),
      reply_to: parseJson<MailAddress[]>(row.reply_to_json, []),
      subject: row.subject,
      snippet: row.snippet,
      date_ms: row.date_ms,
      size: row.size,
      is_unread: row.is_unread !== 0,
      is_flagged: row.is_flagged !== 0,
      flag_color: row.flag_color,
      is_answered: row.is_answered !== 0,
      is_forwarded: row.is_forwarded !== 0,
      is_muted: row.is_muted !== 0,
      is_vip: isVip,
      has_attachments: row.has_attachments !== 0,
      smime_state: row.smime_state,
      reminder_at: reminderMap.get(row.id) ?? null,
      text_body: row.text_body,
      html_body: row.html_body,
      has_remote_images: row.has_remote_images !== 0,
      remote_images_allowed: !blockRemoteByDefault || senderTrusted,
      attachments: atts,
      smime: parseJson<MailSmimeInfo>(row.smime_info_json, { state: row.smime_state }),
      raw_headers: parseJson<Array<{ name: string; value: string }>>(row.raw_headers_json, []),
      body_fetched: row.body_fetched !== 0,
    };
  }
}

function roleSortOrder(role: MailSpecialUse): number {
  const order: Record<MailSpecialUse, number> = {
    inbox: 1,
    flagged: 2,
    important: 3,
    sent: 4,
    drafts: 5,
    archive: 6,
    junk: 7,
    trash: 8,
    all: 9,
    custom: 50,
  };
  return order[role] ?? 50;
}

function groupRowsToThreads(rows: MessageRow[], vipEmails: Set<string>, reminderMap: Map<string, string>): MailThreadSummary[] {
  const map = new Map<string, MailThreadSummary>();
  for (const row of rows) {
    const from = parseJson<MailAddress[]>(row.from_json, []);
    const isVip = from.some((a) => vipEmails.has(a.address.toLowerCase()));
    const remAt = reminderMap.get(row.id) ?? null;
    const existing = map.get(row.thread_id);
    if (!existing) {
      map.set(row.thread_id, {
        thread_id: row.thread_id,
        account_ids: [row.account_id],
        folder_ids: [row.folder_id],
        subject: row.subject,
        snippet: row.snippet,
        participants: from.slice(0, 4),
        message_count: 1,
        unread_count: row.is_unread !== 0 ? 1 : 0,
        latest_date_ms: row.date_ms,
        latest_message_id: row.id,
        is_flagged: row.is_flagged !== 0,
        flag_color: row.flag_color,
        is_muted: row.is_muted !== 0,
        is_vip: isVip,
        has_attachments: row.has_attachments !== 0,
        smime_state: row.smime_state,
        reminder_at: remAt,
      });
    } else {
      existing.message_count += 1;
      if (row.is_unread !== 0) existing.unread_count += 1;
      if (!existing.account_ids.includes(row.account_id)) existing.account_ids.push(row.account_id);
      if (!existing.folder_ids.includes(row.folder_id)) existing.folder_ids.push(row.folder_id);
      if (row.is_flagged !== 0) {
        existing.is_flagged = true;
        existing.flag_color ??= row.flag_color;
      }
      if (row.is_muted !== 0) existing.is_muted = true;
      if (isVip) existing.is_vip = true;
      if (row.has_attachments !== 0) existing.has_attachments = true;
      if (remAt && (!existing.reminder_at || remAt < existing.reminder_at)) existing.reminder_at = remAt;
      for (const addr of from) {
        if (existing.participants.length < 4 && !existing.participants.some((p) => p.address === addr.address)) {
          existing.participants.push(addr);
        }
      }
    }
  }
  return [...map.values()].sort((a, b) => {
    // Triggered reminders float to top when present
    if (a.reminder_at && !b.reminder_at) return -1;
    if (!a.reminder_at && b.reminder_at) return 1;
    return b.latest_date_ms - a.latest_date_ms;
  });
}

function compileFilterGroupSql(group: MailFilterGroup, vipEmails: Set<string>, alias = ""): { sql: string; params: Array<string | number> } {
  const parts: string[] = [];
  const params: Array<string | number> = [];
  for (const cond of group.conditions) {
    const compiled = compileConditionSql(cond, vipEmails, alias);
    if (compiled) {
      parts.push(`(${compiled.sql})`);
      params.push(...compiled.params);
    }
  }
  if (!parts.length) return { sql: "", params: [] };
  const glue = group.match === "any" ? " OR " : " AND ";
  return { sql: parts.join(glue), params };
}

function compileConditionSql(cond: MailFilterCondition, vipEmails: Set<string>, alias = ""): { sql: string; params: Array<string | number> } | null {
  const col = (name: string) => (alias ? `${alias}.${name}` : name);
  const valStr = String(cond.value ?? "").toLowerCase();
  const textOp = (name: string): { sql: string; params: Array<string | number> } => {
    const c = col(name);
    if (cond.op === "equals") return { sql: `lower(${c}) = ?`, params: [valStr] };
    if (cond.op === "not_equals") return { sql: `lower(${c}) != ?`, params: [valStr] };
    if (cond.op === "starts_with") return { sql: `lower(${c}) LIKE ?`, params: [`${valStr}%`] };
    if (cond.op === "ends_with") return { sql: `lower(${c}) LIKE ?`, params: [`%${valStr}`] };
    if (cond.op === "not_contains") return { sql: `lower(${c}) NOT LIKE ?`, params: [`%${valStr}%`] };
    return { sql: `lower(${c}) LIKE ?`, params: [`%${valStr}%`] };
  };
  switch (cond.field) {
    case "from": return textOp("from_text");
    case "to": return textOp("to_text");
    case "cc": return textOp("cc_text");
    case "any_recipient": return { sql: `(${col("to_text")} LIKE ? OR ${col("cc_text")} LIKE ?)`, params: [`%${valStr}%`, `%${valStr}%`] };
    case "subject": return textOp("subject");
    case "body": return textOp("text_body");
    case "account_id": return { sql: cond.op === "not_equals" ? `${col("account_id")} != ?` : `${col("account_id")} = ?`, params: [String(cond.value ?? "")] };
    case "folder_role": return { sql: cond.op === "not_equals" ? `${col("folder_role")} != ?` : `${col("folder_role")} = ?`, params: [String(cond.value ?? "")] };
    case "is_unread": return { sql: cond.op === "is_false" ? `${col("is_unread")} = 0` : `${col("is_unread")} = 1`, params: [] };
    case "is_flagged": return { sql: cond.op === "is_false" ? `${col("is_flagged")} = 0` : `${col("is_flagged")} = 1`, params: [] };
    case "flag_color": return { sql: `${col("flag_color")} = ?`, params: [String(cond.value ?? "")] };
    case "has_attachment": return { sql: cond.op === "is_false" ? `${col("has_attachments")} = 0` : `${col("has_attachments")} = 1`, params: [] };
    case "is_encrypted": return { sql: `${col("smime_state")} IN ('encrypted', 'signed_and_encrypted')`, params: [] };
    case "is_signed": return { sql: `${col("smime_state")} IN ('signed_valid', 'signed_untrusted', 'signed_and_encrypted')`, params: [] };
    case "is_vip": {
      const list = [...vipEmails];
      if (!list.length) return { sql: cond.op === "is_false" ? "1 = 1" : "1 = 0", params: [] };
      const likes = list.map(() => `${col("from_text")} LIKE ?`).join(" OR ");
      return { sql: cond.op === "is_false" ? `NOT (${likes})` : likes, params: list.map((e) => `%${e.toLowerCase()}%`) };
    }
    case "received_within_days": {
      const days = Math.max(1, Number(cond.value ?? 7));
      return { sql: `${col("date_ms")} >= ?`, params: [Date.now() - days * 86_400_000] };
    }
    case "size_gt_kb": {
      const kb = Math.max(1, Number(cond.value ?? 100));
      return { sql: `${col("size")} > ?`, params: [kb * 1024] };
    }
    default:
      return null;
  }
}

export function parseSearchQuery(raw: string): {
  freeText: string;
  from?: string;
  to?: string;
  subject?: string;
  inRole?: string;
  hasAttachment?: boolean;
  isUnread?: boolean;
  isFlagged?: boolean;
  afterMs?: number;
  beforeMs?: number;
} {
  const out: ReturnType<typeof parseSearchQuery> = { freeText: "" };
  const free: string[] = [];
  const tokens = raw.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];
  for (const tok of tokens) {
    const colon = tok.indexOf(":");
    if (colon > 0) {
      const k = tok.slice(0, colon).toLowerCase();
      const v = tok.slice(colon + 1).replace(/^"|"$/g, "");
      if (k === "from") { out.from = v; continue; }
      if (k === "to") { out.to = v; continue; }
      if (k === "subject") { out.subject = v; continue; }
      if (k === "in") { out.inRole = v.toLowerCase(); continue; }
      if (k === "has" && v.toLowerCase() === "attachment") { out.hasAttachment = true; continue; }
      if (k === "is" && v.toLowerCase() === "unread") { out.isUnread = true; continue; }
      if (k === "is" && v.toLowerCase() === "flagged") { out.isFlagged = true; continue; }
      if (k === "after") { const ts = Date.parse(v); if (Number.isFinite(ts)) { out.afterMs = ts; continue; } }
      if (k === "before") { const ts = Date.parse(v); if (Number.isFinite(ts)) { out.beforeMs = ts; continue; } }
    }
    free.push(tok.replace(/^"|"$/g, ""));
  }
  out.freeText = free.join(" ");
  return out;
}
