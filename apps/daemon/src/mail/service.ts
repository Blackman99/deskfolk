/**
 * Shared Mail business service (ADR 0125 / ADR 0126).
 * Used by both HTTP routes (`local-api/routes/mail.ts`) and Bot/Project-session mail tools
 * (`mail-tools/`) so optimistic cache updates, pending-op queueing, outbox transitions,
 * and coalesced ClientEvents stay strictly identical across every entry point.
 */
import {
  toMailOutboxEventSummary,
  type ClientEvent,
  type MailAddress,
  type MailBatchOp,
  type MailFlagColor,
  type MailFolder,
  type MailMessageDetail,
  type MailOutboxItem,
  type MailOutboxState,
  type MailReminder,
  type MailRule,
  type MailSignature,
  type MailSmartMailbox,
  type MailThreadSummary,
  type MailVip,
} from "@real-bot/protocol";
import { HttpError } from "../errors";
import { isoNow, ulid } from "../ids";
import type { Store } from "../store";
import type { CreateDraftInput, PatchDraftInput } from "../store/mail-outbox";
import type { MailCacheDb } from "./cache-db";
import type { MailSupervisor } from "./supervisor";

export type MailServiceDeps = {
  store: Store;
  mail: MailSupervisor;
  publish: (event: ClientEvent) => void;
};

export type MailService = ReturnType<typeof createMailService>;

export function applyOptimisticBatchOp(
  cache: MailCacheDb,
  accountId: string,
  messageIds: string[],
  op: MailBatchOp,
): void {
  switch (op.op) {
    case "mark_read":
      cache.applyLocalFlags(messageIds, { is_unread: false });
      break;
    case "mark_unread":
      cache.applyLocalFlags(messageIds, { is_unread: true });
      break;
    case "set_flag":
      cache.applyLocalFlags(messageIds, { is_flagged: true, flag_color: op.color });
      break;
    case "clear_flag":
      cache.applyLocalFlags(messageIds, { is_flagged: false, flag_color: null });
      break;
    case "mute_thread":
      cache.applyLocalFlags(messageIds, { is_muted: op.muted });
      break;
    case "delete_forever":
      cache.deleteLocalMessages(messageIds);
      break;
    case "move_folder": {
      const f = cache.getFolder(op.target_folder_id);
      if (f) cache.moveLocalMessages(messageIds, f.id, f.special_use);
      break;
    }
    case "archive":
    case "mark_junk":
    case "move_trash": {
      const role = op.op === "archive" ? "archive" : op.op === "mark_junk" ? "junk" : "trash";
      const f = cache.listFolders(accountId).find((x) => x.special_use === role);
      if (f) cache.moveLocalMessages(messageIds, f.id, f.special_use);
      break;
    }
  }
}

