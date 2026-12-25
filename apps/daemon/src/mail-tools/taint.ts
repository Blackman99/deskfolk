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
const taintedMessages = new Set<string>();
const MAX_TAINTED_MESSAGES = 4096;

export function markProjectSessionTainted(sessionId: string): void {
  if (sessionId) taintedProjectSessions.add(sessionId);
}

export function isProjectSessionTainted(sessionId: string): boolean {
  return taintedProjectSessions.has(sessionId);
}

export function clearProjectSessionTainted(sessionId: string): void {
  taintedProjectSessions.delete(sessionId);
}

/** Marks a chat message (e.g. sent by a mail-tainted Bot) so any Bot woken by it inherits taint. */
export function markMessageTainted(messageId: string): void {
  if (!messageId) return;
  if (taintedMessages.size >= MAX_TAINTED_MESSAGES) {
    const oldest = taintedMessages.values().next().value;
    if (oldest) taintedMessages.delete(oldest);
  }
  taintedMessages.add(messageId);
}

export function isMessageTainted(messageId: string | null | undefined): boolean {
  return Boolean(messageId && taintedMessages.has(messageId));
}

/**
 * Detects messages that embed quoted external email content from the desktop/mobile "Quote in Chat"
 * action so turns/sessions reading them inherit untrusted-mail taint immediately.
 */
export function hasQuotedMailContent(body: string | null | undefined): boolean {
  if (!body) return false;
  return (
    body.includes("<!-- deskfolk-quoted-mail -->") ||
    /(?:^|\n)(?:> )?(?:【引用邮件】|\[Quoted Email\]|\[邮件引用\])/.test(body) ||
    /(?:^|\n)> \*\*Email\*\*:\s.+\n> \*\*From\*\*:\s.+\n> \*\*Date\*\*:\s/m.test(body) ||
    /(?:^|\n)From:\s.+\nSubject:\s.+\nDate:\s/m.test(body)
  );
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
