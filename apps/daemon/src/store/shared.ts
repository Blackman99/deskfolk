/**
 * Shared ground for the store modules: the database context every module receives, the raw row
 * shapes, and the small primitives (settings map, row lookups, validators) that more than one
 * domain needs. Domain modules (`bots.ts`, `sessions.ts`, …) import from here and from each other
 * in one direction only; the `Store` facade in `index.ts` wires them together.
 */
import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Database } from "bun:sqlite";
import {
  API_FORMATS,
  SPEECH_KEYCHAIN_NAME,
  USER_MEMBER,
  compactFolkAvatar,
  generateBoringAvatar,
  isApiFormat,
  isWorkspaceId,
  isBotRunner,
  isAgentEffort,
  isPermissionMode,
  type ApiFormat,
  type Approval,
  type Bot,
  type Message,
  type ProjectAgent,
  type ProjectAgentMode,
  type SessionKind,
  type SessionParticipant,
  type Turn,
} from "@real-bot/protocol";
import { HttpError } from "../errors";
import { isoNow } from "../ids";
import { isAbsoluteHostPath } from "../workspace-paths";
import { parseStoredThinkingLevel } from "../models";
import { Transactions } from "./transactions";
import { ulid } from "../ids";
import { sha256 } from "../request-digest";

export type StoreOptions = {
  filename?: string;
  endpointKey?: EndpointKeyStore;
  /**
   * What a brand new database's `locale` starts as: the system's language (`system-language.ts`),
   * asked only when the database is created. Tests leave it out, so a new database starts in 中文
   * whatever language the machine running them is in.
   */
  firstLocale?: () => "zh" | "en" | null;
};

export type EndpointKeyStore = {
  get(name?: string): Promise<string | null>;
  set(value: string, name?: string): Promise<void>;
  delete(name?: string): Promise<void>;
};

/** Keychain access with a per-process cache; `peek` is the synchronous cache read `auth_set` needs. */
export class KeyCache {
  private readonly cached = new Map<string, string | null>();
  private readonly versions = new Map<string, number>();
  private readonly writing = new Set<string>();

  constructor(private readonly keys: EndpointKeyStore, private readonly db: Database, private readonly changed: (name: string) => void = () => {}) {}

  async read(name: string): Promise<string | null> {
    if (this.pending(name)) return null;
    if (this.cached.has(name)) return this.cached.get(name) ?? null;
    const version = this.versions.get(name) ?? 0;
    const value = await this.keys.get(name);
    if (version !== (this.versions.get(name) ?? 0)) return this.read(name);
    if (this.cached.has(name)) return this.cached.get(name) ?? null;
    this.cached.set(name, value);
    if (value != null) this.changed(name);
    return value;
  }

  /** Empty value deletes the entry. */
  async write(name: string, value: string): Promise<void> {
    this.versions.set(name, (this.versions.get(name) ?? 0) + 1);
    const before = this.peek(name) != null;
    if (value.length === 0) await this.keys.delete(name);
    else await this.keys.set(value, name);
    this.cached.set(name, value.length ? value : null);
    if (before !== (this.peek(name) != null)) this.changed(name);
  }

  pending(name: string): boolean {
    return Boolean(this.db.query("SELECT 1 FROM pending_keys WHERE name = ?").get(name));
  }

  markPending(name: string, value: string, owner?: { deviceId: string; requestId: string }): void {
    if (this.pending(name)) throw new HttpError(409, "conflict", "credential write is pending; retry its request id");
    this.db.run("INSERT INTO pending_keys(name, value_sha256, operation_id, device_id, request_id) VALUES (?, ?, ?, ?, ?)", [name, sha256(value), ulid(), owner?.deviceId ?? null, owner?.requestId ?? null]);
    this.versions.set(name, (this.versions.get(name) ?? 0) + 1);
    if (name.startsWith("endpoint-api-key:") || name === SPEECH_KEYCHAIN_NAME) this.db.run("UPDATE request_meta SET settings_rev = settings_rev + 1 WHERE singleton = 1");
  }

