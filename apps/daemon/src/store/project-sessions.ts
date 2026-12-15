import type { Database } from "bun:sqlite";
import { isConsultTask, isProjectAgent, isProjectAgentMode, isProjectEffort, parseConsultSetting, parseProjectContext, type ProjectConsultSetting, type ProjectContextUsage, PROJECT_AGENT_AUTHOR, USER_MEMBER, type AgentRun, type AskAnswer, type AskSpec, type AgentRunApproval, type AgentRunStatus, type AgentRunTask, type AgentTask, type Message, type PermissionMode, type ProjectAgent, type ProjectAgentMode, type SessionDetail } from "@real-bot/protocol";
import type { ImportedSession } from "../agents/agent-sessions";
import { HttpError } from "../errors";
import { isoNow, ulid } from "../ids";
import { getMessage } from "./messages";
import { createNotification, updateNotificationActionState } from "./notifications";
import { appPermissionMode } from "./permissions";
import { getSession } from "./sessions";
import { jsonColumnOr, sessionRow, setSetting, type StoreContext } from "./shared";
import { insertSpend, type SpendInput } from "./spend";

/** Who a project session's agent lines are by: no Bot, so no Bot id (ADR 0095). */
export const AGENT_AUTHOR = PROJECT_AGENT_AUTHOR;

/**
 * Project sessions (ADR 0095). A `sessions` table made before them says `kind IN ('direct',
 * 'group')`; SQLite cannot widen a CHECK in place, so the table is made again with `project` in
 * it, the way `migrateAgentRunners` rebuilds `bots`: the definition as it stands with the one CHECK
 * widened, every row copied, its own indexes and triggers made again, no foreign key left dangling
 * that was not already. Then the project columns, additive. `agent_runs` is in schema.ts.
 */
export function migrateProjectSessions(db: Database): void {
  const table = db.query<{ sql: string }, []>(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'sessions'`).get()?.sql;
  if (table && !/'project'/.test(table)) {
    const widened = table.replace(/CHECK\s*\(\s*kind\s+IN\s*\(\s*'direct'\s*,\s*'group'\s*\)\s*\)/i, "CHECK (kind IN ('direct', 'group', 'project'))");
    if (widened === table) throw new Error("sessions has a kind CHECK this migration does not know how to widen");
    // A table that was ever renamed is stored as CREATE TABLE "sessions".
    const createNew = widened.replace(/^CREATE TABLE\s+(?:"sessions"|sessions\b)/i, "CREATE TABLE sessions_new");
    if (createNew === widened) throw new Error("sessions has a definition this migration does not know how to copy");
    const own = db
      .query<{ sql: string }, []>(`SELECT sql FROM sqlite_master WHERE tbl_name = 'sessions' AND type IN ('index', 'trigger') AND sql IS NOT NULL`)
      .all();
    const columns = db
      .query<{ name: string }, []>(`SELECT name FROM pragma_table_info('sessions')`)
      .all()
      .map((col) => `"${col.name}"`)
      .join(", ");
    const dangling = () => db.query(`PRAGMA foreign_key_check`).all().length;
    db.run(`PRAGMA foreign_keys = OFF`);
    db.run(`PRAGMA legacy_alter_table = ON`);
    try {
      db.transaction(() => {
        const before = dangling();
        db.run(createNew);
        db.run(`INSERT INTO sessions_new (${columns}) SELECT ${columns} FROM sessions`);
        db.run(`DROP TABLE sessions`);
        db.run(`ALTER TABLE sessions_new RENAME TO sessions`);
        for (const { sql } of own) db.run(sql);
        if (dangling() > before) throw new Error("sessions rebuild broke a foreign key");
      })();
    } finally {
      db.run(`PRAGMA legacy_alter_table = OFF`);
      db.run(`PRAGMA foreign_keys = ON`);
    }
  }
  const names = db.query<{ name: string }, []>(`PRAGMA table_info(sessions)`).all().map((row) => row.name);
  for (const name of ["project_dir", "project_agent", "project_config_dir", "project_agent_session", "project_source", "project_model", "project_effort", "project_mode", "project_parent_id", "project_consult", "project_context", "project_cost_baseline"]) {
    if (!names.includes(name)) db.run(`ALTER TABLE sessions ADD COLUMN ${name} TEXT`);
  }
  // One-time reset of any context usage saved before hardcoded model window guesses were removed.
  if (db.query<{ name: string }, []>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'settings'`).get()) {
    const done = db.query<{ value: string }, []>(`SELECT value FROM settings WHERE key = 'project_context_no_guess_v1'`).get();
    if (!done) {
      db.run(`UPDATE sessions SET project_context = NULL WHERE kind = 'project'`);
      db.run(`INSERT OR REPLACE INTO settings (key, value) VALUES ('project_context_no_guess_v1', '1')`);
    }
  }
  // What a run has going beside its reply (ADR 0095, 25). A table made before them has neither.
  const runs = db.query<{ name: string }, []>(`PRAGMA table_info(agent_runs)`).all().map((row) => row.name);
  if (runs.length > 0 && !runs.includes("tasks")) db.run(`ALTER TABLE agent_runs ADD COLUMN tasks TEXT`);
  if (runs.length > 0 && !runs.includes("idle")) db.run(`ALTER TABLE agent_runs ADD COLUMN idle INTEGER NOT NULL DEFAULT 0`);
  // The questions a run waits on you to answer (ADR 0095 addendum 2026-11-17).
  if (runs.length > 0 && !runs.includes("asks")) db.run(`ALTER TABLE agent_runs ADD COLUMN asks TEXT`);
}

