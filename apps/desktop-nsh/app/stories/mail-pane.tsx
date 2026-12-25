/**
 * Standalone story for `MailPane`: seeds one local mailbox, two threads and an active message so
 * headless UI tests can drag-resize both column dividers and verify solid vs glass-card surfaces.
 */
import type { MailAccount, MailFolder, MailMessageDetail, MailThreadSummary } from "@real-bot/protocol";
import { host, View } from "nsh";
import { mailStore } from "../src/m/mail/mail-store.svelte.ts";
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

export default function MailPaneStory() {
  const params = (host.params ?? {}) as { inPaneBody?: boolean; empty?: boolean; host?: "pane" | "page" };
  if (params.empty) {
    Reflect.set(mailStore, "loaded", true);
    mailStore.accounts.set([]);
    mailStore.folders.set([]);
    mailStore.threads.set([]);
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
