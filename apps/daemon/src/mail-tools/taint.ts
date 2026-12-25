/**
 * Anti-prompt-injection taint tracking for untrusted external email content (ADR 0125 / ADR 0126).
 *
 * - For Bots, taint lives on `Live.taintedByUntrustedMail` per turn and propagates to child turns/delegations.
 * - For Project sessions, taint persists per `sessionId` (because local agents resume their own history)
 *   until the session is cleared or deleted.
 * - Once tainted, both `auto` and `allow_all` downgrade to `ask_first` for subsequent shell, file writes,
 *   web fetches, non-read-only external MCP calls, and cross-turn persistent writes (memory/skills/routines).
 */
import type { PermissionMode } from "@real-bot/protocol";

const taintedProjectSessions = new Set<string>();

export function markProjectSessionTainted(sessionId: string): void {
  if (sessionId) taintedProjectSessions.add(sessionId);
}

export function isProjectSessionTainted(sessionId: string): boolean {
  return taintedProjectSessions.has(sessionId);
}

export function clearProjectSessionTainted(sessionId: string): void {
  taintedProjectSessions.delete(sessionId);
}

/**
 * Effective permission mode once a turn or project session has read untrusted external mail content.
 * `read_only` stays `read_only`; both `auto` and `allow_all` downgrade to `ask_first`.
 */
export function effectiveUntrustedMailPermissionMode(
  baseMode: PermissionMode,
  tainted: boolean,
): PermissionMode {
  if (!tainted) return baseMode;
  if (baseMode === "read_only") return "read_only";
  return "ask_first";
}

/**
 * True when a path refers to Deskfolk's isolated mail attachment drop folders
 * (`.../mail-attachments/...` for Bots or `.../.deskfolk/mail/...` for project sessions).
 * Reading files from these folders re-triggers untrusted mail taint.
 */
export function isMailAttachmentStoragePath(pathValue: string): boolean {
  const norm = pathValue.replace(/\\/g, "/");
  return /(?:^|\/)(?:mail-attachments|\.deskfolk\/mail)(?:\/|$)/.test(norm);
}
