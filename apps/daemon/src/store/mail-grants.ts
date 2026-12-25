/**
 * Per-account, per-surface (Bot vs Project session) authorization grants for mail tools (ADR 0126).
 *
 * Defaults strictly to closed (`can_read = can_compose = can_organize = can_manage = false`,
 * `scope_mode = "selected"`, `scope_ids = []`). Unchecking the last selected Bot or project directory
 * keeps `scope_mode = "selected"` with `scope_ids = []` (zero access), never silently widening to "all".
 */
import {
  MAIL_GRANT_SCOPE_MODES,
  MAIL_GRANT_SURFACES,
  normalizeSendAllowlistEntry,
  type MailAgentGrant,
  type MailGrantScopeMode,
  type MailGrantSurface,
} from "@real-bot/protocol";
import { HttpError } from "../errors";
import { isoNow } from "../ids";
import { getMailAccount } from "./mail-accounts";
import { jsonColumnOr, type StoreContext } from "./shared";

type GrantRow = {
  account_id: string;
  surface: MailGrantSurface;
  can_read: number;
  can_compose: number;
  can_organize: number;
  can_manage: number;
  scope_mode: MailGrantScopeMode;
  scope_json: string;
  send_without_card: number;
  send_allowlist_json: string;
  send_hourly_limit: number;
  allow_ungated_agents: number;
  updated_at: string;
};

export type UpsertMailAgentGrantInput = {
  account_id: string;
  surface: MailGrantSurface;
  can_read?: boolean;
  can_compose?: boolean;
  can_organize?: boolean;
  can_manage?: boolean;
  scope_mode?: MailGrantScopeMode;
  scope_ids?: string[];
  send_without_card?: boolean;
  send_allowlist?: string[];
  send_hourly_limit?: number;
  allow_ungated_agents?: boolean;
};

export function defaultMailAgentGrant(accountId: string, surface: MailGrantSurface): MailAgentGrant {
  return {
    account_id: accountId,
    surface,
    can_read: false,
    can_compose: false,
    can_organize: false,
    can_manage: false,
    scope_mode: "selected",
    scope_ids: [],
    send_without_card: false,
    send_allowlist: [],
    send_hourly_limit: 10,
    allow_ungated_agents: false,
    updated_at: "",
  };
}

function toGrant(row: GrantRow): MailAgentGrant {
  return {
    account_id: row.account_id,
    surface: row.surface,
    can_read: row.can_read !== 0,
    can_compose: row.can_compose !== 0,
    can_organize: row.can_organize !== 0,
    can_manage: row.can_manage !== 0,
    scope_mode: row.scope_mode === "all" ? "all" : "selected",
    scope_ids: jsonColumnOr<string[]>(row.scope_json, []),
    send_without_card: row.send_without_card !== 0,
    send_allowlist: jsonColumnOr<string[]>(row.send_allowlist_json, []),
    send_hourly_limit: Math.max(1, Math.min(200, row.send_hourly_limit || 10)),
    allow_ungated_agents: row.allow_ungated_agents !== 0,
    updated_at: row.updated_at,
  };
}

function validateSurface(surface: unknown): MailGrantSurface {
  if (typeof surface !== "string" || !(MAIL_GRANT_SURFACES as readonly string[]).includes(surface)) {
    throw new HttpError(422, "invalid_args", "surface must be 'bot' or 'project'");
  }
  return surface as MailGrantSurface;
}

function validateScopeMode(mode: unknown): MailGrantScopeMode {
  if (typeof mode !== "string" || !(MAIL_GRANT_SCOPE_MODES as readonly string[]).includes(mode)) {
    throw new HttpError(422, "invalid_args", "scope_mode must be 'selected' or 'all'");
  }
  return mode as MailGrantScopeMode;
}

function normalizeScopeIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new HttpError(422, "invalid_args", "scope_ids must be an array of strings");
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function normalizeAllowlist(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new HttpError(422, "invalid_args", "send_allowlist must be an array");
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") throw new HttpError(422, "invalid_args", "send_allowlist entries must be strings");
    if (!item.trim()) continue;
    const res = normalizeSendAllowlistEntry(item);
    if (!res.ok) throw new HttpError(422, "invalid_args", res.error);
    if (!seen.has(res.value)) {
      seen.add(res.value);
      out.push(res.value);
    }
  }
  return out;
}

export function getMailAgentGrant(ctx: StoreContext, accountId: string, surface: MailGrantSurface): MailAgentGrant {
  validateSurface(surface);
  const row = ctx.db
    .query<GrantRow, [string, string]>("SELECT * FROM mail_agent_grants WHERE account_id = ? AND surface = ?")
    .get(accountId, surface);
  if (row) return toGrant(row);
  // Honor legacy `mail_accounts.bot_access` if a test/caller updated it directly without touching mail_agent_grants.
  if (surface === "bot") {
    try {
      const acc = getMailAccount(ctx, accountId);
      if (acc.bot_access !== "none") {
        return {
          ...defaultMailAgentGrant(accountId, "bot"),
          can_read: true,
          can_compose: acc.bot_access === "draft",
          scope_mode: acc.allowed_bot_ids.length === 0 ? "all" : "selected",
          scope_ids: acc.allowed_bot_ids,
          updated_at: acc.updated_at,
        };
      }
    } catch {
      // missing account falls through to default closed
    }
  }
  return defaultMailAgentGrant(accountId, surface);
}