  async finishPending(name: string, value: string): Promise<void> {
    const row = this.db.query<{ value_sha256: string }, [string]>("SELECT value_sha256 FROM pending_keys WHERE name = ?").get(name);
    if (!row) return;
    if (row.value_sha256 !== sha256(value)) throw new HttpError(409, "conflict", "credential digest changed");
    if (this.writing.has(name)) throw new HttpError(409, "conflict", "credential write is in progress");
    this.writing.add(name);
    try { await this.write(name, value); } catch (error) { this.writing.delete(name); throw error; }
  }

  isWriting(name: string): boolean { return this.writing.has(name); }
  releaseWriting(name: string): void { this.writing.delete(name); }

  clearPending(name: string): void {
    this.writing.delete(name);
    const changed = this.db.query("DELETE FROM pending_keys WHERE name = ? RETURNING name").get(name);
    if (changed && (name.startsWith("endpoint-api-key:") || name === SPEECH_KEYCHAIN_NAME)) this.db.run("UPDATE request_meta SET settings_rev = settings_rev + 1 WHERE singleton = 1");
  }

  peek(name: string): string | null | undefined {
    if (this.pending(name)) return null;
    return this.cached.get(name);
  }
}

export type StoreContext = {
  readonly db: Database;
  readonly keys: KeyCache;
  commit<T>(write: () => T): T;
  readonly tx: Transactions;
  readonly inboxRoot: string;
  readonly activeStages: Set<string>;
  keyPlan: Array<{ name: string; value: string }> | null;
  /** Process-lifetime flags for one-shot legacy migrations. */
  readonly legacy: { copiedKey: boolean };
};

export type BotRow = {
  id: string;
  name: string;
  duties: string;
  boundaries: string;
  avatar: string | null;
  model: string | null;
  provider_id: string | null;
  thinking_level: string | null;
  runner: string | null;
  agent_model: string | null;
  agent_effort: string | null;
  agent_config_dir: string | null;
  agent_custom_id?: string | null;
  permission_mode?: string | null;
  archived_at: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
};

export type SessionRow = {
  id: string;
  kind: SessionKind;
  name: string | null;
  last_read_at: string | null;
  read_through_seq?: number;
  archived_at: string | null;
  origin_session_id: string | null;
  origin_message_id: string | null;
  playbook_id?: string | null;
  project_dir?: string | null;
  project_agent?: ProjectAgent | null;
  project_config_dir?: string | null;
  project_provider_id?: string | null;
  project_agent_session?: string | null;
  project_source?: string | null;
  project_model?: string | null;
  project_effort?: string | null;
  project_mode?: ProjectAgentMode | null;
  project_parent_id?: string | null;
  /** JSON as stored; read with `parseConsultSetting`. */
  project_consult?: string | null;
  /** JSON as stored; read with `parseProjectContext`. */
  project_context?: string | null;
  created_at: string;
  updated_at: string;
};

export type ParticipantRow = {
  session_id: string;
  member: string;
  joined_at: string;
  left_at: string | null;
};

/**
 * Whether a member is in a session right now. It lives here rather than in `sessions.ts`
 * because `messages.ts` needs it too, and the store modules import in one direction only.
 */
export function isPresent(ctx: StoreContext, sessionId: string, member: string): boolean {
  const row = ctx.db
    .query<ParticipantRow, [string, string]>(
      `SELECT * FROM session_participants WHERE session_id = ? AND member = ?`,
    )
    .get(sessionId, member);
  return Boolean(row && row.left_at === null);
}

export type AttachmentRow = {
  id: string;
  message_id: string;
  workspace_relpath: string;
  original_filename: string;
  created_at: string;
};