export type ProjectOf = {
  dir: string;
  agent: ProjectAgent;
  configDir: string | null;
  /** For `endpoint` project sessions: the configured endpoint id (`Provider.id`), or null for default. */
  providerId: string | null;
  agentSession: string | null;
  source: string | null;
  /** The model its runs ask for; null leaves it to the agent's own default (your settings). */
  model: string | null;
  /** The thinking level its runs ask for; null leaves it to the agent's own default. */
  effort: string | null;
  /** `plan` while plan mode is on (ADR 0098): its runs start in it. */
  mode: ProjectAgentMode | null;
  /** A consultant's (ADR 0116): the session whose agent asked it in; null for every session of yours. */
  parentId: string | null;
  /** The composer's consultant switch (ADR 0116 addendum 2026-11-23); null when never set. */
  consult: ProjectConsultSetting | null;
  /** How much of the model's context window the session currently fills; null when not yet known. */
  context: ProjectContextUsage | null;
};

/** Every project session's directory: where, besides the workspace, the app may save a file. */
export function projectDirs(ctx: StoreContext): string[] {
  return ctx.db
    .query<{ project_dir: string }, []>(`SELECT DISTINCT project_dir FROM sessions WHERE kind = 'project' AND project_dir IS NOT NULL AND project_dir != ''`)
    .all()
    .map((row) => row.project_dir);
}

/** A project session's directory and agent, or null for any other conversation. */
export function projectOf(ctx: StoreContext, sessionId: string): ProjectOf | null {
  const row = ctx.db
    .query<{ kind: string; project_dir: string | null; project_agent: string | null; project_config_dir: string | null; project_provider_id: string | null; project_agent_session: string | null; project_source: string | null; project_model: string | null; project_effort: string | null; project_mode: string | null; project_parent_id: string | null; project_consult: string | null; project_context: string | null }, [string]>(
      `SELECT kind, project_dir, project_agent, project_config_dir, project_provider_id, project_agent_session, project_source, project_model, project_effort, project_mode, project_parent_id, project_consult, project_context FROM sessions WHERE id = ?`,
    )
    .get(sessionId);
  if (!row || row.kind !== "project" || !row.project_dir) return null;
  // Rows created before `project_agent` existed have NULL (Claude Code); an unknown value belongs
  // to another build and must never silently run under Claude Code.
  if (row.project_agent !== null && !isProjectAgent(row.project_agent)) return null;
  const agent: ProjectAgent = row.project_agent ?? "claude_code";
  return { dir: row.project_dir, agent, configDir: row.project_config_dir, providerId: row.project_provider_id ?? null,
    agentSession: row.project_agent_session, source: row.project_source, model: row.project_model,
    effort: isProjectEffort(agent, row.project_effort) ? row.project_effort : null,
    mode: isProjectAgentMode(row.project_mode) ? row.project_mode : null, parentId: row.project_parent_id,
    consult: parseConsultSetting(row.project_consult), context: parseProjectContext(row.project_context) };
}

/**
 * What a project session's agent may do without asking (ADR 0092): the app's mode, but a
 * consultant (ADR 0116) only looks — it was asked in to talk a plan over, not to change anything.
 */
export function projectPermissionMode(ctx: StoreContext, sessionId: string): PermissionMode {
  return projectOf(ctx, sessionId)?.parentId ? "read_only" : appPermissionMode(ctx);
}

