/** MailStore unread badge hydration, event updates, and optimistic read clearing. */
import type { ClientEvent, MailAccount, MailFolder, MailMessageDetail } from "@real-bot/protocol";
import { expect, test } from "nsh/test";
import type { MessengerApi } from "../messenger-api.ts";
import { MailStore } from "./mail-store.svelte.ts";

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

function makeAccount(id: string, enabled = true): MailAccount {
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

function makeFolder(id: string, accountId: string, specialUse: MailFolder["special_use"], unread: number): MailFolder {
  return {
    id,
    account_id: accountId,
    path: id,
    delimiter: "/",
    name: id,
    special_use: specialUse,
    unread_count: unread,
    total_count: unread + 1,
    uid_validity: 1,
    sort_order: 1,
  };
}

test("probeSupport hydrates accounts and folders immediately so inboxUnread is available before Mail opens", async () => {
  let folderList = [makeFolder("f-in", "a1", "inbox", 3), makeFolder("f-junk", "a1", "junk", 9)];
  let threadsCalls = 0;
  const api = {
    mailPresets: async () => ({ items: [] }),
    mailAccounts: async () => ({ items: [makeAccount("a1", true)] }),
    mailFolders: async () => ({ items: folderList }),
    mailThreads: async () => {
      threadsCalls += 1;
      return { items: [] };
    },
  } as unknown as MessengerApi;

  const store = new MailStore();
  expect(await store.probeSupport(api)).toBe(true);
  await flush();
  expect(store.supported()).toBe(true);
  expect(store.inboxUnread()).toBe(3);

  // Incoming mail.folder.changed refreshes unread count without fetching threads while Mail hasn't loaded.
  folderList = [makeFolder("f-in", "a1", "inbox", 5), makeFolder("f-junk", "a1", "junk", 9)];
  store.handleEvent(api, {
    event: "mail.folder.changed",
    occurred_at: "2026-12-25T00:01:00Z",
    account_id: "a1",
    folder_ids: ["f-in"],
  } as ClientEvent);
  await flush();
  expect(store.inboxUnread()).toBe(5);
  expect(threadsCalls).toBe(0);

  // Disabling the account clears its contribution to inboxUnread; removing it drops its folders too.
  store.handleEvent(api, {
    event: "mail.account.upsert",
    occurred_at: "2026-12-25T00:02:00Z",
    ...makeAccount("a1", false),
  } as ClientEvent);
  expect(store.inboxUnread()).toBe(0);

  store.handleEvent(api, {
    event: "mail.account.upsert",
    occurred_at: "2026-12-25T00:03:00Z",
    ...makeAccount("a1", true),
  } as ClientEvent);
  expect(store.inboxUnread()).toBe(5);

  store.handleEvent(api, {
    event: "mail.account.removed",
    occurred_at: "2026-12-25T00:04:00Z",
    id: "a1",
  } as ClientEvent);
  expect(store.inboxUnread()).toBe(0);
});

test("openThread optimistically decrements inboxUnread and batchOp refreshes folder counts", async () => {
  let folderUnread = 2;
  const msg = {
    id: "m1",
    account_id: "a1",
    folder_id: "f-in",
    folder_role: "inbox",
    thread_id: "t1",
    is_unread: true,
  } as unknown as MailMessageDetail;
  const api = {
    mailThread: async () => ({ thread_id: "t1", messages: [msg] }),
    mailBatchOp: async () => {
      folderUnread = Math.max(0, folderUnread - 1);
      return { ok: true, count: 1 };
    },
    mailFolders: async () => ({ items: [makeFolder("f-in", "a1", "inbox", folderUnread)] }),
    mailThreads: async () => ({ items: [] }),
  } as unknown as MessengerApi;

  const store = new MailStore();
  store.accounts.set([makeAccount("a1", true)]);
  store.folders.set([makeFolder("f-in", "a1", "inbox", 2)]);
  expect(store.inboxUnread()).toBe(2);

  await store.openThread(api, "t1");
  expect(store.inboxUnread()).toBe(1);

  await store.batchOp(api, ["m2"], { op: "mark_read" });
  expect(store.inboxUnread()).toBe(0);
});

test("select forwards per-account inbox scope and markAllRead refreshes folders and threads", async () => {
  const threadQueries: Array<Record<string, unknown>> = [];
  const markCalls: Array<Record<string, unknown>> = [];
  let f1Unread = 3;
  let f2Unread = 2;
  const api = {
    mailThreads: async (params: Record<string, unknown>) => {
      threadQueries.push(params);
      return { items: [] };
    },
    mailFolders: async () => ({
      items: [makeFolder("f1", "a1", "inbox", f1Unread), makeFolder("f2", "a2", "inbox", f2Unread)],
    }),
    mailMarkAllRead: async (scope: Record<string, unknown>) => {
      markCalls.push(scope);
      if (scope.accountId === "a1") {
        const count = f1Unread;
        f1Unread = 0;
        return { ok: true, count };
      }
      const count = f1Unread + f2Unread;
      f1Unread = 0;
      f2Unread = 0;
      return { ok: true, count };
    },
  } as unknown as MessengerApi;

  const store = new MailStore();
  store.accounts.set([makeAccount("a1", true), makeAccount("a2", true)]);
  store.folders.set([makeFolder("f1", "a1", "inbox", 3), makeFolder("f2", "a2", "inbox", 2)]);
  expect(store.inboxUnread()).toBe(5);

  await store.select(api, { kind: "unified", view: "unified:inbox", accountId: "a1" });
  expect(threadQueries.at(-1)?.view).toBe("unified:inbox");
  expect(threadQueries.at(-1)?.accountId).toBe("a1");

  const r1 = await store.markAllRead(api, { view: "unified:inbox", accountId: "a1" });
  expect(r1).toEqual({ ok: true, count: 3 });
  expect(store.inboxUnread()).toBe(2);

  const r2 = await store.markAllRead(api, { view: "unified:inbox" });
  expect(r2).toEqual({ ok: true, count: 2 });
  expect(store.inboxUnread()).toBe(0);
  expect(markCalls).toEqual([
    { view: "unified:inbox", accountId: "a1" },
    { view: "unified:inbox" },
  ]);
});