export type MessageRow = {
  id: string;
  session_id: string;
  turn_id: string | null;
  parent_id: string | null;
  kind: Message["kind"];
  author: string;
  body: string;
  source_turn_id: string | null;
  task_id: string | null;
  ticket_id?: string | null;
  /** Set on an annotation batch routed into your direct: the Bot↔Bot message it points back at. */
  annotation_source_message_id?: string | null;
  filing_state?: "filed" | "undetermined" | "none" | null;
  filing_candidates?: string | null;
  /** 'new' on a line of yours read as about none of the jobs it might have been (ADR 0057). */
  filing_reading?: string | null;
  /** JSON `AskSpec` on a question that offered choices. */
  ask_spec?: string | null;
  /** JSON `AskAnswer` once you answered the question. */
  ask_answer?: string | null;
  message_seq?: number;
  /** Set on the app's own 进度询问 status line: kept out of every Bot's context and the organizer's payload. */
  hidden_from_bots?: number;
  /** JSON `MessageControl`: what the app made of your stops on this line. */
  control?: string | null;
  /** 1 on a line only the Bot it wakes reads: the note stopped work opens again on (ADR 0041). */
  bot_only?: number;
  /** When you last changed this line of yours (ADR 0063). */
  edited_at?: string | null;
  /** A line of yours the app carried out itself, or took as your answer to a question. */
  taken_as?: "app" | "answer" | null;
  /** When you took this line of yours back, before any Bot read it (ADR 0069). */
  withdrawn_at?: string | null;
  /** Which device posted this user message (`"desktop"` or paired device id). */
  origin_device?: string | null;
  /** Display name of the remote device when this message was posted. */
  origin_name?: string | null;
  created_at: string;
};

export type TurnRow = {
  id: string;
  session_id: string;
  bot_id: string;
  status: Turn["status"];
  trigger_message_id: string;
  partial_text?: string | null;
  task_id: string | null;
  ticket_id?: string | null;
  pending_ask_id?: string | null;
  routine_id?: string | null;
  routine_due_at?: string | null;
  last_activity_at: string;
  created_at: string;
  updated_at: string;
  mode?: Turn["mode"];
};

export type SettingRow = { key: string; value: string };

export type ProviderRow = {
  id: string;
  name: string;
  base_url: string;
  api_format?: string | null;
  workspace_id?: string | null;
  models: string;
  available_models?: string | null;
  default_model: string | null;
  created_at: string;
  updated_at: string;
};

export type RoutineRow = {
  id: string;
  bot_id: string;
  title: string;
  instruction: string;
  schedule_kind: "daily" | "weekly";
  schedule_time: string;
  weekdays: string | null;
  enabled: number;
  last_fired_for_due_at: string | null;
  created_at: string;
  updated_at: string;
};

export type SkillRow = {
  id: string;
  bot_id: string;
  name: string;
  description: string;
  body: string;
  uses?: string | null;
  enabled: number;
  created_at: string;
  updated_at: string;
  learned_chain_id?: string | null;
};

export type MemoryRow = {
  id: string;
  bot_id: string;
  subject: string;
  body: string;
  source_session_id: string | null;
  source_message_id: string | null;
  learned_chain_id?: string | null;
  enabled: number;
  created_at: string;
  updated_at: string;
};

export type ApprovalRow = {
  id: string;
  turn_id: string;
  message_id: string | null;
  status: string;
  kind_key: string | null;
  summary: string | null;
  target: string | null;
  created_at: string;
  resolved_at: string | null;
  requires_api_key?: number | boolean | null;
};

export type McpRow = {
  id: string;
  name: string;
  transport?: string | null;
  command: string;
  args: string;
  url?: string | null;
  headers?: string | null;
  enabled: number;
  instructions?: string | null;
  usage_note?: string | null;
  tool_catalog?: string | null;
  created_at: string;
  updated_at: string;
};

export const KNOWN_SETTING_KEYS = [
  "workspace_path",
  "endpoint_base_url",
  "endpoint_key_ref",
  "endpoint_models",
  "endpoint_default_model",
  "default_provider_id",
  "live_page_html_enabled",
  "launch_at_login",
  "locale",
  "theme",
] as const;

// ---------------------------------------------------------------------------
// Settings primitives
// ---------------------------------------------------------------------------

