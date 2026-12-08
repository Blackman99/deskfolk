import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { USER_MEMBER, type SearchHit, type SessionParticipant } from "@real-bot/protocol";
import { listBots } from "./bots";
import { notBotOnlyLine } from "./check-backs";
import { listRoutines } from "./routines";
import { listParticipants } from "./sessions";
import {
  requireNonEmpty,
  sessionRow,
  sessionSearchTitle,
  workspacePath,
  type ParticipantRow,
  type SessionRow,
  type StoreContext,
} from "./shared";

/** Default message hits returned per page, newest first. Older hits load via `cursor`. */
export const SEARCH_MESSAGE_LIMIT = 200;

export type SearchPage = {
  items: SearchHit[];
  next: string | null;
};

function ftsPhrase(query: string): string {
  return `"${query.replace(/"/g, '""')}"`;
}

function codePointLen(text: string): number {
  let n = 0;
  for (const _ of text) n++;
  return n;
}

/**
 * SQLite's built-in `lower()` folds ASCII only (`A-Z` -> `a-z`). Pure ASCII and CJK/caseless
 * queries can run exact matching inside SQLite; queries with cased non-ASCII letters (e.g.
 * Cyrillic or accented Latin) verify in JS via Unicode `.toLowerCase()`.
 */
function needsUnicodeCaseFold(needleLower: string): boolean {
  const nonAscii = needleLower.replace(/[\x00-\x7f]/g, "");
  return nonAscii.length > 0 && nonAscii.toUpperCase() !== nonAscii;
}

function parseCustomAskAnswer(raw: string | null): string {
  if (!raw) return "";
  try {
    const parsed = JSON.parse(raw) as { custom?: unknown } | null;
    return typeof parsed?.custom === "string" ? parsed.custom : "";
  } catch {
    return "";
  }
}

