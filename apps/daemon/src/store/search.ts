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

/** Maximum message hits returned by a single search call, newest first. */
export const SEARCH_MESSAGE_LIMIT = 100;

function ftsPhrase(query: string): string {
  return `"${query.replace(/"/g, '""')}"`;
}

function codePointLen(text: string): number {
  let n = 0;
  for (const _ of text) n++;
  return n;
}

export function search(ctx: StoreContext, q: string, opts?: { messageLimit?: number }): SearchHit[] {
  const needle = requireNonEmpty("q", q).toLowerCase();
  const messageLimit = Math.max(1, Math.min(opts?.messageLimit ?? SEARCH_MESSAGE_LIMIT, 1000));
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

  const bots = listBots(ctx)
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

  const sessionHits = visibleSessions
    .filter((s) => (s.name ?? "").toLowerCase().includes(needle))
    .map((s) => ({
      kind: "session" as const,
      id: s.id,
      snippet: s.name ?? (titleFor(s.id) || s.kind),
      session_id: s.id,
      session_title: titleFor(s.id) || s.name || s.kind,
    }));

  // Message search: FTS5 trigram index for >= 3 code-point queries (O(log N) inverted index),
  // bounded SQLite scan with LIMIT for 1-2 char queries. Only slices the 160-char snippet into JS
  // instead of deserializing every message body in the database.
  type MessageSearchRow = {
    id: string;
    session_id: string;
    parent_id: string | null;
    snippet: string;
    matched: number;
  };
  let messageRows: MessageSearchRow[];
  if (codePointLen(needle) >= 3) {
    // Walk FTS5 postings directly in reverse rowid order (`SCAN ... VIRTUAL TABLE INDEX`) and
    // stop once `messageLimit` verified hits are collected, avoiding sorting thousands of FTS hits.
    messageRows = ctx.db
      .query<MessageSearchRow, [string, string, string, number]>(
        `SELECT m.id, m.session_id, m.parent_id, substr(m.body, 1, 160) AS snippet, 1 AS matched
         FROM messages_fts f
         JOIN messages m ON m.rowid = f.rowid
         JOIN sessions s ON s.id = m.session_id AND s.project_parent_id IS NULL
         WHERE messages_fts MATCH ?1
           AND m.kind != 'profile_change' AND ${notBotOnlyLine("m")}
           AND (instr(lower(m.body), ?2) > 0 OR instr(lower(COALESCE(json_extract(m.ask_answer, '$.custom'), '')), ?3) > 0)
         ORDER BY f.rowid DESC
         LIMIT ?4`,
      )
      .all(ftsPhrase(needle), needle, needle, messageLimit);
  } else {
    messageRows = ctx.db
      .query<MessageSearchRow, [string, string, number]>(
        `SELECT m.id, m.session_id, m.parent_id, substr(m.body, 1, 160) AS snippet, 1 AS matched
         FROM messages m
         JOIN sessions s ON s.id = m.session_id AND s.project_parent_id IS NULL
         WHERE m.kind != 'profile_change' AND ${notBotOnlyLine("m")}
           AND (instr(lower(m.body), ?1) > 0 OR instr(lower(COALESCE(json_extract(m.ask_answer, '$.custom'), '')), ?2) > 0)
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT ?3`,
      )
      .all(needle, needle, messageLimit);
  }

  const messages = messageRows
    .filter((m) => !consultants.has(m.session_id))
    .map((m) => ({
      kind: "message" as const,
      id: m.id,
      snippet: m.snippet,
      session_id: m.session_id,
      session_title: titleFor(m.session_id),
      parent_id: m.parent_id,
    }));

  const routines = listRoutines(ctx)
    .filter((r) => `${r.title} ${r.instruction}`.toLowerCase().includes(needle))
    .map((r) => ({ kind: "routine" as const, id: r.id, snippet: r.title }));
  const files = searchWorkspaceFiles(ctx, needle);
  return [...bots, ...sessionHits, ...messages, ...routines, ...files];
}

export function searchWorkspaceFiles(
  ctx: StoreContext,
  needle: string,
): Array<{ kind: "file"; path: string; snippet: string }> {
  const root = workspacePath(ctx);
  if (!root) return [];
  const hits: Array<{ kind: "file"; path: string; snippet: string }> = [];
  const walk = (abs: string, rel: string, depth: number) => {
    if (hits.length >= 40 || depth > 8) return;
    let entries;
    try {
      // `withFileTypes: true` reads `d_type` directly from readdir, avoiding a `statSync` syscall per entry.
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (hits.length >= 40) return;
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
      if (childRel.toLowerCase().includes(needle) || name.toLowerCase().includes(needle)) {
        hits.push({ kind: "file", path: childRel, snippet: childRel });
      }
    }
  };
  walk(root, ".", 0);
  return hits;
}
