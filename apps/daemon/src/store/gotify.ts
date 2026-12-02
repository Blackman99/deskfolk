/**
 * Self-hosted Gotify push configuration. Server URL and toggle live in SQLite
 * (`notification_gotify_config`), while the Application Token is kept in the OS keychain via
 * `KeyCache` (`GOTIFY_KEYCHAIN_NAME`) so it never lands in the database or leaves the host.
 */
import {
  GOTIFY_KEYCHAIN_NAME,
  type GotifyPushConfig,
  type UpdateGotifyPushConfigRequest,
} from "@real-bot/protocol";
import { HttpError } from "../errors";
import { planKey, type StoreContext } from "./shared";

export const GOTIFY_RECEIVER_ID = "gotify" as const;
const MAX_URL_BYTES = 512;
const MAX_TOKEN_BYTES = 512;
const ALLOWED_KEYS = new Set(["if_revision", "enabled", "server_url", "app_token"]);

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "127.0.0.1" || lower === "localhost" || lower === "::1" || lower === "[::1]";
}

export function validateGotifyServerUrl(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (Buffer.byteLength(trimmed, "utf-8") > MAX_URL_BYTES) {
    throw new HttpError(422, "invalid_args", "server_url exceeds 512 bytes");
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new HttpError(422, "invalid_args", "server_url must not contain control characters");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new HttpError(422, "invalid_args", "server_url must be a valid https:// URL");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new HttpError(422, "invalid_args", "server_url must not include credentials, query, or fragment");
  }
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopbackHost(parsed.hostname))) {
    throw new HttpError(422, "invalid_args", "server_url must use https://");
  }
  return parsed.href.replace(/\/+$/, "");
}

function validateAppToken(value: unknown): string {
  if (value === null) return "";
  if (typeof value !== "string") {
    throw new HttpError(422, "invalid_args", "app_token must be a string or null");
  }
  const trimmed = value.trim();
  if (Buffer.byteLength(trimmed, "utf-8") > MAX_TOKEN_BYTES) {
    throw new HttpError(422, "invalid_args", "app_token exceeds 512 bytes");
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new HttpError(422, "invalid_args", "app_token must not contain control characters");
  }
  return trimmed;
}

function currentRelayOrigin(ctx: StoreContext): string | null {
  const row = ctx.db
    .query<{ relay_origin: string }, []>("SELECT relay_origin FROM remote_host WHERE singleton = 1")
    .get();
  const origin = row?.relay_origin?.trim();
  return origin ? origin.replace(/\/+$/, "") : null;
}

export function getGotifyConfig(ctx: StoreContext): GotifyPushConfig {
  const row = ctx.db
    .query<{ enabled: number; server_url: string | null; revision: number; last_diagnostics: string | null }, []>(
      "SELECT enabled, server_url, revision, last_diagnostics FROM notification_gotify_config WHERE singleton = 1",
    )
    .get();
  const planned = ctx.keyPlan?.find((op) => op.name === GOTIFY_KEYCHAIN_NAME);
  const tokenConfigured = planned
    ? planned.value.length > 0
    : Boolean(ctx.keys.peek(GOTIFY_KEYCHAIN_NAME));
  return {
    enabled: Boolean(row?.enabled),
    server_url: row?.server_url ?? null,
    token_configured: tokenConfigured,
    relay_origin: currentRelayOrigin(ctx),
    revision: row?.revision ?? 1,
    last_diagnostics: row?.last_diagnostics ?? null,
  };
}

export async function getGotifyConfigHydrated(ctx: StoreContext): Promise<GotifyPushConfig> {
  await ctx.keys.read(GOTIFY_KEYCHAIN_NAME);
  return getGotifyConfig(ctx);
}

export async function getGotifyToken(ctx: StoreContext): Promise<string | null> {
  const value = await ctx.keys.read(GOTIFY_KEYCHAIN_NAME);
  return value && value.length > 0 ? value : null;
}