function parseRowidCursor(cursor: string | null | undefined): number | null {
  if (!cursor || !cursor.startsWith("r:")) return null;
  const n = Number(cursor.slice(2));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function parseCreatedCursor(cursor: string | null | undefined): { created_at: string; id: string } | null {
  if (!cursor || !cursor.startsWith("c:")) return null;
  const rest = cursor.slice(2);
  const sep = rest.indexOf("|");
  if (sep <= 0 || sep === rest.length - 1) return null;
  return { created_at: rest.slice(0, sep), id: rest.slice(sep + 1) };
}

export function search(ctx: StoreContext, q: string, opts?: { messageLimit?: number }): SearchHit[] {
  return searchPage(ctx, q, opts).items;
}

export function searchPage(
  ctx: StoreContext,
  q: string,
  opts?: { messageLimit?: number; cursor?: string | null },
): SearchPage {
  const needle = requireNonEmpty("q", q).toLowerCase();
  const messageLimit = Math.max(1, Math.min(opts?.messageLimit ?? SEARCH_MESSAGE_LIMIT, 1000));
  const cursor = opts?.cursor ?? null;
  const isContinuation = cursor !== null;
  const botNames = new Map(
    ctx.db
      .query<{ id: string; name: string }, []>(`SELECT id, name FROM bots`)
      .all()
      .map((row) => [row.id, row.name] as const),
  );
  const deletedBotIds = new Set(
    ctx.db
      .query<{ id: string }, []>(`SELECT id FROM bots WHERE deleted_at IS NOT NULL`)
      .all()
      .map((r) => r.id),
  );

  // Lightweight session/participant read for title resolution (avoids `listSessions()` hydration).
  const allSessions = ctx.db
    .query<Pick<SessionRow, "id" | "kind" | "name" | "project_parent_id">, []>(
      `SELECT id, kind, name, project_parent_id FROM sessions ORDER BY updated_at DESC, id DESC`,
    )
    .all();
  const allParticipants = ctx.db
    .query<ParticipantRow, []>(`SELECT * FROM session_participants`)
    .all();
  const participantsBySession = new Map<string, SessionParticipant[]>();
  for (const p of allParticipants) {
    const list = participantsBySession.get(p.session_id) ?? [];
    list.push({ member: p.member, joined_at: p.joined_at, left_at: p.left_at });
    participantsBySession.set(p.session_id, list);
  }

  // A consultant (ADR 0116) is no conversation of its own: neither it nor its lines are found.
  const consultants = new Set<string>();
  const titles = new Map<string, string>();
  const youBotByPeer = new Map<string, string>();
  const visibleSessions: Array<Pick<SessionRow, "id" | "kind" | "name">> = [];

  for (const session of allSessions) {
    if (session.project_parent_id !== null) {
      consultants.add(session.id);
      continue;
    }
    const parts = participantsBySession.get(session.id) ?? [];
    const active = parts.filter((p) => p.left_at === null).map((p) => p.member);
    if (session.kind === "direct") {
      const peer = active.find((m) => m !== USER_MEMBER);
      if (peer && deletedBotIds.has(peer)) continue;
      if (active.some((m) => deletedBotIds.has(m))) continue;
      if (active.includes(USER_MEMBER) && peer) youBotByPeer.set(peer, session.id);
    }
    visibleSessions.push(session);
    titles.set(session.id, sessionSearchTitle(session, parts, botNames));
  }

  const titleFor = (sessionId: string): string => {
    const cached = titles.get(sessionId);
    if (cached !== undefined) return cached;
    try {
      const session = sessionRow(ctx, sessionId);
      const title = sessionSearchTitle(session, listParticipants(ctx, sessionId), botNames);
      titles.set(sessionId, title);
      return title;
    } catch {
      return "";
    }
  };

  const bots = isContinuation
    ? []
    : listBots(ctx)
        .filter((b) => `${b.name} ${b.duties} ${b.boundaries}`.toLowerCase().includes(needle))
        .map((b) => {
          const sessionId = youBotByPeer.get(b.id);
          return {
            kind: "bot" as const,
            id: b.id,
            snippet: b.duties ? b.duties : b.name,
            session_id: sessionId,
            session_title: b.name,
            avatar: b.avatar ?? null,
          };
        });

  const sessionHits = isContinuation
    ? []
    : visibleSessions
        .filter((s) => (s.name ?? "").toLowerCase().includes(needle))
        .map((s) => ({
          kind: "session" as const,
          id: s.id,
          snippet: s.name ?? (titleFor(s.id) || s.kind),
          session_id: s.id,
          session_title: titleFor(s.id) || s.name || s.kind,
        }));

  // Message search: FTS5 trigram index for >= 3 code-point queries (O(log N) inverted index,
  // native Unicode case folding), bounded SQLite scan with cursor for 1-2 char queries.
  // Queries `messageLimit + 1` rows so callers receive an explicit `next` cursor when older hits exist.
  type MessageHitRow = {
    rowid: number;
    id: string;
    session_id: string;
    parent_id: string | null;
    created_at: string;
    snippet: string;
  };
  type RawMessageCandidate = {
    rowid: number;
    id: string;
    session_id: string;
    parent_id: string | null;
    created_at: string;
    body: string;
    ask_answer: string | null;
  };

  const useFts = codePointLen(needle) >= 3;
  const unicodeFold = needsUnicodeCaseFold(needle);
  const fetchLimit = messageLimit + 1;
  let matchedRows: MessageHitRow[] = [];

  if (useFts) {
    const beforeRowid = parseRowidCursor(cursor);
    if (cursor !== null && beforeRowid === null) return { items: [], next: null };
    if (!unicodeFold) {
      matchedRows = beforeRowid !== null
        ? ctx.db
            .query<MessageHitRow, [string, number, string, string, number]>(
              `SELECT m.rowid, m.id, m.session_id, m.parent_id, m.created_at, substr(m.body, 1, 160) AS snippet
               FROM messages_fts f
               JOIN messages m ON m.rowid = f.rowid
               JOIN sessions s ON s.id = m.session_id AND s.project_parent_id IS NULL
               WHERE messages_fts MATCH ?1
                 AND f.rowid < ?2
                 AND m.kind != 'profile_change' AND ${notBotOnlyLine("m")}
                 AND (instr(lower(m.body), ?3) > 0 OR instr(lower(COALESCE(json_extract(m.ask_answer, '$.custom'), '')), ?4) > 0)
               ORDER BY f.rowid DESC
               LIMIT ?5`,
            )
            .all(ftsPhrase(needle), beforeRowid, needle, needle, fetchLimit)
        : ctx.db
            .query<MessageHitRow, [string, string, string, number]>(
              `SELECT m.rowid, m.id, m.session_id, m.parent_id, m.created_at, substr(m.body, 1, 160) AS snippet
               FROM messages_fts f
               JOIN messages m ON m.rowid = f.rowid
               JOIN sessions s ON s.id = m.session_id AND s.project_parent_id IS NULL
               WHERE messages_fts MATCH ?1
                 AND m.kind != 'profile_change' AND ${notBotOnlyLine("m")}
                 AND (instr(lower(m.body), ?2) > 0 OR instr(lower(COALESCE(json_extract(m.ask_answer, '$.custom'), '')), ?3) > 0)
               ORDER BY f.rowid DESC
               LIMIT ?4`,
            )
            .all(ftsPhrase(needle), needle, needle, fetchLimit);
    } else {
      // FTS5 trigram folds Unicode case natively; verify `body` / `ask_answer.custom` in JS so
      // non-ASCII case (Cyrillic, Greek, accented Latin) never falls through SQLite's ASCII `lower()`.
      const phrase = ftsPhrase(needle);
      const batchSize = Math.max(fetchLimit * 2, 128);
      let cursorRowid = beforeRowid;
      const stmtFirst = ctx.db.query<RawMessageCandidate, [string, number]>(
        `SELECT m.rowid, m.id, m.session_id, m.parent_id, m.created_at, m.body, m.ask_answer
         FROM messages_fts f
         JOIN messages m ON m.rowid = f.rowid
         JOIN sessions s ON s.id = m.session_id AND s.project_parent_id IS NULL
         WHERE messages_fts MATCH ?1
           AND m.kind != 'profile_change' AND ${notBotOnlyLine("m")}
         ORDER BY f.rowid DESC
         LIMIT ?2`,
      );
      const stmtNext = ctx.db.query<RawMessageCandidate, [string, number, number]>(
        `SELECT m.rowid, m.id, m.session_id, m.parent_id, m.created_at, m.body, m.ask_answer
         FROM messages_fts f
         JOIN messages m ON m.rowid = f.rowid
         JOIN sessions s ON s.id = m.session_id AND s.project_parent_id IS NULL
         WHERE messages_fts MATCH ?1
           AND f.rowid < ?2
           AND m.kind != 'profile_change' AND ${notBotOnlyLine("m")}
         ORDER BY f.rowid DESC
         LIMIT ?3`,
      );
      while (matchedRows.length < fetchLimit) {
        const batch = cursorRowid !== null ? stmtNext.all(phrase, cursorRowid, batchSize) : stmtFirst.all(phrase, batchSize);
        if (batch.length === 0) break;
        for (const row of batch) {
          if (row.body.toLowerCase().includes(needle) || parseCustomAskAnswer(row.ask_answer).toLowerCase().includes(needle)) {
            matchedRows.push({
              rowid: row.rowid,
              id: row.id,
              session_id: row.session_id,
              parent_id: row.parent_id,
              created_at: row.created_at,
              snippet: row.body.slice(0, 160),
            });
            if (matchedRows.length >= fetchLimit) break;
          }
        }
        if (batch.length < batchSize) break;
        cursorRowid = batch[batch.length - 1]!.rowid;
      }
    }
  } else {
    const beforeCreated = parseCreatedCursor(cursor);
    if (cursor !== null && beforeCreated === null) return { items: [], next: null };
    if (!unicodeFold) {
      matchedRows = beforeCreated !== null
        ? ctx.db
            .query<MessageHitRow, [string, string, string, string, string, number]>(
              `SELECT m.rowid, m.id, m.session_id, m.parent_id, m.created_at, substr(m.body, 1, 160) AS snippet
               FROM messages m
               JOIN sessions s ON s.id = m.session_id AND s.project_parent_id IS NULL
               WHERE m.kind != 'profile_change' AND ${notBotOnlyLine("m")}
                 AND (m.created_at < ?1 OR (m.created_at = ?2 AND m.id < ?3))
                 AND (instr(lower(m.body), ?4) > 0 OR instr(lower(COALESCE(json_extract(m.ask_answer, '$.custom'), '')), ?5) > 0)
               ORDER BY m.created_at DESC, m.id DESC
               LIMIT ?6`,
            )
            .all(beforeCreated.created_at, beforeCreated.created_at, beforeCreated.id, needle, needle, fetchLimit)
        : ctx.db
            .query<MessageHitRow, [string, string, number]>(
              `SELECT m.rowid, m.id, m.session_id, m.parent_id, m.created_at, substr(m.body, 1, 160) AS snippet
               FROM messages m
               JOIN sessions s ON s.id = m.session_id AND s.project_parent_id IS NULL
               WHERE m.kind != 'profile_change' AND ${notBotOnlyLine("m")}
                 AND (instr(lower(m.body), ?1) > 0 OR instr(lower(COALESCE(json_extract(m.ask_answer, '$.custom'), '')), ?2) > 0)
               ORDER BY m.created_at DESC, m.id DESC
               LIMIT ?3`,
            )
            .all(needle, needle, fetchLimit);
    } else {
      const batchSize = 500;
      let cur = beforeCreated;
      const stmtFirst = ctx.db.query<RawMessageCandidate, [number]>(
        `SELECT m.rowid, m.id, m.session_id, m.parent_id, m.created_at, m.body, m.ask_answer
         FROM messages m
         JOIN sessions s ON s.id = m.session_id AND s.project_parent_id IS NULL
         WHERE m.kind != 'profile_change' AND ${notBotOnlyLine("m")}
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT ?1`,
      );
      const stmtNext = ctx.db.query<RawMessageCandidate, [string, string, string, number]>(
        `SELECT m.rowid, m.id, m.session_id, m.parent_id, m.created_at, m.body, m.ask_answer
         FROM messages m
         JOIN sessions s ON s.id = m.session_id AND s.project_parent_id IS NULL
         WHERE m.kind != 'profile_change' AND ${notBotOnlyLine("m")}
           AND (m.created_at < ?1 OR (m.created_at = ?2 AND m.id < ?3))
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT ?4`,
      );
      while (matchedRows.length < fetchLimit) {
        const batch = cur !== null ? stmtNext.all(cur.created_at, cur.created_at, cur.id, batchSize) : stmtFirst.all(batchSize);
        if (batch.length === 0) break;
        for (const row of batch) {
          if (row.body.toLowerCase().includes(needle) || parseCustomAskAnswer(row.ask_answer).toLowerCase().includes(needle)) {
            matchedRows.push({
              rowid: row.rowid,
              id: row.id,
              session_id: row.session_id,
              parent_id: row.parent_id,
              created_at: row.created_at,
              snippet: row.body.slice(0, 160),
            });
            if (matchedRows.length >= fetchLimit) break;
          }
        }
        if (batch.length < batchSize) break;
        const tail = batch[batch.length - 1]!;
        cur = { created_at: tail.created_at, id: tail.id };
      }
    }
  }

  const hasMore = matchedRows.length > messageLimit;
  const pageRows = hasMore ? matchedRows.slice(0, messageLimit) : matchedRows;
  const lastRow = pageRows[pageRows.length - 1];
  const next = hasMore && lastRow
    ? useFts
      ? `r:${lastRow.rowid}`
      : `c:${lastRow.created_at}|${lastRow.id}`
    : null;

  const messages = pageRows
    .filter((m) => !consultants.has(m.session_id))
    .map((m) => ({
      kind: "message" as const,
      id: m.id,
      snippet: m.snippet,
      session_id: m.session_id,
      session_title: titleFor(m.session_id),
      parent_id: m.parent_id,
    }));

  const routines = isContinuation
    ? []
    : listRoutines(ctx)
        .filter((r) => `${r.title} ${r.instruction}`.toLowerCase().includes(needle))
        .map((r) => ({ kind: "routine" as const, id: r.id, snippet: r.title }));
  const files = isContinuation ? [] : searchWorkspaceFiles(ctx, needle);
  return { items: [...bots, ...sessionHits, ...messages, ...routines, ...files], next };
}

const WORKSPACE_FILE_CACHE_TTL_MS = 5_000;
const WORKSPACE_FILE_CACHE_MAX_ENTRIES = 15_000;
const WORKSPACE_FILE_CACHE_MAX_ROOTS = 4;

type WorkspaceFileCacheEntry = {
  builtAt: number;
  rootMtimeMs: number;
  complete: boolean;
  files: Array<{ rel: string; lowerRel: string }>;
};

const workspaceFileCache = new Map<string, WorkspaceFileCacheEntry>();

/** Clears the short-lived workspace file list cache used by {@link searchWorkspaceFiles}. */
export function invalidateWorkspaceFileCache(root?: string): void {
  if (root) workspaceFileCache.delete(root);
  else workspaceFileCache.clear();
}

function readWorkspaceFileIndex(root: string): WorkspaceFileCacheEntry | null {
  let rootMtimeMs = 0;
  try {
    rootMtimeMs = statSync(root).mtimeMs;
  } catch {
    return null;
  }
  const now = Date.now();
  const cached = workspaceFileCache.get(root);
  if (cached && cached.rootMtimeMs === rootMtimeMs && now - cached.builtAt < WORKSPACE_FILE_CACHE_TTL_MS) {
    return cached;
  }
  const files: Array<{ rel: string; lowerRel: string }> = [];
  let complete = true;
  const walk = (abs: string, rel: string, depth: number) => {
    if (!complete || depth > 8) return;
    let entries;
    try {
      // `withFileTypes: true` reads `d_type` directly from readdir, avoiding a `statSync` syscall per entry.
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!complete) return;
      const name = entry.name;
      if (name === ".git" || name === "node_modules" || name === ".DS_Store") continue;
      if (name.startsWith(".") && name !== ".env") continue;
      const childAbs = join(abs, name);
      const childRel = rel === "." ? name : `${rel}/${name}`;
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink() || (!isDir && !isFile)) {
        try {
          const st = statSync(childAbs);
          isDir = st.isDirectory();
          isFile = st.isFile();
        } catch {
          continue;
        }
      }
      if (isDir) {
        walk(childAbs, childRel, depth + 1);
        continue;
      }
      if (!isFile) continue;
      if (files.length >= WORKSPACE_FILE_CACHE_MAX_ENTRIES) {
        complete = false;
        return;
      }
      files.push({ rel: childRel, lowerRel: childRel.toLowerCase() });
    }
  };
  walk(root, ".", 0);
  const entry: WorkspaceFileCacheEntry = { builtAt: now, rootMtimeMs, complete, files };
  if (workspaceFileCache.size >= WORKSPACE_FILE_CACHE_MAX_ROOTS && !workspaceFileCache.has(root)) {
    const oldestKey = workspaceFileCache.keys().next().value;
    if (oldestKey !== undefined) workspaceFileCache.delete(oldestKey);
  }
  workspaceFileCache.set(root, entry);
  return entry;
}

export function searchWorkspaceFiles(
  ctx: StoreContext,
  needle: string,
): Array<{ kind: "file"; path: string; snippet: string }> {
  const root = workspacePath(ctx);
  if (!root) return [];
  const index = readWorkspaceFileIndex(root);
  if (!index) return [];
  const hits: Array<{ kind: "file"; path: string; snippet: string }> = [];
  for (const file of index.files) {
    if (file.lowerRel.includes(needle)) {
      hits.push({ kind: "file", path: file.rel, snippet: file.rel });
      if (hits.length >= 40) break;
    }
  }
  return hits;
}
