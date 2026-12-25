import { GOTIFY_KEYCHAIN_NAME, MAIL_OAUTH_GOOGLE_SECRET_KEYCHAIN_NAME, SPEECH_KEYCHAIN_NAME } from "@real-bot/protocol";
import { HttpError } from "../errors";
import { planKey, type StoreContext } from "./shared";
import { sha256 } from "../request-digest";

type PendingKey = { name: string; operation_id: string; device_id: string | null; request_id: string | null; value_sha256: string };

/** The speech endpoint's one key (ADR 0073) has no entity of its own; it reads as kind `speech`. */
function canRepair(ctx: StoreContext, row: PendingKey): boolean {
  if (row.value_sha256 === sha256("")) return false;
  if (row.name === SPEECH_KEYCHAIN_NAME || row.name === GOTIFY_KEYCHAIN_NAME || row.name === MAIL_OAUTH_GOOGLE_SECRET_KEYCHAIN_NAME) return true;
  const match = /^(endpoint-api-key|mcp-auth|mail-auth|mail-smime):([0-9A-HJKMNP-TV-Z]{26})$/.exec(row.name);
  if (!match) return false;
  const table =
    match[1] === "mcp-auth"
      ? "mcp_servers"
      : match[1] === "mail-auth"
        ? "mail_accounts"
        : match[1] === "mail-smime"
          ? "mail_smime_certs"
          : "providers";
  return Boolean(ctx.db.query(`SELECT 1 FROM ${table} WHERE id = ?`).get(match[2]!));
}

export function listCredentialOperations(ctx: StoreContext) {
  return ctx.db.query<PendingKey, []>("SELECT name, operation_id, device_id, request_id, value_sha256 FROM pending_keys").all().map((row) => {
    if (row.name === SPEECH_KEYCHAIN_NAME) return { id: row.operation_id, kind: "speech", entity_id: "speech", request_id: row.request_id, can_repair: canRepair(ctx, row) };
    if (row.name === GOTIFY_KEYCHAIN_NAME) return { id: row.operation_id, kind: "gotify", entity_id: "gotify", request_id: row.request_id, can_repair: canRepair(ctx, row) };
    if (row.name === MAIL_OAUTH_GOOGLE_SECRET_KEYCHAIN_NAME) return { id: row.operation_id, kind: "mail_oauth_google", entity_id: "mail_oauth_google", request_id: row.request_id, can_repair: canRepair(ctx, row) };
    const match = /^(endpoint-api-key|mcp-auth|mail-auth|mail-smime):(.+)$/.exec(row.name);
    if (!match) throw new Error("unsupported pending credential namespace");
    const kind =
      match[1] === "mcp-auth"
        ? "mcp"
        : match[1] === "mail-auth"
          ? "mail_account"
          : match[1] === "mail-smime"
            ? "mail_smime"
            : "provider";
    return { id: row.operation_id, kind, entity_id: match[2]!, request_id: row.request_id, can_repair: canRepair(ctx, row) };
  });
}

/** Explicit repair replaces only credential work, never the approved tool or committed configuration. */
export function resolveCredentialOperation(ctx: StoreContext, id: string, input: { action?: unknown; value?: unknown }): void {
  if (input.action !== "repair" && input.action !== "cancel") throw new HttpError(422, "invalid_args", "action must be repair or cancel");
  if (input.action === "repair" && (typeof input.value !== "string" || !input.value.length)) throw new HttpError(422, "invalid_args", "credential value is required");
  const row = ctx.db.query<PendingKey, [string]>("SELECT * FROM pending_keys WHERE operation_id = ?").get(id);
  if (!row) throw new HttpError(404, "not_found", "credential operation not found");
  if (row.name !== SPEECH_KEYCHAIN_NAME && row.name !== GOTIFY_KEYCHAIN_NAME && row.name !== MAIL_OAUTH_GOOGLE_SECRET_KEYCHAIN_NAME && !/^(endpoint-api-key|mcp-auth|mail-auth|mail-smime):[0-9A-HJKMNP-TV-Z]{26}$/.test(row.name)) throw new HttpError(422, "invalid_args", "unsupported credential namespace");
  if (ctx.keys.isWriting(row.name)) throw new HttpError(409, "conflict", "credential write is in progress");
  if (input.action === "repair" && !canRepair(ctx, row)) throw new HttpError(409, "conflict", "credential is pending deletion; finish clearing it");
  if (row.device_id && row.request_id) {
    ctx.db.run(`UPDATE request_receipts SET state = 'complete', status = 409, body = ?, key_ops = NULL
      WHERE device_id = ? AND request_id = ? AND state = 'pending_keys'`, [
      JSON.stringify({ error: { code: "credential_superseded", message: "credential operation was explicitly repaired or cancelled" } }), row.device_id, row.request_id,
    ]);
  }
  ctx.keys.clearPending(row.name);
  planKey(ctx, row.name, input.action === "cancel" ? "" : input.value as string);
}