export function createMailService(deps: MailServiceDeps) {
  const { store, mail, publish } = deps;
  const vipSet = () => new Set(store.listMailVips().map((v) => v.email.toLowerCase()));
  const reminderMap = () => new Map(store.listMailReminders().map((r) => [r.message_id, r.remind_at]));
  const trustedImgSet = () => new Set(store.listTrustedMailImageSenders().map((s) => s.toLowerCase()));

  return {
    vipSet,
    reminderMap,
    trustedImgSet,

    listFolders(accountId?: string): MailFolder[] {
      return mail.getCache().listFolders(accountId);
    },

    async createFolder(accountId: string, folderPath: string): Promise<MailFolder> {
      const account = store.getMailAccount(accountId);
      const secret = await store.getMailAccountCredential(accountId);
      if (!secret) throw new HttpError(409, "auth_required", "account credentials missing");
      await mail.callWorker({ cmd: "create_folder", account, secret, path: folderPath });
      const created = mail.getCache().upsertFolder({
        id: ulid(),
        account_id: accountId,
        path: folderPath,
        delimiter: "/",
        name: folderPath.split("/").at(-1) ?? folderPath,
        special_use: "custom",
        uid_validity: null,
      });
      publish({ event: "mail.folder.changed", occurred_at: isoNow(), account_id: accountId, folder_ids: [created.id] });
      return created;
    },

    async renameFolder(folderId: string, newPath: string): Promise<MailFolder> {
      const folder = mail.getCache().getFolder(folderId);
      if (!folder) throw new HttpError(404, "not_found", "folder not found");
      const account = store.getMailAccount(folder.account_id);
      const secret = await store.getMailAccountCredential(folder.account_id);
      if (!secret) throw new HttpError(409, "auth_required", "account credentials missing");
      await mail.callWorker({ cmd: "rename_folder", account, secret, oldPath: folder.path, newPath });
      mail.getCache().db.run("UPDATE folders SET path = ?, name = ? WHERE id = ?", [
        newPath,
        newPath.split(folder.delimiter).at(-1) ?? newPath,
        folder.id,
      ]);
      publish({ event: "mail.folder.changed", occurred_at: isoNow(), account_id: folder.account_id, folder_ids: [folder.id] });
      return mail.getCache().getFolder(folder.id)!;
    },

    async deleteFolder(folderId: string): Promise<void> {
      const folder = mail.getCache().getFolder(folderId);
      if (!folder) throw new HttpError(404, "not_found", "folder not found");
      const account = store.getMailAccount(folder.account_id);
      const secret = await store.getMailAccountCredential(folder.account_id);
      if (!secret) throw new HttpError(409, "auth_required", "account credentials missing");
      await mail.callWorker({ cmd: "delete_folder", account, secret, path: folder.path });
      mail.getCache().clearFolderMessages(folder.id);
      mail.getCache().db.run("DELETE FROM folders WHERE id = ?", [folder.id]);
      publish({ event: "mail.folder.changed", occurred_at: isoNow(), account_id: folder.account_id, folder_ids: [folder.id] });
    },

    listThreads(opts: {
      view?: string;
      accountId?: string;
      folderId?: string;
      smartMailboxId?: string;
      onlyUnread?: boolean;
      onlyFlagged?: boolean;
      onlyWithAttachments?: boolean;
      flagColor?: MailFlagColor;
      limit?: number;
      offset?: number;
    }): MailThreadSummary[] {
      const smart = opts.smartMailboxId
        ? store.listMailSmartMailboxes().find((s) => s.id === opts.smartMailboxId)
        : undefined;
      return mail.getCache().listThreads({
        view: smart ? undefined : (opts.view ?? "unified:inbox"),
        accountId: opts.accountId,
        folderId: opts.folderId,
        smartFilter: smart?.filter,
        vipEmails: vipSet(),
        reminderMap: reminderMap(),
        onlyUnread: opts.onlyUnread,
        onlyFlagged: opts.onlyFlagged,
        onlyWithAttachments: opts.onlyWithAttachments,
        flagColor: opts.flagColor,
        limit: opts.limit,
        offset: opts.offset,
      });
    },

    getThreadMessages(threadId: string, opts?: { markReadNotifs?: boolean }): MailMessageDetail[] {
      if (opts?.markReadNotifs) store.markMailNotificationsRead(threadId);
      const prefs = store.getMailPreferences();
      return mail.getCache().getThreadMessages(threadId, vipSet(), reminderMap(), trustedImgSet(), prefs.block_remote_images);
    },

    getMessageDetail(messageId: string): MailMessageDetail | null {
      const prefs = store.getMailPreferences();
      return mail.getCache().getMessageDetail(messageId, vipSet(), reminderMap(), trustedImgSet(), prefs.block_remote_images);
    },

    async fetchMessageBody(messageId: string): Promise<MailMessageDetail | null> {
      const rec = mail.getCache().getMessageByIdRaw(messageId);
      if (!rec) throw new HttpError(404, "not_found", "message not found");
      await mail.fetchMessageBody(rec.id);
      return this.getMessageDetail(rec.id);
    },

    searchMessages(query: string, opts?: { accountId?: string; limit?: number }): MailThreadSummary[] {
      return mail.getCache().searchMessages(query, {
        accountId: opts?.accountId,
        limit: opts?.limit ?? 80,
        vipEmails: vipSet(),
        reminderMap: reminderMap(),
      });
    },

    suggestContacts(query: string, limit = 20, accountIds?: readonly string[]): MailAddress[] {
      return mail.getCache().suggestContacts(query, limit, accountIds);
    },

    /** What waits on your OK in Settings › Mail has changed. */
    actionRequestsChanged(): void {
      publish({ event: "mail.meta.changed", occurred_at: isoNow(), area: "preferences" });
    },

    applyBatchOp(messageIds: string[], op: MailBatchOp): { ok: true; count: number } {
      const now = isoNow();
      const byAccountFolder = new Map<
        string,
        { accountId: string; folderId: string; folderPath: string; uidValidity: number | null; messageIds: string[]; uids: number[] }
      >();
      const touchedFolders = new Map<string, Set<string>>();
      const touchedThreads = new Set<string>();
      for (const id of messageIds) {
        const snap = mail.getCache().getMessageSnapshot(id);
        if (!snap) continue;
        const raw = mail.getCache().getMessageByIdRaw(id);
        if (raw?.thread_id) touchedThreads.add(raw.thread_id);
        const key = `${snap.account_id}:${snap.folder_id}`;
        const grp = byAccountFolder.get(key) ?? {
          accountId: snap.account_id,
          folderId: snap.folder_id,
          folderPath: snap.folder_path,
          uidValidity: snap.uid_validity,
          messageIds: [],
          uids: [],
        };
        grp.messageIds.push(id);
        if (snap.uid > 0) grp.uids.push(snap.uid);
        byAccountFolder.set(key, grp);
        const fset = touchedFolders.get(snap.account_id) ?? new Set<string>();
        fset.add(snap.folder_id);
        touchedFolders.set(snap.account_id, fset);
      }
      for (const grp of byAccountFolder.values()) {
        applyOptimisticBatchOp(mail.getCache(), grp.accountId, grp.messageIds, op);
        if (op.op !== "mute_thread" && grp.uids.length > 0) {
          store.enqueueMailPendingOp(grp.accountId, grp.messageIds, op, {
            source_folder_path: grp.folderPath,
            uid_validity: grp.uidValidity,
            uids: grp.uids,
          });
        }
      }
      if (
        op.op === "mark_read" ||
        op.op === "archive" ||
        op.op === "move_trash" ||
        op.op === "mark_junk" ||
        op.op === "delete_forever"
      ) {
        for (const threadId of touchedThreads) {
          store.markMailNotificationsRead(threadId);
        }
      }
      for (const [accountId, fset] of touchedFolders.entries()) {
        publish({ event: "mail.folder.changed", occurred_at: now, account_id: accountId, folder_ids: [...fset] });
      }
      void mail.flushPendingOps().catch(() => undefined);
      return { ok: true, count: messageIds.length };
    },

    listOutbox(filter?: { account_id?: string; states?: MailOutboxState[] }): MailOutboxItem[] {
      return store.listMailOutbox(filter);
    },

    createDraft(input: CreateDraftInput): MailOutboxItem {
      const item = store.createMailDraft(input);
      publish({ event: "mail.outbox.upsert", occurred_at: isoNow(), ...toMailOutboxEventSummary(item) });
      return item;
    },

    patchDraft(id: string, input: PatchDraftInput): MailOutboxItem {
      const item = store.patchMailDraft(id, input);
      publish({ event: "mail.outbox.upsert", occurred_at: isoNow(), ...toMailOutboxEventSummary(item) });
      return item;
    },

    deleteDraft(id: string): void {
      store.deleteMailOutboxItem(id);
      publish({ event: "mail.outbox.removed", occurred_at: isoNow(), id });
    },

    submitDraft(id: string, opts?: { scheduled_at?: string | null; skip_undo?: boolean; minUndoSeconds?: number }): MailOutboxItem {
      const item = store.submitMailDraft(id, opts);
      publish({ event: "mail.outbox.upsert", occurred_at: isoNow(), ...toMailOutboxEventSummary(item) });
      if (item.state === "queued") void mail.tick().catch(() => undefined);
      return item;
    },

    undoSend(id: string): MailOutboxItem {
      const item = store.undoMailSend(id);
      publish({ event: "mail.outbox.upsert", occurred_at: isoNow(), ...toMailOutboxEventSummary(item) });
      return item;
    },

    rescheduleOutbox(id: string, scheduledAt: string): MailOutboxItem {
      const item = store.rescheduleMailOutbox(id, scheduledAt);
      publish({ event: "mail.outbox.upsert", occurred_at: isoNow(), ...toMailOutboxEventSummary(item) });
      return item;
    },

    retryOutbox(id: string, opts?: { forceAmbiguous?: boolean }): MailOutboxItem {
      const item = store.retryMailOutbox(id, opts);
      publish({ event: "mail.outbox.upsert", occurred_at: isoNow(), ...toMailOutboxEventSummary(item) });
      void mail.tick().catch(() => undefined);
      return item;
    },

    upsertRule(input: Parameters<Store["upsertMailRule"]>[0]): MailRule {
      const rule = store.upsertMailRule(input);
      publish({ event: "mail.meta.changed", occurred_at: isoNow(), area: "rules" });
      return rule;
    },

    deleteRule(id: string): void {
      store.deleteMailRule(id);
      publish({ event: "mail.meta.changed", occurred_at: isoNow(), area: "rules" });
    },

    upsertSmartMailbox(input: Parameters<Store["upsertMailSmartMailbox"]>[0]): MailSmartMailbox {
      const box = store.upsertMailSmartMailbox(input);
      publish({ event: "mail.meta.changed", occurred_at: isoNow(), area: "smart_mailboxes" });
      return box;
    },

    deleteSmartMailbox(id: string): void {
      store.deleteMailSmartMailbox(id);
      publish({ event: "mail.meta.changed", occurred_at: isoNow(), area: "smart_mailboxes" });
    },

    addVip(email: string, name: string): MailVip {
      const vip = store.addMailVip(email, name);
      publish({ event: "mail.meta.changed", occurred_at: isoNow(), area: "vips" });
      return vip;
    },

    deleteVip(idOrEmail: string): void {
      store.deleteMailVip(idOrEmail);
      publish({ event: "mail.meta.changed", occurred_at: isoNow(), area: "vips" });
    },

    upsertSignature(input: Parameters<Store["upsertMailSignature"]>[0]): MailSignature {
      const sig = store.upsertMailSignature(input);
      publish({ event: "mail.meta.changed", occurred_at: isoNow(), area: "signatures" });
      return sig;
    },

    deleteSignature(id: string): void {
      store.deleteMailSignature(id);
      publish({ event: "mail.meta.changed", occurred_at: isoNow(), area: "signatures" });
    },

    createReminder(input: Parameters<Store["createMailReminder"]>[0]): MailReminder {
      const rem = store.createMailReminder(input);
      publish({ event: "mail.meta.changed", occurred_at: isoNow(), area: "reminders" });
      return rem;
    },

    updateReminderStatus(
      id: string,
      status: "pending" | "triggered" | "done" | "dismissed",
      remindAt?: string,
    ): MailReminder {
      const rem = store.updateMailReminderStatus(id, status, remindAt);
      publish({ event: "mail.meta.changed", occurred_at: isoNow(), area: "reminders" });
      return rem;
    },

    addBlockedSender(pattern: string, action: "junk" | "trash") {
      const b = store.addBlockedMailSender(pattern, action);
      publish({ event: "mail.meta.changed", occurred_at: isoNow(), area: "blocked" });
      return b;
    },

    deleteBlockedSender(id: string): void {
      store.deleteBlockedMailSender(id);
      publish({ event: "mail.meta.changed", occurred_at: isoNow(), area: "blocked" });
    },
  };
}
