/**
 * What carries mail from outside (ADR 0126): a Bot's turn that read some, a line written in such a
 * turn or quoting a mail, work such a turn handed to another Bot (`inbox`), and a project session
 * that read or was given some. Kept in the store rather than in
 * the running process: a restart in the middle of a job must not make the mail it read trusted.
 *
 * A turn takes it over from the line that woke it, from any line it hears on the way, and from the
 * turns before it on the same work; a line, from the turn that wrote it. So a mail's words stay
 * marked however many Bots pass them on. A project session keeps it until its history is cleared:
 * its agent resumes its own conversation.
 */
import { isoNow } from "../ids";
import type { StoreContext } from "./shared";

export type MailTaintScope = "turn" | "message" | "inbox" | "session";

/** A line that quotes a mail: 「引用到对话」's own form, or a mail's headers pasted in. */
export function quotesMail(body: string | null | undefined): boolean {
  if (!body) return false;
  return /(?:^|\n)> \*\*Email\*\*:[^\n]*\n> \*\*From\*\*:[^\n]*\n> \*\*Date\*\*:/.test(body)
    || /(?:^|\n)From:\s[^\n]+\nSubject:\s[^\n]+\nDate:\s/.test(body);
}

export function hasMailTaint(ctx: StoreContext, scope: MailTaintScope, id: string): boolean {
  return ctx.db.query("SELECT 1 FROM mail_taints WHERE scope = ? AND id = ?").get(scope, id) !== null;
}

export function markMailTaint(ctx: StoreContext, scope: MailTaintScope, id: string): void {
  ctx.db.run("INSERT OR IGNORE INTO mail_taints (scope, id, at) VALUES (?, ?, ?)", [scope, id, isoNow()]);
}

export function clearMailTaint(ctx: StoreContext, scope: MailTaintScope, id: string): void {
  ctx.db.run("DELETE FROM mail_taints WHERE scope = ? AND id = ?", [scope, id]);
}

/** A line as it is written or changed: marked when its turn is, or when it quotes a mail itself. */
export function markLineFromMail(ctx: StoreContext, line: { id: string; turnId?: string | null; body: string }): void {
  if ((line.turnId && hasMailTaint(ctx, "turn", line.turnId)) || quotesMail(line.body)) markMailTaint(ctx, "message", line.id);
}

/** Work queued for a Bot in another's words, or on a line that carries mail. */
export function markInboxFromMail(ctx: StoreContext, item: { seq: number; fromTurnId?: string | null; messageId: string | null }): void {
  if ((item.fromTurnId && hasMailTaint(ctx, "turn", item.fromTurnId)) || (item.messageId && hasMailTaint(ctx, "message", item.messageId))) {
    markMailTaint(ctx, "inbox", String(item.seq));
  }
}

/** A turn reading a line that carries mail is marked with it. */
export function hearLineFromMail(ctx: StoreContext, turnId: string, messageId: string | null | undefined): void {
  if (messageId && hasMailTaint(ctx, "message", messageId)) markMailTaint(ctx, "turn", turnId);
}

/**
 * A turn as it starts: marked when the line that woke it is, or an earlier turn on the same job. In a
 * conversation with no job one piece of work never ends, so there only a turn cut off in the middle
 * hands its mark to the one that takes over.
 */
export function inheritMailTaint(ctx: StoreContext, turnId: string): void {
  const carries = ctx.db.query(
    `SELECT 1 FROM turns t WHERE t.id = ? AND (
       EXISTS (SELECT 1 FROM mail_taints m WHERE m.scope = 'message' AND m.id = t.trigger_message_id)
       OR (t.task_id IS NOT NULL AND EXISTS (
         SELECT 1 FROM turns before JOIN mail_taints m ON m.scope = 'turn' AND m.id = before.id
         WHERE before.work_item_id = t.work_item_id))
       OR EXISTS (
         SELECT 1 FROM mail_taints m JOIN turns cut ON cut.id = m.id WHERE m.scope = 'turn' AND cut.status = 'interrupted'
           AND cut.id = (SELECT id FROM turns WHERE work_item_id = t.work_item_id AND id <> t.id ORDER BY created_at DESC, rowid DESC LIMIT 1)))`,
  ).get(turnId) !== null;
  if (carries) markMailTaint(ctx, "turn", turnId);
}
