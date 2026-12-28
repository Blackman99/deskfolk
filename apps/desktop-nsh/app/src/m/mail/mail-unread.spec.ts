import { describe, expect, test } from "bun:test";
import type { MailAccount, MailFolder, MailSpecialUse } from "@real-bot/protocol";
import { mailAccountInboxUnreadCount, mailInboxUnreadCount } from "./mail-unread.ts";

function folder(id: string, accountId: string, specialUse: MailSpecialUse, unreadCount: number): MailFolder {
  return {
    id,
    account_id: accountId,
    path: id,
    delimiter: "/",
    name: id,
    special_use: specialUse,
    unread_count: unreadCount,
    total_count: unreadCount + 5,
    uid_validity: 1,
    sort_order: 1,
  };
}

function account(id: string, enabled: boolean): MailAccount {
  return {
    id,
    label: id,
    email: `${id}@example.com`,
    provider_preset: "gmail",
    auth_kind: "password",
    imap: { host: "imap.example.com", port: 993, tls: "tls", username: `${id}@example.com` },
    smtp: { host: "smtp.example.com", port: 465, tls: "tls", username: `${id}@example.com` },
    aliases: [],
    sync_days: 90,
    notify_mode: "all",
    use_system_proxy: false,
    server_auto_saves_sent: true,
    requires_imap_id: false,
    bot_access: "none",
    allowed_bot_ids: [],
    default_signature_id: null,
    default_smime_cert_id: null,
    has_credential: true,
    status: "connected",
    last_sync_at: null,
    last_error: null,
    enabled,
    revision: 1,
    created_at: "2026-12-25T00:00:00Z",
    updated_at: "2026-12-25T00:00:00Z",
  };
}

describe("mailInboxUnreadCount", () => {
  test("sums only Inbox folders and ignores All Mail, Junk, Trash, Sent, Drafts, and Custom", () => {
    const folders = [
      folder("f-inbox-1", "a1", "inbox", 3),
      folder("f-inbox-2", "a2", "inbox", 4),
      folder("f-all-1", "a1", "all", 7),
      folder("f-junk-1", "a1", "junk", 12),
      folder("f-trash-1", "a1", "trash", 5),
      folder("f-sent-1", "a1", "sent", 1),
      folder("f-drafts-1", "a1", "drafts", 2),
      folder("f-custom-1", "a1", "custom", 9),
    ];
    expect(mailInboxUnreadCount(folders, [account("a1", true), account("a2", true)])).toBe(7);
  });

  test("excludes folders belonging to disabled or unknown accounts when accounts are loaded", () => {
    const folders = [
      folder("f-inbox-1", "a1", "inbox", 3),
      folder("f-inbox-2", "a2", "inbox", 5),
      folder("f-inbox-3", "orphan", "inbox", 2),
    ];
    expect(mailInboxUnreadCount(folders, [account("a1", true), account("a2", false)])).toBe(3);
    expect(mailInboxUnreadCount(folders, [account("a1", false), account("a2", false)])).toBe(0);
  });

  test("counts all inbox folders when accounts have not loaded yet", () => {
    const folders = [
      folder("f-inbox-1", "a1", "inbox", 2),
      folder("f-inbox-2", "a2", "inbox", 6),
      folder("f-junk-1", "a1", "junk", 10),
    ];
    expect(mailInboxUnreadCount(folders)).toBe(8);
  });

  test("returns 0 when no unread messages exist", () => {
    expect(mailInboxUnreadCount([])).toBe(0);
    expect(mailInboxUnreadCount([folder("f-inbox-1", "a1", "inbox", 0)], [account("a1", true)])).toBe(0);
  });

  test("mailAccountInboxUnreadCount sums only the specified account's Inbox folders", () => {
    const folders = [
      folder("f-inbox-1", "a1", "inbox", 4),
      folder("f-custom-1", "a1", "custom", 9),
      folder("f-inbox-2", "a2", "inbox", 7),
    ];
    expect(mailAccountInboxUnreadCount(folders, "a1")).toBe(4);
    expect(mailAccountInboxUnreadCount(folders, "a2")).toBe(7);
    expect(mailAccountInboxUnreadCount(folders, "a3")).toBe(0);
  });
});
