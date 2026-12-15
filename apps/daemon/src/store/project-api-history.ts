import type { AgentReplayDecision, AgentShellAction, AgentToolPlace } from "@real-bot/protocol";
import type { ChatContentPart, ChatMessage, ReplyCarry, ToolCall } from "../completions";
import { isoNow, ulid } from "../ids";
import { jsonColumnOr, type StoreContext } from "./shared";

export type ProjectApiMessageRole = "user" | "assistant" | "tool" | "summary";

export type ProjectApiMessageRow = {
  id: string;
  session_id: string;
  run_id: string | null;
  epoch: number;
  seq: number;
  role: ProjectApiMessageRole;
  content_json: string | null;
  tool_calls_json: string | null;
  tool_call_id: string | null;
  tool_name: string | null;
  carry_json: string | null;
  model: string | null;
  provider_id: string | null;
  place_json: string | null;
  action: string | null;
  decision_json: string | null;
  ok: number | null;
  started_at: string;
  ended_at: string | null;
};

export type StoredProjectApiMessage = {
  id: string;
  session_id: string;
  run_id: string | null;
  epoch: number;
  seq: number;
  role: ProjectApiMessageRole;
  content: string | ChatContentPart[] | null;
  tool_calls: ToolCall[] | null;
  tool_call_id: string | null;
  tool_name: string | null;
  carry: ReplyCarry | null;
  model: string | null;
  provider_id: string | null;
  place: AgentToolPlace | null;
  action: AgentShellAction | null;
  decision: AgentReplayDecision | null;
  ok: boolean | null;
  started_at: string;
  ended_at: string | null;
};

export type AppendProjectApiMessageInput = {
  sessionId: string;
  runId?: string | null;
  epoch?: number;
  role: ProjectApiMessageRole;
  content?: string | ChatContentPart[] | null;
  toolCalls?: ToolCall[] | null;
  toolCallId?: string | null;
  toolName?: string | null;
  carry?: ReplyCarry | null;
  model?: string | null;
  providerId?: string | null;
  place?: AgentToolPlace | null;
  action?: AgentShellAction | null;
  decision?: AgentReplayDecision | null;
  ok?: boolean | null;
  startedAt?: string;
  endedAt?: string | null;
};

function parseRow(row: ProjectApiMessageRow): StoredProjectApiMessage {
  return {
    id: row.id,
    session_id: row.session_id,
    run_id: row.run_id,
    epoch: row.epoch,
    seq: row.seq,
    role: row.role,
    content: row.content_json !== null ? jsonColumnOr<string | ChatContentPart[] | null>(row.content_json, null) : null,
    tool_calls: row.tool_calls_json !== null ? jsonColumnOr<ToolCall[] | null>(row.tool_calls_json, null) : null,
    tool_call_id: row.tool_call_id,
    tool_name: row.tool_name,
    carry: row.carry_json !== null ? jsonColumnOr<ReplyCarry | null>(row.carry_json, null) : null,
    model: row.model,
    provider_id: row.provider_id,
    place: row.place_json !== null ? jsonColumnOr<AgentToolPlace | null>(row.place_json, null) : null,
    action: (row.action as AgentShellAction | null) ?? null,
    decision: row.decision_json !== null ? jsonColumnOr<AgentReplayDecision | null>(row.decision_json, null) : null,
    ok: row.ok === null ? null : row.ok !== 0,
    started_at: row.started_at,
    ended_at: row.ended_at,
  };
}

/** The active context epoch for an endpoint project session (0 before any `/clear` or compaction). */
export function currentProjectApiEpoch(ctx: StoreContext, sessionId: string): number {
  const row = ctx.db
    .query<{ epoch: number | null }, [string]>(`SELECT MAX(epoch) AS epoch FROM project_api_messages WHERE session_id = ?`)
    .get(sessionId);
  return row?.epoch ?? 0;
}

