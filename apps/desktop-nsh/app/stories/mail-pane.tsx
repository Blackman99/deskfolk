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
  created_at: "2026-12-20T00:00:00Z",
  updated_at: "2026-12-20T00:00:00Z",
};

const FOLDER: MailFolder = {
  id: "fld-inbox",
  account_id: ACCOUNT.id,
  remote_name: "INBOX",
  name: "Inbox",
  role: "inbox",
  delimiter: "/",
  uid_validity: 1,
  highest_modseq: null,
  unread_count: 1,
  total_count: 2,
};

const THREADS: MailThreadSummary[] = [
  {
    thread_id: "thr-1",
    account_id: ACCOUNT.id,
    subject: "Welcome to Deskfolk Mail",
    snippet: "Testing resizable columns and translucent pane styling.",
    participants: [{ name: "Alice", address: "alice@example.com" }],
    latest_date_ms: Date.UTC(2026, 11, 24, 12, 0),
    message_count: 1,
    unread_count: 1,
    flag_color: "blue",
    has_attachments: false,
    is_vip: true,
    is_muted: false,
    has_reminder: false,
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
  in_reply_to: null,
  references: [],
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
  flags: [],
  flag_color: "blue",
  has_attachments: false,
  attachments: [],
  smime_state: "none",
  smime_detail: null,
  size_bytes: 128,
};

export default function MailPaneStory() {
  const params = (host.params ?? {}) as { inPaneBody?: boolean; empty?: boolean };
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
    mailStore.activeThreadId.set("thr-1");
    mailStore.activeMessages.set([MESSAGE]);
  }

  const body = (
    <View class="flex-1 min-h-0">
      <MailPane />
    </View>
  );

  return params.inPaneBody ? <InPaneBody.Provider value={true}>{body}</InPaneBody.Provider> : body;
}