export function listMailAgentGrants(ctx: StoreContext, accountId?: string): MailAgentGrant[] {
  const accounts = accountId
    ? [getMailAccount(ctx, accountId)]
    : ctx.db.query<{ id: string }, []>("SELECT id FROM mail_accounts ORDER BY created_at ASC, id ASC").all();
  const out: MailAgentGrant[] = [];
  for (const acc of accounts) {
    out.push(getMailAgentGrant(ctx, acc.id, "bot"));
    out.push(getMailAgentGrant(ctx, acc.id, "project"));
  }
  return out;
}

/**
 * Mobile / remote E2EE safety rule (ADR 0126): a paired phone may only tighten or revoke mail grants,
 * never widen access, add new recipients to the auto-send allowlist, or enable auto-send / ungated reads.
 */
export function assertGrantTightenOnly(prev: MailAgentGrant, next: MailAgentGrant): void {
  if (next.can_read && !prev.can_read) throw new HttpError(403, "remote_tighten_only", "Enabling read access requires desktop Settings");
  if (next.can_compose && !prev.can_compose) throw new HttpError(403, "remote_tighten_only", "Enabling compose/send access requires desktop Settings");
  if (next.can_organize && !prev.can_organize) throw new HttpError(403, "remote_tighten_only", "Enabling organize access requires desktop Settings");
  if (next.can_manage && !prev.can_manage) throw new HttpError(403, "remote_tighten_only", "Enabling manage access requires desktop Settings");
  if (next.send_without_card && !prev.send_without_card) {
    throw new HttpError(403, "remote_tighten_only", "Enabling auto-send without confirmation requires desktop Settings");
  }
  if (next.allow_ungated_agents && !prev.allow_ungated_agents) {
    throw new HttpError(403, "remote_tighten_only", "Allowing ungated agents to read mail requires desktop Settings");
  }
  if (next.send_hourly_limit > prev.send_hourly_limit) {
    throw new HttpError(403, "remote_tighten_only", "Raising auto-send hourly limit requires desktop Settings");
  }
  if (next.scope_mode === "all" && prev.scope_mode !== "all") {
    throw new HttpError(403, "remote_tighten_only", "Widening scope to all requires desktop Settings");
  }
  if (prev.scope_mode === "selected" && next.scope_mode === "selected") {
    const prevSet = new Set(prev.scope_ids);
    if (next.scope_ids.some((id) => !prevSet.has(id))) {
      throw new HttpError(403, "remote_tighten_only", "Adding Bots or project directories to mail scope requires desktop Settings");
    }
  }
  const prevAllow = new Set(prev.send_allowlist);
  if (next.send_allowlist.some((entry) => !prevAllow.has(entry))) {
    throw new HttpError(403, "remote_tighten_only", "Adding addresses to the auto-send allowlist requires desktop Settings");
  }
}

export function upsertMailAgentGrant(
  ctx: StoreContext,
  input: UpsertMailAgentGrantInput,
  opts?: { tightenOnly?: boolean },
): MailAgentGrant {
  getMailAccount(ctx, input.account_id);
  const surface = validateSurface(input.surface);
  const prev = getMailAgentGrant(ctx, input.account_id, surface);
  const next: MailAgentGrant = {
    account_id: input.account_id,
    surface,
    can_read: input.can_read ?? prev.can_read,
    can_compose: input.can_compose ?? prev.can_compose,
    can_organize: input.can_organize ?? prev.can_organize,
    can_manage: input.can_manage ?? prev.can_manage,
    scope_mode: input.scope_mode !== undefined ? validateScopeMode(input.scope_mode) : prev.scope_mode,
    scope_ids: input.scope_ids !== undefined ? normalizeScopeIds(input.scope_ids) : prev.scope_ids,
    send_without_card: input.send_without_card ?? prev.send_without_card,
    send_allowlist: input.send_allowlist !== undefined ? normalizeAllowlist(input.send_allowlist) : prev.send_allowlist,
    send_hourly_limit:
      input.send_hourly_limit !== undefined
        ? Math.max(1, Math.min(200, Math.floor(Number(input.send_hourly_limit) || 10)))
        : prev.send_hourly_limit,
    allow_ungated_agents: input.allow_ungated_agents ?? prev.allow_ungated_agents,
    updated_at: isoNow(),
  };
  if (opts?.tightenOnly) assertGrantTightenOnly(prev, next);

  ctx.db.run(
    `INSERT INTO mail_agent_grants (
      account_id, surface, can_read, can_compose, can_organize, can_manage,
      scope_mode, scope_json, send_without_card, send_allowlist_json,
      send_hourly_limit, allow_ungated_agents, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, surface) DO UPDATE SET
      can_read = excluded.can_read,
      can_compose = excluded.can_compose,
      can_organize = excluded.can_organize,
      can_manage = excluded.can_manage,
      scope_mode = excluded.scope_mode,
      scope_json = excluded.scope_json,
      send_without_card = excluded.send_without_card,
      send_allowlist_json = excluded.send_allowlist_json,
      send_hourly_limit = excluded.send_hourly_limit,
      allow_ungated_agents = excluded.allow_ungated_agents,
      updated_at = excluded.updated_at`,
    [
      next.account_id,
      next.surface,
      next.can_read ? 1 : 0,
      next.can_compose ? 1 : 0,
      next.can_organize ? 1 : 0,
      next.can_manage ? 1 : 0,
      next.scope_mode,
      JSON.stringify(next.scope_ids),
      next.send_without_card ? 1 : 0,
      JSON.stringify(next.send_allowlist),
      next.send_hourly_limit,
      next.allow_ungated_agents ? 1 : 0,
      next.updated_at,
    ],
  );
  return getMailAgentGrant(ctx, next.account_id, next.surface);
}