export function settingsMap(ctx: StoreContext): Map<string, string> {
  const rows = ctx.db.query<SettingRow, []>(`SELECT key, value FROM settings`).all();
  const map = new Map<string, string>();
  for (const key of KNOWN_SETTING_KEYS) map.set(key, "");
  for (const row of rows) map.set(row.key, row.value);
  if (!map.get("locale")) map.set("locale", "zh");
  if (!map.get("theme")) map.set("theme", "system");
  if (!map.has("launch_at_login") || map.get("launch_at_login") === "") {
    map.set("launch_at_login", "1");
  }
  if (!map.has("live_page_html_enabled") || map.get("live_page_html_enabled") === "") {
    map.set("live_page_html_enabled", "0");
  }
  return map;
}

export function setSetting(ctx: StoreContext, key: string, value: string): void {
  ctx.db.run(
    `INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE value IS NOT excluded.value`,
    [key, value],
  );
}

export function workspacePath(ctx: StoreContext): string | null {
  return emptyToNull(settingsMap(ctx).get("workspace_path"));
}

export function defaultProviderId(ctx: StoreContext): string | null {
  return emptyToNull(settingsMap(ctx).get("default_provider_id"));
}

// ---------------------------------------------------------------------------
// Row lookups shared across domains
// ---------------------------------------------------------------------------

export function aliveBot(ctx: StoreContext, id: string): BotRow {
  const row = ctx.db.query<BotRow, [string]>(`SELECT * FROM bots WHERE id = ?`).get(id);
  if (!row || row.deleted_at) throw new HttpError(404, "not_found", "bot not found");
  return row;
}

export function assertNameFree(ctx: StoreContext, name: string): void {
  const taken = ctx.db
    .query<{ id: string }, [string]>(`SELECT id FROM bots WHERE name = ? AND deleted_at IS NULL LIMIT 1`)
    .get(name);
  if (taken) throw new HttpError(409, "conflict", "that name is already used");
}

export function sessionRow(ctx: StoreContext, id: string): SessionRow {
  const row = ctx.db.query<SessionRow, [string]>(`SELECT * FROM sessions WHERE id = ?`).get(id);
  if (!row) throw new HttpError(404, "not_found", "session not found");
  return row;
}

export function messageRow(ctx: StoreContext, id: string): MessageRow {
  const row = ctx.db.query<MessageRow, [string]>(`SELECT * FROM messages WHERE id = ?`).get(id);
  if (!row) throw new HttpError(404, "not_found", "message not found");
  return row;
}

export function providerRows(ctx: StoreContext): ProviderRow[] {
  return ctx.db
    .query<ProviderRow, []>(`SELECT * FROM providers ORDER BY created_at ASC, id`)
    .all();
}

export function requireProvider(ctx: StoreContext, id: string): ProviderRow {
  const row = ctx.db.query<ProviderRow, [string]>(`SELECT * FROM providers WHERE id = ?`).get(id);
  if (!row) throw new HttpError(404, "not_found", "provider not found");
  return row;
}

export function touchSession(ctx: StoreContext, id: string, now: string): void {
  ctx.db.run(`UPDATE sessions SET updated_at = ? WHERE id = ?`, [now, id]);
}

// ---------------------------------------------------------------------------
// Row → protocol mappers
// ---------------------------------------------------------------------------

export function toApproval(row: ApprovalRow): Approval {
  return {
    id: row.id,
    turn_id: row.turn_id,
    message_id: row.message_id,
    status: row.status as Approval["status"],
    kind_key: row.kind_key,
    summary: row.summary,
    target: row.target,
    created_at: row.created_at,
    resolved_at: row.resolved_at,
    requires_api_key: Boolean(row.requires_api_key),
  };
}

export function toTurn(row: TurnRow): Turn {
  return {
    ...row,
    partial_text: isLive(row.status) ? (row.partial_text ?? null) : null,
    pending_ask_id: row.pending_ask_id ?? null,
    routine_id: row.routine_id ?? null,
    routine_due_at: row.routine_due_at ?? null,
    mode: row.mode ?? null,
  };
}

