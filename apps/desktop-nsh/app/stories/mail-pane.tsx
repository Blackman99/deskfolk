/**
 * Standalone story for `MailPane`: seeds one local mailbox, two threads and an active message so
 * headless UI tests can drag-resize both column dividers and verify solid vs glass-card surfaces.
 */
import type { MailAccount, MailFolder, MailMessageDetail, MailThreadSummary } from "@real-bot/protocol";
import { cleanup, host, View } from "nsh";
import { mailStore, type MailMarkAllReadScope } from "../src/m/mail/mail-store.svelte.ts";
import type { MessengerApi } from "../src/m/messenger-api.ts";
import { runtime } from "../src/runtime";
import { InPaneBody } from "../src/ui/glass";
import { MailPane } from "../src/ui/mail/MailPane";

const ACCOUNT: MailAccount = {
  id: "acc-demo",
  label: "Demo Lark Mail",
  email: "demo@example.com",
  provider_preset: "lark_mail",
  auth_kind: "password",
  imap: { host: "imap.larksuite.com", port: 993, tls: "tls", username: "demo@example.com" },
  smtp: { host: "smtp.larksuite.com", port: 465, tls: "tls", username: "demo@example.com" },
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
  last_error: null,
  last_sync_at: null,
  enabled: true,
  revision: 1,
  created_at: "2026-12-20T00:00:00Z",
  updated_at: "2026-12-20T00:00:00Z",
};

const FOLDER: MailFolder = {
  id: "fld-inbox",
  account_id: ACCOUNT.id,
  path: "INBOX",
  name: "Inbox",
  special_use: "inbox",
  delimiter: "/",
  uid_validity: 1,
  sort_order: 1,
  unread_count: 1,
  total_count: 2,
};

const THREADS: MailThreadSummary[] = [
  {
    thread_id: "thr-1",
    account_ids: [ACCOUNT.id],
    folder_ids: [FOLDER.id],
    subject: "Welcome to Deskfolk Mail",
    snippet: "Testing resizable columns and translucent pane styling.",
    participants: [{ name: "Alice", address: "alice@example.com" }],
    latest_date_ms: Date.UTC(2026, 11, 24, 12, 0),
    latest_message_id: "msg-1",
    message_count: 1,
    unread_count: 1,
    is_flagged: true,
    flag_color: "blue",
    has_attachments: true,
    is_vip: true,
    is_muted: false,
    reminder_at: null,
    smime_state: "none",
  },
];

const MESSAGE: MailMessageDetail = {
  id: "msg-1",
  account_id: ACCOUNT.id,
  folder_id: FOLDER.id,
  folder_role: "inbox",
  uid: 1,
  message_id: "<msg-1@example.com>",
  thread_id: "thr-1",
  subject: "Welcome to Deskfolk Mail",
  from: [{ name: "Alice", address: "alice@example.com" }],
  to: [{ name: "Demo", address: "demo@example.com" }],
  cc: [],
  bcc: [],
  reply_to: [],
  date_ms: Date.UTC(2026, 11, 24, 12, 0),
  snippet: "Testing resizable columns and translucent pane styling.",
  text_body: "Hello from Deskfolk Mail.\n\nThis message verifies split resizing and glass surface transparency.",
  html_body: null,
  has_remote_images: false,
  remote_images_allowed: false,
  is_unread: false,
  is_flagged: true,
  flag_color: "blue",
  is_answered: false,
  is_forwarded: false,
  is_muted: false,
  is_vip: true,
  reminder_at: null,
  has_attachments: true,
  attachments: [
    {
      id: "att-demo-1",
      message_id: "msg-1",
      part_id: "2",
      cid: null,
      filename: "quarterly-report.pdf",
      mime_type: "application/pdf",
      size: 24576,
      is_inline: false,
      downloaded: true,
    },
  ],
  smime_state: "none",
  smime: { state: "none" },
  raw_headers: [],
  body_fetched: true,
  size: 128,
};