/** A session's consultants (ADR 0116), oldest first. */
export function consultantsOf(ctx: StoreContext, parentId: string): string[] {
  return ctx.db
    .query<{ id: string }, [string]>(`SELECT id FROM sessions WHERE kind = 'project' AND project_parent_id = ? ORDER BY created_at, id`)
    .all(parentId)
    .map((row) => row.id);
}

/**
 * A consultant (ADR 0116): a project session in the asking session's directory, on another agent
 * (or the same one on another model or account), on `configDir` when named else that agent's
 * default account. It is named for whom it advises, as the spend view lists it; it is never named
 * by its first line.
 */
export function createConsultantSession(
  ctx: StoreContext,
  input: { parentId: string; agent: ProjectAgent; configDir?: string | null; providerId?: string | null; model: string | null; effort: string | null; name: string },
): SessionDetail {
  const parent = projectOf(ctx, input.parentId);
  if (!parent) throw new HttpError(404, "not_found", "not a project session");
  if (parent.parentId) throw new HttpError(422, "invalid_args", "a consultant asks no consultant of its own");
  const now = isoNow();
  const id = ulid();
  ctx.db.transaction(() => {
    ctx.db.run(
      `INSERT INTO sessions (id, kind, name, last_read_at, project_dir, project_agent, project_config_dir, project_provider_id, project_model, project_effort, project_parent_id, created_at, updated_at)
       VALUES (?, 'project', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, input.name, now, parent.dir, input.agent, input.configDir ?? null, input.providerId ?? null, input.model, input.effort, input.parentId, now, now],
    );
    ctx.db.run(`INSERT INTO session_participants (session_id, member, joined_at, left_at) VALUES (?, ?, ?, NULL)`, [id, USER_MEMBER, now]);
  })();
  return getSession(ctx, id);
}

/**
 * The agents' own sessions consultants ran in (ADR 0116), kept past the consultant's row: Antigravity
 * and Grok list every session they have and title each themselves, so nothing else tells one of
 * them from yours once the row is gone. Kept as `agent:id` lines in a setting no window reads.
 */
const CONSULTED_KEY = "consultant_agent_sessions";
const CONSULTED_KEEP = 2000;

function consultedSessions(ctx: StoreContext): string[] {
  const raw = ctx.db.query<{ value: string }, [string]>(`SELECT value FROM settings WHERE key = ?`).get(CONSULTED_KEY)?.value ?? "";
  return raw.split("\n").filter(Boolean);
}

/**
 * The model and thinking level a project session's runs ask for from the next step on, plan mode
 * on or off (ADR 0098), and the account its next run spends: a key left out stays, null goes back
 * to the agent's default (for the account, the daemon's own environment).
 */
export function tuneProjectSession(ctx: StoreContext, sessionId: string, change: { model?: string | null; effort?: string | null; mode?: ProjectAgentMode | null; configDir?: string | null; providerId?: string | null; consult?: ProjectConsultSetting | null }): SessionDetail {
  if (!projectOf(ctx, sessionId)) throw new HttpError(404, "not_found", "not a project session");
  // The consultant switch (ADR 0116 addendum 2026-11-23): with no members it is off.
  if (change.consult !== undefined) {
    const consult = change.consult ? { on: change.consult.on && change.consult.members.length > 0, members: change.consult.members } : null;
    ctx.db.run(`UPDATE sessions SET project_consult = ? WHERE id = ? AND kind = 'project'`, [consult ? JSON.stringify(consult) : null, sessionId]);
  }
  if (change.model !== undefined) ctx.db.run(`UPDATE sessions SET project_model = ? WHERE id = ? AND kind = 'project'`, [change.model, sessionId]);
  if (change.effort !== undefined) ctx.db.run(`UPDATE sessions SET project_effort = ? WHERE id = ? AND kind = 'project'`, [change.effort, sessionId]);
  if (change.mode !== undefined) ctx.db.run(`UPDATE sessions SET project_mode = ? WHERE id = ? AND kind = 'project'`, [change.mode, sessionId]);
  if (change.configDir !== undefined) ctx.db.run(`UPDATE sessions SET project_config_dir = ? WHERE id = ? AND kind = 'project'`, [change.configDir, sessionId]);
  if (change.providerId !== undefined) ctx.db.run(`UPDATE sessions SET project_provider_id = ? WHERE id = ? AND kind = 'project'`, [change.providerId, sessionId]);
  return getSession(ctx, sessionId);
}

/**
 * The agent's own session id, once a run has one: every later run resumes it. Null starts the next
 * run on a new one; with `startOver` on a new one rather than a branch of the terminal session it
 * carried on (Codex's `/new`), as clearing the history does.
 */
export function recordProjectAgentSession(ctx: StoreContext, sessionId: string, agentSession: string | null, startOver = false): void {
  ctx.db.run(`UPDATE sessions SET project_agent_session = ?${startOver ? ", project_source = NULL, project_context = NULL" : ""} WHERE id = ? AND kind = 'project'`, [agentSession, sessionId]);
  const project = agentSession ? projectOf(ctx, sessionId) : null;
  if (!project?.parentId) return;
  const line = `${project.agent}:${agentSession}`;
  const kept = consultedSessions(ctx);
  if (kept.includes(line)) return;
  setSetting(ctx, CONSULTED_KEY, [...kept, line].slice(-CONSULTED_KEEP).join("\n"));
}

/**
 * Updates how much of the model's context window a project session currently fills; null clears it
 * (after `/clear` or starting a new conversation). Skips writing when unchanged so no redundant
 * `session.upsert` event is emitted.
 */
export function recordProjectContext(ctx: StoreContext, sessionId: string, context: ProjectContextUsage | null): void {
  const clean = context ? parseProjectContext(context) : null;
  const serialized = clean ? JSON.stringify(clean) : null;
  const existing = ctx.db.query<{ project_context: string | null }, [string]>(`SELECT project_context FROM sessions WHERE id = ? AND kind = 'project'`).get(sessionId);
  if (!existing || existing.project_context === serialized) return;
  ctx.db.run(`UPDATE sessions SET project_context = ? WHERE id = ? AND kind = 'project'`, [serialized, sessionId]);
}

/**
 * The agent's sessions the app itself holds, which a list of your terminal sessions leaves out:
 * every project session's own, and the terminal sessions already carried on.
 */
export function knownAgentSessions(ctx: StoreContext, agent: ProjectAgent): Set<string> {
  const rows = ctx.db
    .query<{ project_agent_session: string | null; project_source: string | null }, [string]>(
      `SELECT project_agent_session, project_source FROM sessions WHERE kind = 'project' AND project_agent = ?`,
    )
    .all(agent);
  const consulted = consultedSessions(ctx).flatMap((line) => (line.startsWith(`${agent}:`) ? [line.slice(agent.length + 1)] : []));
  return new Set([...rows.flatMap((row) => [row.project_agent_session, row.project_source].filter((id): id is string => typeof id === "string" && id.length > 0)), ...consulted]);
}

/**
 * Records a project-session spend row for an agent whose reported `cost` is cumulative across
 * resumes of the same agent session (OpenCode): computes `max(0, totalCostTicks - baseline)` and
 * advances the baseline atomically in one transaction. A different `agentSession` (new, forked,
 * cleared) resets the baseline to 0 automatically.
 */
export function recordProjectCumulativeSpend(
  ctx: StoreContext,
  sessionId: string,
  input: Omit<SpendInput, "sessionId" | "costUsdTicks"> & { agentSession: string | null; totalCostTicks: number | null },
): void {
  ctx.db.transaction(() => {
    const raw = ctx.db
      .query<{ project_cost_baseline: string | null }, [string]>(`SELECT project_cost_baseline FROM sessions WHERE id = ? AND kind = 'project'`)
      .get(sessionId)?.project_cost_baseline ?? null;
    let baseline = 0;
    if (raw && input.agentSession) {
      try {
        const parsed = JSON.parse(raw) as { session?: unknown; ticks?: unknown };
        if (parsed.session === input.agentSession && typeof parsed.ticks === "number" && Number.isFinite(parsed.ticks) && parsed.ticks >= 0) {
          baseline = Math.round(parsed.ticks);
        }
      } catch {
        baseline = 0;
      }
    }
    const total = input.totalCostTicks !== null && Number.isFinite(input.totalCostTicks) && input.totalCostTicks >= 0 ? Math.round(input.totalCostTicks) : null;
    const delta = total !== null ? Math.max(0, total - baseline) : null;
    insertSpend(ctx, {
      kind: input.kind,
      purpose: input.purpose,
      sessionId,
      botId: input.botId,
      turnId: input.turnId,
      providerId: input.providerId,
      providerName: input.providerName,
      model: input.model,
      thinkingLevel: input.thinkingLevel,
      inputTokens: input.inputTokens,
      outputTokens: input.outputTokens,
      totalTokens: input.totalTokens,
      cachedTokens: input.cachedTokens,
      reasoningTokens: input.reasoningTokens,
      costUsdTicks: delta !== null && delta > 0 ? delta : null,
      estimatedCostUsdTicks: input.estimatedCostUsdTicks,
      missingReason: input.missingReason,
    });
    if (total !== null && input.agentSession) {
      const next = Math.max(baseline, total);
      ctx.db.run(`UPDATE sessions SET project_cost_baseline = ? WHERE id = ? AND kind = 'project'`, [
        JSON.stringify({ session: input.agentSession, ticks: next }),
        sessionId,
      ]);
    }
  })();
}

/** Each agent's name in the app's own lines about it. */
export const AGENT_NAMES: Record<ProjectAgent, string> = {
  claude_code: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
  grok: "Grok",
  opencode: "OpenCode",
  zcode: "ZCode",
  endpoint: "Model Endpoint",
};

/**
 * The line under a carried-in conversation: where it came from, what is not shown, and what
 * happened to your terminal's session — branched off and left as it was, unless the agent
 * cannot branch one (`continues`), when this session goes on in that same one.
 */
function importNote(agent: ProjectAgent, imported: ImportedSession, en: boolean, continues: boolean): string {
  const name = AGENT_NAMES[agent];
  const count = imported.lines.length;
  const tools = imported.tool_calls;
  if (en) {
    const left = continues
      ? `This is the same ${name} session as your terminal's: what is said here shows there too, so talk in one place at a time.`
      : `${name} remembers all of it; your terminal's session is left as it was.`;
    return `Carried on from the ${name} session "${imported.title}": ${count} lines above${tools > 0 ? `, ${tools} tool calls not shown` : ""}. ${left}`;
  }
  const left = continues
    ? `接着的是终端里同一个 ${name} 会话：这里说的话在终端里也看得到，别在两边同时说。`
    : `${name} 记得这些全部内容；终端里的原会话不受影响。`;
  return `从 ${name} 会话「${imported.title}」接过来：上面 ${count} 条${tools > 0 ? `，${tools} 次工具调用没有列出` : ""}。${left}`;
}

/** A new session's name is your first line, until something names it otherwise. */
export function nameProjectSessionIfUnnamed(ctx: StoreContext, sessionId: string, line: string): boolean {
  const name = line.replace(/\s+/g, " ").trim().slice(0, 60).trim();
  if (!name) return false;
  return ctx.db.run(`UPDATE sessions SET name = ? WHERE id = ? AND kind = 'project' AND name IS NULL`, [name, sessionId]).changes > 0;
}

/**
 * A project session in `dir`, or one carrying a terminal session on: what you said and the agent's
 * answers land at their own times, then a line saying where it came from. Everything in it is
 * read: the history is yours already. An agent that cannot branch a session (`continues`) goes on
 * in the terminal's own: it is the session's from the start.
 */
export function createProjectSession(
  ctx: StoreContext,
  input: { dir: string; agent: ProjectAgent; configDir: string | null; providerId?: string | null; model?: string | null; effort?: string | null; imported?: ImportedSession | null; continues?: boolean; locale: "zh" | "en" },
): SessionDetail {
  if (!input.dir.trim()) throw new HttpError(422, "invalid_args", "dir is required");
  const imported = input.imported ?? null;
  if (imported && imported.lines.length === 0) throw new HttpError(422, "invalid_args", "the session has nothing to carry on");
  const en = input.locale === "en";
  const now = isoNow();
  const id = ulid();
  ctx.db.transaction(() => {
    ctx.db.run(
      `INSERT INTO sessions (id, kind, name, last_read_at, project_dir, project_agent, project_config_dir, project_provider_id, project_model, project_effort, project_source, project_agent_session, created_at, updated_at)
       VALUES (?, 'project', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, imported?.title ?? null, now, input.dir, input.agent, input.configDir, input.providerId ?? null, input.model ?? null, input.effort ?? null, imported?.session_id ?? null, imported && input.continues ? imported.session_id : null, now, now],
    );
    ctx.db.run(`INSERT INTO session_participants (session_id, member, joined_at, left_at) VALUES (?, ?, ?, NULL)`, [id, USER_MEMBER, now]);
    if (!imported) return;
    const insert = ctx.db.prepare(`INSERT INTO messages (id, session_id, kind, author, body, hidden_from_bots, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)`);
    for (const line of imported.lines) {
      insert.run(ulid(), id, line.role === "user" ? "user" : "bot", line.role === "user" ? USER_MEMBER : AGENT_AUTHOR, line.text, line.at);
    }
    insert.run(ulid(), id, "system", "app", importNote(input.agent, imported, en, input.continues === true), now);
    const maxSeq = ctx.db.query<{ seq: number | null }, [string]>(`SELECT MAX(message_seq) AS seq FROM messages WHERE session_id = ?`).get(id)?.seq ?? 0;
    ctx.db.run(`UPDATE sessions SET read_through_seq = ? WHERE id = ?`, [maxSeq, id]);
  })();
  return getSession(ctx, id);
}

/** Whether `sessionId` is a top-level project session (not a hidden consultant session). */
function isNotifiableProject(ctx: StoreContext, sessionId: string): boolean {
  const row = ctx.db
    .query<{ kind: string; project_parent_id: string | null }, [string]>(
      "SELECT kind, project_parent_id FROM sessions WHERE id = ?",
    )
    .get(sessionId);
  return row?.kind === "project" && !row.project_parent_id;
}

/** The agent's reply (or a line it failed with), as the session's next line. */
export function insertAgentLine(ctx: StoreContext, sessionId: string, input: { kind: "bot" | "system"; body: string }): Message {
  sessionRow(ctx, sessionId);
  const id = ulid();
  const now = isoNow();
  ctx.db.run(
    `INSERT INTO messages (id, session_id, kind, author, body, hidden_from_bots, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)`,
    [id, sessionId, input.kind, input.kind === "bot" ? AGENT_AUTHOR : "app", input.body, now],
  );
  ctx.db.run(`UPDATE sessions SET updated_at = ? WHERE id = ?`, [now, sessionId]);
  if (input.kind === "bot" && input.body.trim().length > 0 && isNotifiableProject(ctx, sessionId)) {
    createNotification(ctx, {
      semantic_key: `reply:${id}`,
      kind: "reply",
      session_id: sessionId,
      message_id: id,
      created_at: now,
      action_state: "none",
    });
  }
  return getMessage(ctx, id);
}

/**
 * A question the session's agent asks you (ADR 0095 addendum 2026-11-17): an `ask` line, the card
 * a Bot's `ask_user` makes, with no turn (a project session has runs). Like the agent's other lines
 * it is no Bot's to read.
 */
export function insertAgentAsk(ctx: StoreContext, sessionId: string, input: { question: string; spec: AskSpec | null }): Message {
  sessionRow(ctx, sessionId);
  const id = ulid();
  const now = isoNow();
  ctx.db.run(
    `INSERT INTO messages (id, session_id, kind, author, body, ask_spec, hidden_from_bots, created_at) VALUES (?, ?, 'ask', ?, ?, ?, 1, ?)`,
    [id, sessionId, AGENT_AUTHOR, input.question, input.spec ? JSON.stringify(input.spec) : null, now],
  );
  ctx.db.run(`UPDATE sessions SET updated_at = ? WHERE id = ?`, [now, sessionId]);
  if (isNotifiableProject(ctx, sessionId)) {
    createNotification(ctx, {
      semantic_key: `ask:${id}`,
      kind: "ask",
      session_id: sessionId,
      message_id: id,
      created_at: now,
      action_state: "open",
    });
  }
  return getMessage(ctx, id);
}

/**
 * Your answer, written on the agent's question. Unlike a Bot's (`recordAskAnswer`) it is quoted
 * nowhere: a project session is no Bot's and belongs to no plan.
 */
export function recordAgentAskAnswer(ctx: StoreContext, askId: string, answer: AskAnswer): Message {
  const row = ctx.db.query<{ kind: string; session_id: string; ask_answer: string | null }, [string]>(`SELECT kind, session_id, ask_answer FROM messages WHERE id = ?`).get(askId);
  if (!row) throw new HttpError(404, "not_found", "message not found");
  if (row.kind !== "ask") throw new HttpError(422, "invalid_args", "only a question takes an answer");
  if (row.ask_answer) throw new HttpError(422, "invalid_args", "ask is no longer pending");
  ctx.db.run(`UPDATE messages SET ask_answer = ? WHERE id = ?`, [JSON.stringify(answer), askId]);
  ctx.db.run(`UPDATE sessions SET updated_at = ? WHERE id = ?`, [answer.answered_at, row.session_id]);
  updateNotificationActionState(ctx, `ask:${askId}`, "resolved", "resolved", true);
  return getMessage(ctx, askId);
}

type AgentRunRow = Omit<AgentRun, "approval" | "tasks" | "idle" | "asks"> & { approval: string | null; tasks: string | null; idle: number; asks?: string | null };

/**
 * A task cannot outlive its run: Stop, a failure or a restart ended whatever was still going, so
 * however the run ended, it is read the same way here.
 */
function tasksOfRow(row: AgentRunRow): AgentTask[] {
  const tasks = jsonColumnOr<AgentTask[]>(row.tasks, []);
  if (row.status === "running" || row.status === "waiting_approval") return tasks;
  return tasks.map((task) => (task.status === "running" ? { ...task, status: "stopped", ended_at: task.ended_at ?? row.updated_at } : task));
}

function toAgentRun(row: AgentRunRow): AgentRun {
  let approval: AgentRunApproval | null = null;
  try {
    approval = row.approval ? (JSON.parse(row.approval) as AgentRunApproval) : null;
  } catch {
    approval = null;
  }
  const live = row.status === "running" || row.status === "waiting_approval";
  const asks = live ? jsonColumnOr<string[]>(row.asks ?? null, []).filter((id) => typeof id === "string") : [];
  return { ...row, approval, tasks: tasksOfRow(row), idle: row.idle === 1 && row.status === "running", asks };
}

export function createAgentRun(ctx: StoreContext, sessionId: string): AgentRun {
  const id = ulid();
  const now = isoNow();
  ctx.db.run(`INSERT INTO agent_runs (id, session_id, status, created_at, updated_at) VALUES (?, ?, 'running', ?, ?)`, [id, sessionId, now, now]);
  return getAgentRun(ctx, id);
}

export function getAgentRun(ctx: StoreContext, id: string): AgentRun {
  const row = ctx.db.query<AgentRunRow, [string]>(`SELECT * FROM agent_runs WHERE id = ?`).get(id);
  if (!row) throw new HttpError(404, "not_found", "run not found");
  return toAgentRun(row);
}

/** The tasks of the session's runs, newest run first, up to `limit`: what an earlier run did still opens. */
export function agentTasksOfSession(ctx: StoreContext, sessionId: string, limit = 200): AgentRunTask[] {
  const rows = ctx.db.query<AgentRunRow, [string]>(`SELECT * FROM agent_runs WHERE session_id = ? AND tasks IS NOT NULL ORDER BY created_at DESC, id DESC`).all(sessionId);
  const out: AgentRunTask[] = [];
  for (const row of rows) {
    for (const task of tasksOfRow(row).reverse()) {
      if (out.length >= limit) return out;
      out.push({ ...task, run_id: row.id });
    }
  }
  return out;
}

/** The session's newest run, live or not; null before its first. */
export function latestAgentRun(ctx: StoreContext, sessionId: string): AgentRun | null {
  const row = ctx.db.query<AgentRunRow, [string]>(`SELECT * FROM agent_runs WHERE session_id = ? ORDER BY created_at DESC, id DESC LIMIT 1`).get(sessionId);
  return row ? toAgentRun(row) : null;
}

/** The runs at work or waiting on you, in any session, oldest first: what a window needs before any chat is open. */
export function listLiveAgentRuns(ctx: StoreContext): AgentRun[] {
  return ctx.db
    .query<AgentRunRow, []>(`SELECT * FROM agent_runs WHERE status IN ('running', 'waiting_approval') ORDER BY created_at, id`)
    .all()
    .map(toAgentRun);
}

function closeOpenAgentApprovalNotifs(
  ctx: StoreContext,
  runId: string,
  state: "resolved" | "voided",
): void {
  const rows = ctx.db
    .query<{ id: string }, [string]>(
      "SELECT id FROM notifications WHERE semantic_key LIKE ? AND action_state = 'open'",
    )
    .all(`agent_approval:${runId}:%`);
  // An agent approval lives only on the live run (no message row), so once resolved or voided
  // there is nothing left in the conversation to read about it.
  for (const row of rows) {
    updateNotificationActionState(ctx, { id: row.id }, state, state, true);
  }
}

export function updateAgentRun(
  ctx: StoreContext,
  id: string,
  patch: { status?: AgentRunStatus; activity?: string | null; partial?: string | null; approval?: AgentRunApproval | null; error?: string | null; tasks?: AgentTask[]; idle?: boolean; asks?: string[] },
): AgentRun {
  const prev = ctx.db
    .query<{ session_id: string; status: AgentRunStatus; asks: string | null }, [string]>(
      `SELECT session_id, status, asks FROM agent_runs WHERE id = ?`,
    )
    .get(id);
  const sets: string[] = [];
  const values: Array<string | number | null> = [];
  for (const key of ["status", "activity", "partial", "error"] as const) {
    if (patch[key] !== undefined) {
      sets.push(`${key} = ?`);
      values.push(patch[key] ?? null);
    }
  }
  if (patch.approval !== undefined) {
    sets.push(`approval = ?`);
    values.push(patch.approval ? JSON.stringify(patch.approval) : null);
  }
  if (patch.tasks !== undefined) {
    // A runner says its own list whole; the consultants asked on this run (ADR 0116) are not on
    // it, and stay as the app last wrote them.
    const consulting = patch.tasks.some(isConsultTask) ? [] : jsonColumnOr<AgentTask[]>(ctx.db.query<{ tasks: string | null }, [string]>(`SELECT tasks FROM agent_runs WHERE id = ?`).get(id)?.tasks ?? null, []).filter(isConsultTask);
    sets.push(`tasks = ?`);
    values.push(JSON.stringify([...patch.tasks, ...consulting]));
  }
  if (patch.idle !== undefined) {
    sets.push(`idle = ?`);
    values.push(patch.idle ? 1 : 0);
  }
  // A run that ended waits on nothing: whatever it asked can no longer be answered.
  const ended = patch.status !== undefined && patch.status !== "running" && patch.status !== "waiting_approval";
  if (patch.asks !== undefined || ended) {
    sets.push(`asks = ?`);
    values.push(!ended && patch.asks && patch.asks.length > 0 ? JSON.stringify(patch.asks) : null);
  }
  const now = isoNow();
  sets.push(`updated_at = ?`);
  values.push(now);
  ctx.db.run(`UPDATE agent_runs SET ${sets.join(", ")} WHERE id = ?`, [...values, id]);

  if (prev && isNotifiableProject(ctx, prev.session_id)) {
    const nextStatus = patch.status ?? prev.status;
    if (ended) {
      closeOpenAgentApprovalNotifs(ctx, id, "voided");
      for (const askId of jsonColumnOr<string[]>(prev.asks, [])) {
        if (typeof askId === "string" && askId.length > 0) {
          updateNotificationActionState(ctx, `ask:${askId}`, "voided", "voided");
        }
      }
    } else if (patch.approval === null || (patch.status !== undefined && patch.status !== "waiting_approval")) {
      closeOpenAgentApprovalNotifs(ctx, id, "resolved");
    }
    if (patch.approval && nextStatus === "waiting_approval") {
      closeOpenAgentApprovalNotifs(ctx, id, "voided");
      createNotification(ctx, {
        semantic_key: `agent_approval:${id}:${ulid()}`,
        kind: "approval",
        session_id: prev.session_id,
        created_at: now,
        action_state: "open",
      });
    }
    if (patch.status === "failed" && prev.status !== "failed") {
      createNotification(ctx, {
        semantic_key: `agent_failure:${id}`,
        kind: "failure",
        session_id: prev.session_id,
        fail_kind: "agent_failed",
        created_at: now,
        action_state: "open",
      });
    }
  }

  return getAgentRun(ctx, id);
}

/** At boot nothing runs yet: a run still marked live was cut by the last shutdown. */
export function interruptLiveAgentRuns(ctx: StoreContext): number {
  const live = ctx.db
    .query<{ id: string; asks: string | null }, []>(
      `SELECT id, asks FROM agent_runs WHERE status IN ('running', 'waiting_approval')`,
    )
    .all();
  for (const run of live) {
    closeOpenAgentApprovalNotifs(ctx, run.id, "voided");
    for (const askId of jsonColumnOr<string[]>(run.asks, [])) {
      if (typeof askId === "string" && askId.length > 0) {
        updateNotificationActionState(ctx, `ask:${askId}`, "voided", "voided");
      }
    }
  }
  return ctx.db.run(
    `UPDATE agent_runs SET status = 'interrupted', activity = NULL, approval = NULL, asks = NULL, updated_at = ? WHERE status IN ('running', 'waiting_approval')`,
    [isoNow()],
  ).changes;
}