export function toBot(row: BotRow): Bot {
  return {
    id: row.id,
    name: row.name,
    duties: row.duties,
    boundaries: row.boundaries,
    // A folk saved in full before folks were stored small goes out small too (folkAvatar).
    avatar: compactFolkAvatar(row.avatar ?? generateBoringAvatar({ name: row.name })),
    model: row.model,
    provider_id: row.provider_id,
    thinking_level: parseStoredThinkingLevel(row.thinking_level),
    runner: isBotRunner(row.runner) ? row.runner : null,
    agent_model: row.agent_model ?? null,
    agent_effort: isBotRunner(row.runner) ? (isAgentEffort(row.runner, row.agent_effort) ? row.agent_effort : null)
      : (isAgentEffort("claude_code", row.agent_effort) ? row.agent_effort : null),
    agent_config_dir: row.agent_config_dir ?? null,
    agent_custom_id: row.runner === "custom" ? row.agent_custom_id ?? null : null,
    permission_mode: isPermissionMode(row.permission_mode) ? row.permission_mode : null,
    archived_at: row.archived_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function isLive(status: Turn["status"]): boolean {
  return status === "running" || status === "waiting_approval" || status === "waiting_ask";
}

export function statOrMissing(abs: string): { abs: string; isDir: boolean } | null {
  try {
    const st = statSync(abs);
    return { abs, isDir: st.isDirectory() };
  } catch {
    return { abs, isDir: false };
  }
}

export function sessionSearchTitle(
  session: { kind: SessionKind; name: string | null },
  participants: readonly SessionParticipant[],
  botNames: ReadonlyMap<string, string>,
): string {
  if (session.kind === "group") return session.name ?? "";
  const names = participants
    .filter((p) => p.left_at === null && p.member !== USER_MEMBER)
    .map((p) => botNames.get(p.member) ?? p.member);
  const hasYou = participants.some((p) => p.left_at === null && p.member === USER_MEMBER);
  if (hasYou) return names[0] ?? "";
  return names.join(" ↔ ");
}

// ---------------------------------------------------------------------------
// Validators and small value helpers
// ---------------------------------------------------------------------------

export function memoryKeyStore(): EndpointKeyStore {
  const values = new Map<string, string>();
  return {
    async get(name = "") { return values.get(name) ?? null; },
    async set(value, name = "") { values.set(name, value); },
    async delete(name = "") { values.delete(name); },
  };
}

export function planKey(ctx: StoreContext, name: string, value: string): void {
  if (typeof value !== "string") throw new HttpError(422, "invalid_args", "credential must be a string");
  if (!ctx.keyPlan) throw new Error("credential mutation needs a key plan");
  ctx.keyPlan.push({ name, value });
}

export async function keyMutation<T>(ctx: StoreContext, work: () => T): Promise<T> {
  const plan: Array<{ name: string; value: string }> = [];
  const result = ctx.tx.run(() => {
    ctx.keyPlan = plan;
    try {
      const value = work();
      for (const op of plan) ctx.keys.markPending(op.name, op.value);
      return value;
    } finally { ctx.keyPlan = null; }
  });
  try {
    for (const op of plan) await ctx.keys.finishPending(op.name, op.value);
    ctx.tx.run(() => { for (const op of plan) ctx.keys.clearPending(op.name); });
  } finally { for (const op of plan) ctx.keys.releaseWriting(op.name); }
  return result;
}

export function emptyToNull(value: string | null | undefined): string | null {
  return value && value.length > 0 ? value : null;
}

export function requireNonEmpty(field: string, value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new HttpError(422, "invalid_args", `${field} is required`);
  }
  return value.trim();
}

export function requireString(field: string, value: unknown): string {
  if (typeof value !== "string") {
    throw new HttpError(422, "invalid_args", `${field} must be a string`);
  }
  return value;
}

export function normalizeOptionalId(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new HttpError(422, "invalid_args", `${field} must be a string`);
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

export function resolveWorkspacePath(value: unknown): string {
  if (typeof value !== "string") {
    throw new HttpError(422, "invalid_args", "workspace_path must be a string");
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new HttpError(422, "invalid_args", "workspace_path cannot be empty");
  }
  const expanded = expandHome(trimmed);
  // Not `path.isAbsolute`: on Windows that also takes `\x`, which lands on whatever drive the
  // daemon happens to run from.
  if (!isAbsoluteHostPath(expanded)) {
    throw new HttpError(422, "invalid_args", "workspace_path must be an absolute directory");
  }
  try {
    if (!existsSync(expanded)) {
      mkdirSync(expanded, { recursive: true });
    }
    const resolved = realpathSync(expanded);
    if (!statSync(resolved).isDirectory()) {
      throw new HttpError(422, "invalid_args", "workspace_path must be a directory");
    }
    return resolved;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(422, "invalid_args", "workspace_path could not be created");
  }
}

export function expandHome(path: string, platform: NodeJS.Platform = process.platform): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/") || (platform === "win32" && path.startsWith("~\\"))) return join(homedir(), path.slice(2));
  return path;
}

export function resolveEndpointUrl(value: unknown): string {
  if (typeof value !== "string") {
    throw new HttpError(422, "invalid_args", "endpoint_base_url must be a string");
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new HttpError(422, "invalid_args", "endpoint_base_url cannot be empty");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new HttpError(422, "invalid_args", "endpoint_base_url must be an http or https URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new HttpError(422, "invalid_args", "endpoint_base_url must be an http or https URL");
  }
  return parsed.href;
}

/** The stored format of an endpoint; anything unknown reads as Chat Completions, as every row did before. */
export function storedApiFormat(raw: string | null | undefined): ApiFormat {
  return isApiFormat(raw) ? raw : "openai";
}

export function resolveApiFormat(value: unknown): ApiFormat {
  if (!isApiFormat(value)) throw new HttpError(422, "invalid_args", `api_format must be one of ${API_FORMATS.join(", ")}`);
  return value;
}

/** An Anthropic workspace id as given (ADR 0072): null or blank clears it; anything else must be a `wrkspc_…` id. */
export function resolveWorkspaceId(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw new HttpError(422, "invalid_args", "workspace_id must be a string");
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (!isWorkspaceId(trimmed)) throw new HttpError(422, "invalid_args", "workspace_id must be an Anthropic workspace id (wrkspc_…)");
  return trimmed;
}

/** The stored workspace id, or null for none (or a value this build would not have written). */
export function storedWorkspaceId(raw: string | null | undefined): string | null {
  return isWorkspaceId(raw) ? raw : null;
}

export function clampLimit(limit: number | undefined): number {
  if (limit === undefined) return 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new HttpError(422, "invalid_args", "limit must be 1..200");
  }
  return limit;
}

export function cursorTime(cursor: string): string {
  const i = cursor.indexOf("|");
  if (i < 0) throw new HttpError(422, "invalid_args", "bad cursor");
  return cursor.slice(0, i);
}

export function cursorId(cursor: string): string {
  const i = cursor.indexOf("|");
  if (i < 0) throw new HttpError(422, "invalid_args", "bad cursor");
  return cursor.slice(i + 1);
}

/** The statuses of a live turn, as an SQL list: `status IN ${LIVE_TURN_STATUSES}`. */
export const LIVE_TURN_STATUSES = "('running', 'waiting_approval', 'waiting_ask')";

/** A plan's stage as SQL, for a plan row that has none stored yet: `done` is delivered, anything else active. */
export function planStageSql(alias?: string): string {
  const prefix = alias ? `${alias}.` : "";
  return `COALESCE(${prefix}stage, CASE WHEN ${prefix}status = 'done' THEN 'delivered' ELSE 'active' END)`;
}

/** A guarded JSON column: `fallback` when it is empty or does not parse. */
export function jsonColumnOr<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** A caller's `now` as an ISO string: the store's clock when omitted, a 422 when it is not a timestamp. */
export function clock(now?: string): string {
  if (now === undefined) return isoNow();
  if (typeof now !== "string" || !Number.isFinite(Date.parse(now))) throw new HttpError(422, "invalid_args", "now must be a valid timestamp");
  return new Date(now).toISOString();
}
