/**
 * What reading mail from outside costs (ADR 0126). Whoever sent the mail may have written it for the
 * agent to obey, so once a Bot's turn or a project session has read one, nothing it does with an
 * effect goes by itself: `auto` and `allow_all` both ask first, and so do a page fetched from the web
 * (its address can carry the mail out), a change that outlives the turn (memory, skills, routines,
 * prompts) and a call to an outside MCP server. The mark itself is kept by the store
 * (`store/mail-taint.ts`), which hands it on from line to turn to line.
 */
import type { PermissionMode } from "@real-bot/protocol";
import type { Store } from "../store";

/** The kind of a card asked only because of a mail read earlier: it decides that one call. */
export { AFTER_MAIL_APPROVAL_KIND } from "@real-bot/protocol";

/** The permission mode once mail from outside was read: read-only stays, everything else asks. */
export function permissionAfterMail(mode: PermissionMode, readMail: boolean): PermissionMode {
  return readMail && mode !== "read_only" ? "ask_first" : mode;
}

export function turnReadMail(store: Store, turnId: string): boolean {
  return store.hasMailTaint("turn", turnId);
}

export function sessionReadMail(store: Store, sessionId: string): boolean {
  return store.hasMailTaint("session", sessionId);
}

/** A Bot's permission mode in one of its turns. */
export function botPermission(store: Store, botId: string, turnId: string): PermissionMode {
  return permissionAfterMail(store.permissionModeFor(botId), turnReadMail(store, turnId));
}

/** A project session's permission mode. */
export function projectPermission(store: Store, sessionId: string): PermissionMode {
  return permissionAfterMail(store.projectPermissionMode(sessionId), sessionReadMail(store, sessionId));
}

/**
 * Whether a call names the folders saved attachments and `.eml` files go to (`mail-attachments/` in
 * a workspace, `.deskfolk/mail/` in a project): opening one there is reading mail. `call` is a path,
 * a command, or a call's whole input.
 */
export function namesSavedMail(call: unknown): boolean {
  const text = (typeof call === "string" ? call : JSON.stringify(call) ?? "").replace(/\\+/g, "/");
  return /(?:^|[/\s'"=:([{,<>|;&])(?:mail-attachments|\.deskfolk\/+mail)(?![\w.-])/.test(text);
}