export function updateGotifyConfigSync(
  ctx: StoreContext,
  patch: UpdateGotifyPushConfigRequest | Record<string, unknown>,
): GotifyPushConfig {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw new HttpError(422, "invalid_args", "body must be an object");
  }
  for (const key of Object.keys(patch)) {
    if (!ALLOWED_KEYS.has(key)) {
      throw new HttpError(422, "invalid_args", `unexpected property: ${key}`);
    }
  }
  const body = patch as Record<string, unknown>;
  if (typeof body.if_revision !== "number" || !Number.isInteger(body.if_revision) || body.if_revision < 0) {
    throw new HttpError(422, "invalid_args", "if_revision is required");
  }
  if ("enabled" in body && typeof body.enabled !== "boolean") {
    throw new HttpError(422, "invalid_args", "enabled must be a boolean");
  }
  if ("server_url" in body && body.server_url !== null && typeof body.server_url !== "string") {
    throw new HttpError(422, "invalid_args", "server_url must be a string or null");
  }
  const nextToken = "app_token" in body ? validateAppToken(body.app_token) : undefined;
  const validatedUrl = "server_url" in body ? validateGotifyServerUrl(body.server_url as string | null) : undefined;

  return ctx.tx.run(() => {
    const current = getGotifyConfig(ctx);
    if (current.revision !== body.if_revision) {
      throw new HttpError(
        409,
        "revision_conflict",
        `gotify config revision conflict: expected ${body.if_revision}, actual ${current.revision}`,
      );
    }
    const nextEnabled = "enabled" in body ? (body.enabled as boolean) : current.enabled;
    const nextUrl = validatedUrl !== undefined ? validatedUrl : current.server_url;
    const nextRevision = current.revision + 1;
    const credentialsChanged = validatedUrl !== undefined || nextToken !== undefined;
    const nextDiagnostics = credentialsChanged ? null : current.last_diagnostics;

    ctx.db.run(
      `INSERT INTO notification_gotify_config (singleton, enabled, server_url, revision, last_diagnostics)
       VALUES (1, ?, ?, ?, ?)
       ON CONFLICT(singleton) DO UPDATE SET
         enabled = excluded.enabled,
         server_url = excluded.server_url,
         revision = excluded.revision,
         last_diagnostics = excluded.last_diagnostics`,
      [nextEnabled ? 1 : 0, nextUrl, nextRevision, nextDiagnostics],
    );

    const existingDevice = ctx.db
      .query<{ planned_ordinal: number }, [string]>(
        "SELECT planned_ordinal FROM notification_devices WHERE receiver_id = ?",
      )
      .get(GOTIFY_RECEIVER_ID);
    const maxOrdinal =
      ctx.db.query<{ max_ord: number | null }, []>("SELECT MAX(ordinal) as max_ord FROM notifications").get()?.max_ord ??
      0;
    if (!existingDevice) {
      ctx.db.run(
        `INSERT INTO notification_devices (receiver_id, revision, enabled, sound, preview, badge, push_generation, planned_ordinal)
         VALUES (?, 1, ?, 'default', 'reply_excerpt', 0, 1, ?)`,
        [GOTIFY_RECEIVER_ID, nextEnabled ? 1 : 0, maxOrdinal],
      );
    } else {
      const nextPlanned =
        !current.enabled && nextEnabled && existingDevice.planned_ordinal === 0
          ? maxOrdinal
          : existingDevice.planned_ordinal;
      ctx.db.run(
        `UPDATE notification_devices
         SET enabled = ?, planned_ordinal = ?, revision = revision + 1,
             last_diagnostics = CASE WHEN ? THEN NULL ELSE last_diagnostics END
         WHERE receiver_id = ?`,
        [nextEnabled ? 1 : 0, nextPlanned, credentialsChanged ? 1 : 0, GOTIFY_RECEIVER_ID],
      );
    }

    if (nextToken !== undefined) {
      planKey(ctx, GOTIFY_KEYCHAIN_NAME, nextToken);
    }

    return getGotifyConfig(ctx);
  });
}

export async function updateGotifyConfig(
  ctx: StoreContext,
  patch: UpdateGotifyPushConfigRequest,
): Promise<GotifyPushConfig> {
  const plan: Array<{ name: string; value: string }> = [];
  const prev = ctx.keyPlan;
  ctx.keyPlan = plan;
  let updated: GotifyPushConfig;
  try {
    updated = updateGotifyConfigSync(ctx, patch);
  } finally {
    ctx.keyPlan = prev;
  }
  for (const op of plan) {
    await ctx.keys.write(op.name, op.value);
  }
  return getGotifyConfig(ctx);
}

export function setGotifyDiagnostics(ctx: StoreContext, code: string | null): void {
  ctx.db.run(
    "UPDATE notification_gotify_config SET last_diagnostics = ? WHERE singleton = 1",
    [code],
  );
  ctx.db.run(
    "UPDATE notification_devices SET last_diagnostics = ? WHERE receiver_id = ?",
    [code, GOTIFY_RECEIVER_ID],
  );
}
