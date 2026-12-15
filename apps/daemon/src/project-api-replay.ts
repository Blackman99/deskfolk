import { basename } from "node:path";
import { USER_MEMBER, type AgentReplay, type AgentReplayCall, type AgentReplayLine } from "@real-bot/protocol";
import type { Store } from "./store";

/**
 * Builds the task-map replay (`GET /v1/project-sessions/:id/replay`) for an `endpoint` project
 * session from its persisted `project_api_messages` rows and user `messages` rows.
 */
export function readEndpointReplay(store: Store, sessionId: string): AgentReplay {
  const rows = store.listReplayProjectApiMessages(sessionId);
  const calls: AgentReplayCall[] = [];
  const seenCallIds = new Set<string>();

  for (const row of rows) {
    if (row.role !== "tool" || !row.tool_call_id || !row.place) continue;
    if (seenCallIds.has(row.tool_call_id)) continue;
    seenCallIds.add(row.tool_call_id);
    const startMs = Date.parse(row.started_at);
    const endMs = row.ended_at ? Date.parse(row.ended_at) : startMs;
    const durationMs = Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, endMs - startMs) : 0;
    const file =
      row.place.zone === "project" || row.place.zone === "outside" || row.place.zone === "claude_home"
        ? (row.place.path ? basename(row.place.path) : null)
        : null;
    calls.push({
      id: row.tool_call_id,
      at: row.started_at,
      agent_id: null,
      tool: row.tool_name ?? "tool",
      place: row.place,
      ...(row.action ? { action: row.action } : {}),
      model: row.model,
      file,
      ok: row.ok !== false,
      duration_ms: durationMs,
      decision: row.decision,
    });
  }

  const said: AgentReplayLine[] = [];
  const messages = store.db
    .query<{ kind: string; author: string; body: string; created_at: string; ask_answer: string | null }, [string]>(
      `SELECT kind, author, body, created_at, ask_answer
       FROM messages
       WHERE session_id = ? AND withdrawn_at IS NULL AND kind IN ('user', 'ask')
       ORDER BY created_at ASC, rowid ASC`,
    )
    .all(sessionId);
  for (const msg of messages) {
    if (msg.kind === "user" && msg.author === USER_MEMBER && msg.body.trim()) {
      said.push({ kind: "say", at: msg.created_at, text: msg.body });
    } else if (msg.kind === "ask" && msg.ask_answer) {
      try {
        const parsed = JSON.parse(msg.ask_answer) as { selected?: string[]; custom?: string | null; answered_at?: string };
        const ans = [...(parsed.selected ?? []), ...(parsed.custom ? [parsed.custom] : [])].join("; ");
        said.push({
          kind: "answer",
          at: parsed.answered_at ?? msg.created_at,
          asked_at: msg.created_at,
          questions: [msg.body],
          answers: [ans],
        });
      } catch {
        // ignore malformed ask answer
      }
    }
  }

  return {
    session_id: sessionId,
    agent_session: null,
    source_session: null,
    calls,
    subagents: [],
    said,
  };
}