/** Appends one message row to `project_api_messages`, allocating the next sequence number in its epoch. */
export function appendProjectApiMessage(ctx: StoreContext, input: AppendProjectApiMessageInput): StoredProjectApiMessage {
  const epoch = input.epoch ?? currentProjectApiEpoch(ctx, input.sessionId);
  const nextSeq =
    (ctx.db
      .query<{ seq: number | null }, [string, number]>(
        `SELECT MAX(seq) AS seq FROM project_api_messages WHERE session_id = ? AND epoch = ?`,
      )
      .get(input.sessionId, epoch)?.seq ?? 0) + 1;
  const id = ulid();
  const startedAt = input.startedAt ?? isoNow();
  const endedAt = input.endedAt ?? null;
  ctx.db.run(
    `INSERT INTO project_api_messages (
      id, session_id, run_id, epoch, seq, role, content_json, tool_calls_json,
      tool_call_id, tool_name, carry_json, model, provider_id, place_json, action,
      decision_json, ok, started_at, ended_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.sessionId,
      input.runId ?? null,
      epoch,
      nextSeq,
      input.role,
      input.content !== undefined ? JSON.stringify(input.content) : null,
      input.toolCalls && input.toolCalls.length > 0 ? JSON.stringify(input.toolCalls) : null,
      input.toolCallId ?? null,
      input.toolName ?? null,
      input.carry ? JSON.stringify(input.carry) : null,
      input.model ?? null,
      input.providerId ?? null,
      input.place ? JSON.stringify(input.place) : null,
      input.action ?? null,
      input.decision ? JSON.stringify(input.decision) : null,
      input.ok === undefined || input.ok === null ? null : input.ok ? 1 : 0,
      startedAt,
      endedAt,
    ],
  );
  const inserted = ctx.db
    .query<ProjectApiMessageRow, [string]>(`SELECT * FROM project_api_messages WHERE id = ?`)
    .get(id)!;
  return parseRow(inserted);
}

/** Active-epoch messages in order, used to build the model prompt for the next hop or run. */
export function listActiveProjectApiMessages(ctx: StoreContext, sessionId: string): StoredProjectApiMessage[] {
  const epoch = currentProjectApiEpoch(ctx, sessionId);
  return ctx.db
    .query<ProjectApiMessageRow, [string, number]>(
      `SELECT * FROM project_api_messages WHERE session_id = ? AND epoch = ? ORDER BY seq ASC, id ASC`,
    )
    .all(sessionId, epoch)
    .map(parseRow);
}

/** All messages across every epoch, ordered chronologically for task-map replay. */
export function listReplayProjectApiMessages(ctx: StoreContext, sessionId: string): StoredProjectApiMessage[] {
  return ctx.db
    .query<ProjectApiMessageRow, [string]>(
      `SELECT * FROM project_api_messages WHERE session_id = ? ORDER BY epoch ASC, seq ASC, id ASC`,
    )
    .all(sessionId)
    .map(parseRow);
}

/** Converts stored rows into `ChatMessage` entries ready for `completions.complete`. */
export function toChatMessages(rows: readonly StoredProjectApiMessage[]): ChatMessage[] {
  return rows.map((row): ChatMessage => {
    if (row.role === "summary") {
      return { role: "user", content: typeof row.content === "string" ? row.content : "" };
    }
    if (row.role === "tool") {
      return {
        role: "tool",
        tool_call_id: row.tool_call_id ?? "",
        content: row.content ?? "",
      };
    }
    if (row.role === "assistant") {
      return {
        role: "assistant",
        content: row.content ?? "",
        ...(row.tool_calls && row.tool_calls.length > 0 ? { tool_calls: row.tool_calls } : {}),
        ...(row.carry ? { carry: row.carry } : {}),
      };
    }
    return { role: "user", content: row.content ?? "" };
  });
}

/**
 * Starts a fresh context epoch (for `/clear`) while keeping earlier epochs intact for replay.
 * Inserts a hidden empty boundary or simply records a new epoch when the next message arrives —
 * we record a lightweight summary note so `currentProjectApiEpoch` advances immediately.
 */
export function advanceProjectApiEpoch(ctx: StoreContext, sessionId: string, note: string, runId?: string | null): number {
  const next = currentProjectApiEpoch(ctx, sessionId) + 1;
  appendProjectApiMessage(ctx, {
    sessionId,
    runId: runId ?? null,
    epoch: next,
    role: "summary",
    content: note,
  });
  return next;
}

/**
 * Replaces the active epoch with a compacted summary plus verbatim tail rows, preserving older
 * epochs intact so task-map replay keeps every tool call made before compaction.
 */
export function compactProjectApiHistory(
  ctx: StoreContext,
  sessionId: string,
  summaryText: string,
  tail: readonly StoredProjectApiMessage[],
  runId?: string | null,
): number {
  return ctx.db.transaction(() => {
    const next = currentProjectApiEpoch(ctx, sessionId) + 1;
    appendProjectApiMessage(ctx, {
      sessionId,
      runId: runId ?? null,
      epoch: next,
      role: "summary",
      content: summaryText,
    });
    for (const row of tail) {
      appendProjectApiMessage(ctx, {
        sessionId,
        runId: row.run_id,
        epoch: next,
        role: row.role,
        content: row.content,
        toolCalls: row.tool_calls,
        toolCallId: row.tool_call_id,
        toolName: row.tool_name,
        carry: row.carry,
        model: row.model,
        providerId: row.provider_id,
        // Avoid duplicating tool calls in replay: replay reads each call id once.
        place: null,
        action: null,
        decision: null,
        ok: row.ok,
        startedAt: row.started_at,
        endedAt: row.ended_at,
      });
    }
    return next;
  })();
}

/**
 * Ensures the active epoch has no dangling assistant `tool_calls` without matching `tool` results
 * (e.g. after Stop or a daemon restart mid-tool-execution). Endpoints reject subsequent requests
 * with 400 when any `tool_call_id` lacks a result.
 */
export function patchDanglingProjectToolCalls(
  ctx: StoreContext,
  sessionId: string,
  reason = "Interrupted before this tool call finished; its outcome is unknown.",
  runId?: string | null,
): number {
  const rows = listActiveProjectApiMessages(ctx, sessionId);
  const answered = new Set<string>();
  for (const row of rows) {
    if (row.role === "tool" && row.tool_call_id) answered.add(row.tool_call_id);
  }
  const missing: Array<{ id: string; name: string; model: string | null; providerId: string | null }> = [];
  for (const row of rows) {
    if (row.role !== "assistant" || !row.tool_calls?.length) continue;
    for (const call of row.tool_calls) {
      if (!answered.has(call.id)) {
        missing.push({ id: call.id, name: call.name, model: row.model, providerId: row.provider_id });
      }
    }
  }
  if (missing.length === 0) return 0;
  const now = isoNow();
  ctx.db.transaction(() => {
    for (const call of missing) {
      appendProjectApiMessage(ctx, {
        sessionId,
        runId: runId ?? null,
        role: "tool",
        toolCallId: call.id,
        toolName: call.name,
        content: JSON.stringify({ ok: false, error: reason }),
        model: call.model,
        providerId: call.providerId,
        ok: false,
        startedAt: now,
        endedAt: now,
      });
    }
  })();
  return missing.length;
}

/** Deletes all stored API history rows for a session (when clearing history or deleting the session). */
export function deleteProjectApiMessages(ctx: StoreContext, sessionId: string): void {
  ctx.db.run(`DELETE FROM project_api_messages WHERE session_id = ?`, [sessionId]);
}
