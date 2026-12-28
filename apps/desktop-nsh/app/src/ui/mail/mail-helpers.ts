/**
 * Pure presentation & action helpers shared by desktop `MailPane` and mobile `MailMobilePage` (ADR 0125).
 */
import type { MailAccount, MailFlagColor, MailFolder, MailMessageDetail, MailSmartMailbox } from "@real-bot/protocol";
import type { Copy } from "../../m/copy.ts";
import type { MailMarkAllReadScope, MailSelection } from "../../m/mail/mail-store.svelte.ts";
import type { IconName } from "../Icon";

export const FLAG_DOT_CLASS: Record<MailFlagColor, string> = {
  red: "bg-[#ef4444]",
  orange: "bg-[#f97316]",
  yellow: "bg-[#eab308]",
  green: "bg-[#22c55e]",
  blue: "bg-[#3b82f6]",
  purple: "bg-[#a855f7]",
  gray: "bg-[#6b7280]",
};

export type UnifiedMailViewRow = {
  view: string;
  label: (m: Copy["mail"]) => string;
  icon: IconName;
};

export const UNIFIED_MAIL_VIEWS: readonly UnifiedMailViewRow[] = [
  { view: "unified:inbox", label: (m) => m.viewInbox, icon: "mail" },
  { view: "unified:vip", label: (m) => m.viewVip, icon: "star" },
  { view: "unified:flagged", label: (m) => m.viewFlagged, icon: "flag" },
  { view: "unified:reminders", label: (m) => m.viewReminders, icon: "clock" },
  { view: "unified:scheduled", label: (m) => m.viewScheduled, icon: "clock" },
  { view: "unified:drafts", label: (m) => m.viewDrafts, icon: "mail" },
  { view: "unified:sent", label: (m) => m.viewSent, icon: "send" },
  { view: "unified:junk", label: (m) => m.viewJunk, icon: "shield" },
  { view: "unified:trash", label: (m) => m.viewTrash, icon: "trash" },
  { view: "unified:all", label: (m) => m.viewAll, icon: "archive" },
];

export function formatMailDate(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function mailSelectionTitle(
  selection: MailSelection,
  m: Copy["mail"],
  folders: readonly MailFolder[],
  smartMailboxes: readonly MailSmartMailbox[],
  accounts: readonly MailAccount[] = [],
): string {
  if (selection.kind === "unified") {
    if (selection.view === "unified:inbox" && selection.accountId) {
      const acc = accounts.find((a) => a.id === selection.accountId);
      return acc ? `${m.inboxShort} · ${acc.label}` : m.viewInbox;
    }
    const found = UNIFIED_MAIL_VIEWS.find((row) => row.view === selection.view);
    return found ? found.label(m) : m.viewInbox;
  }
  if (selection.kind === "folder") {
    return folders.find((f) => f.id === selection.folderId)?.name ?? m.title;
  }
  return smartMailboxes.find((b) => b.id === selection.smartMailboxId)?.name ?? m.smartMailboxes;
}

/** Resolve the mark-all-read API scope for the active mailbox selection (null for outbox-only scheduled view). */
export function markAllReadScopeForSelection(selection: MailSelection): MailMarkAllReadScope | null {
  if (selection.kind === "unified") {
    if (selection.view === "unified:scheduled") return null;
    return {
      view: selection.view,
      ...(selection.accountId ? { accountId: selection.accountId } : {}),
      ...(selection.flagColor ? { flagColor: selection.flagColor } : {}),
    };
  }
  if (selection.kind === "folder") {
    return { accountId: selection.accountId, folderId: selection.folderId };
  }
  return { smartMailboxId: selection.smartMailboxId };
}

/** Messages in the active thread belonging to the currently viewed folder/role (so Archive/Trash never touches Sent copies). */
export function folderActionableMessageIds(
  messages: readonly MailMessageDetail[],
  selection: MailSelection,
  fallbackId: string,
): string[] {
  let filtered = messages;
  if (selection.kind === "folder") {
    filtered = messages.filter((x) => x.folder_id === selection.folderId);
  } else if (selection.kind === "unified") {
    if (selection.accountId) filtered = filtered.filter((x) => x.account_id === selection.accountId);
    if (selection.view === "unified:inbox") filtered = filtered.filter((x) => x.folder_role === "inbox");
    else if (selection.view === "unified:junk") filtered = filtered.filter((x) => x.folder_role === "junk");
    else if (selection.view === "unified:trash") filtered = filtered.filter((x) => x.folder_role === "trash");
    else if (selection.view === "unified:sent") filtered = filtered.filter((x) => x.folder_role === "sent");
    else filtered = filtered.filter((x) => x.folder_role !== "sent");
  }
  const ids = filtered.map((x) => x.id);
  return ids.length ? ids : [fallbackId];
}

export function buildReplyDraftInput(
  accountId: string,
  init?: { replyMode?: "new" | "reply" | "reply_all" | "forward"; source?: MailMessageDetail },
): Record<string, unknown> {
  const src = init?.source;
  const mode = init?.replyMode ?? "new";
  const to =
    mode === "reply" || mode === "reply_all"
      ? (src?.reply_to.length ? src.reply_to : src?.from ?? [])
      : [];
  const cc = mode === "reply_all" ? (src?.cc ?? []) : [];
  const subjPrefix = mode === "forward" ? "Fwd: " : mode === "new" ? "" : "Re: ";
  const subject = src ? (src.subject.startsWith(subjPrefix) ? src.subject : `${subjPrefix}${src.subject}`) : "";
  const quoted = src
    ? `\n\n--- ${src.from[0]?.name || src.from[0]?.address || ""} (${new Date(src.date_ms).toLocaleString()}) ---\n${src.text_body}`
    : "";
  return {
    account_id: accountId,
    to,
    cc,
    subject,
    text_body: quoted,
    in_reply_to: src?.message_id ?? null,
    reply_mode: mode,
    source_message_id: src?.id ?? null,
  };
}

export function formatQuoteToChatMarkdown(msg: MailMessageDetail): string {
  const fromLabel = msg.from[0]
    ? `${msg.from[0].name ? `${msg.from[0].name} ` : ""}<${msg.from[0].address}>`
    : "Unknown";
  const excerpt = msg.text_body.trim().slice(0, 1800);
  return [
    `> **Email**: ${msg.subject || "(No subject)"}`,
    `> **From**: ${fromLabel}`,
    `> **Date**: ${new Date(msg.date_ms).toISOString()}`,
    `>`,
    ...excerpt.split("\n").slice(0, 30).map((line) => `> ${line}`),
  ].join("\n");
}

export function nextMorningNineIso(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d.toISOString();
}