function makeMultiAccountFixture() {
  const work: MailAccount = {
    ...ACCOUNT,
    id: "acc-work",
    label: "Work Mail",
    email: "work@example.com",
    provider_preset: "gmail",
  };
  const personal: MailAccount = {
    ...ACCOUNT,
    id: "acc-personal",
    label: "Personal iCloud",
    email: "me@icloud.com",
    provider_preset: "icloud",
  };
  let folders: MailFolder[] = [
    { ...FOLDER, id: "fld-work-inbox", account_id: work.id, path: "INBOX", name: "Inbox", special_use: "inbox", unread_count: 2, total_count: 4 },
    { ...FOLDER, id: "fld-work-cat", account_id: work.id, path: "INBOX/Alerts", name: "Alerts", special_use: "custom", sort_order: 50, unread_count: 2, total_count: 2 },
    { ...FOLDER, id: "fld-personal-inbox", account_id: personal.id, path: "INBOX", name: "Inbox", special_use: "inbox", unread_count: 1, total_count: 2 },
  ];
  let threads: MailThreadSummary[] = [
    {
      ...THREADS[0]!,
      thread_id: "thr-work-1",
      account_ids: [work.id],
      folder_ids: ["fld-work-inbox"],
      subject: "Work Q4 Roadmap",
      latest_message_id: "msg-work-1",
      unread_count: 2,
    },
    {
      ...THREADS[0]!,
      thread_id: "thr-work-cat-1",
      account_ids: [work.id],
      folder_ids: ["fld-work-cat"],
      subject: "Deploy Alert",
      latest_message_id: "msg-work-cat-1",
      unread_count: 2,
    },
    {
      ...THREADS[0]!,
      thread_id: "thr-personal-1",
      account_ids: [personal.id],
      folder_ids: ["fld-personal-inbox"],
      subject: "Weekend Dinner",
      latest_message_id: "msg-personal-1",
      unread_count: 1,
    },
  ];

  const filterThreads = (params: { view?: string; accountId?: string; folderId?: string } = {}) => {
    return threads.filter((t) => {
      if (params.accountId && !t.account_ids.includes(params.accountId)) return false;
      if (params.folderId) return t.folder_ids.includes(params.folderId);
      if (params.view === "unified:inbox") {
        return t.folder_ids.some((fid) => folders.find((f) => f.id === fid)?.special_use === "inbox");
      }
      return true;
    });
  };

  const mockApi = {
    mailPresets: async () => ({ items: [] }),
    mailAccounts: async () => ({ items: [work, personal] }),
    mailFolders: async () => ({ items: folders.map((f) => ({ ...f })) }),
    mailThreads: async (params: { view?: string; accountId?: string; folderId?: string } = {}) => ({
      items: filterThreads(params).map((t) => ({ ...t })),
    }),
    mailThread: async (threadId: string) => ({ thread_id: threadId, messages: [] }),
    mailMarkAllRead: async (scope: MailMarkAllReadScope) => {
      let cleared = 0;
      const clearedFolderIds = new Set<string>();
      folders = folders.map((f) => {
        const matchesFolder = scope.folderId ? f.id === scope.folderId : true;
        const matchesAccount = scope.accountId ? f.account_id === scope.accountId : true;
        const matchesView = !scope.folderId && scope.view === "unified:inbox" ? f.special_use === "inbox" : true;
        if (matchesFolder && matchesAccount && matchesView && f.unread_count > 0) {
          cleared += f.unread_count;
          clearedFolderIds.add(f.id);
          return { ...f, unread_count: 0 };
        }
        return f;
      });
      if (clearedFolderIds.size > 0) {
        threads = threads.map((t) =>
          t.folder_ids.some((fid) => clearedFolderIds.has(fid)) ? { ...t, unread_count: 0 } : t,
        );
      }
      return { ok: true, count: cleared };
    },
    syncMailAccount: async () => ({ started: true }),
  } as unknown as MessengerApi;

  return { accounts: [work, personal], folders, threads: filterThreads({ view: "unified:inbox" }), mockApi };
}

export default function MailPaneStory() {
  const params = (host.params ?? {}) as { inPaneBody?: boolean; empty?: boolean; multiAccount?: boolean; host?: "pane" | "page" };
  mailStore.selection.set({ kind: "unified", view: "unified:inbox" });
  if (params.empty) {
    Reflect.set(mailStore, "loaded", true);
    mailStore.accounts.set([]);
    mailStore.folders.set([]);
    mailStore.threads.set([]);
    mailStore.activeThreadId.set(null);
    mailStore.activeMessages.set([]);
  } else if (params.multiAccount) {
    const fx = makeMultiAccountFixture();
    Reflect.set(mailStore, "loaded", true);
    Object.defineProperty(runtime, "client", {
      configurable: true,
      get: () => fx.mockApi,
    });
    cleanup(() => {
      delete (runtime as unknown as Record<string, unknown>).client;
    });
    mailStore.accounts.set(fx.accounts);
    mailStore.folders.set(fx.folders);
    mailStore.threads.set(fx.threads);
    mailStore.activeThreadId.set(null);
    mailStore.activeMessages.set([]);
  } else {
    Reflect.set(mailStore, "loaded", true);
    mailStore.accounts.set([ACCOUNT]);
    mailStore.folders.set([FOLDER]);
    mailStore.threads.set(THREADS);
    if (params.host === "page") {
      mailStore.activeThreadId.set(null);
      mailStore.activeMessages.set([]);
    } else {
      mailStore.activeThreadId.set("thr-1");
      mailStore.activeMessages.set([MESSAGE]);
    }
  }

  const body = (
    <View class="flex-1 min-h-0">
      <MailPane host={params.host} />
    </View>
  );

  return params.inPaneBody ? <InPaneBody.Provider value={true}>{body}</InPaneBody.Provider> : body;
}
