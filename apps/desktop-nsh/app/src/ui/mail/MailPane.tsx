/**
 * Main three-column Mail Workbench Pane (ADR 0125).
 * Aligns with Apple Mail's core layout and workflows:
 * - Left rail: Unified views (Inbox, VIP, 7-color Flags, Reminders, Scheduled, Drafts, Sent, Junk, Trash),
 *   Smart Mailboxes, and collapsible per-account folder trees.
 * - Middle list: Search bar (with structured operators), unread/flagged/attachment filters,
 *   thread rows with VIP/flag/S/MIME/attachment badges, and undo-send banner.
 * - Right reading pane: Thread conversation view with isolated `MailHtmlFrame`, Reply/Reply-All/Forward,
 *   Archive/Trash/Flag/Remind Me/VIP/Quote-to-Chat actions, and S/MIME verification status.
 */
import { colorScheme, computed, effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { MAIL_FLAG_COLORS, type MailFlagColor, type MailMessageDetail } from "@real-bot/protocol";
import {
  clampMailListDrag,
  clampMailSidebarDrag,
  loadMailListWidth,
  loadMailSidebarWidth,
  resolveMailColumns,
  saveMailListWidth,
  saveMailSidebarWidth,
} from "../../m/mail/mail-layout.ts";
import { mailStore } from "../../m/mail/mail-store.svelte.ts";
import { showToast } from "../../m/toast.svelte.ts";
import { copy, runtime } from "../../runtime";
import { Button } from "../Button";
import { EmptyState } from "../EmptyState";
import { GitSplitHandle } from "../git/GitSplitHandle";
import { onGlassCard, SEAM_BORDER, SEAM_LINE, SUNKEN_GLASS } from "../glass";
import { Icon } from "../Icon";
import { MailHtmlFrame } from "./MailHtmlFrame";
import { MailProviderLogo } from "./MailProviderLogo";
import { MailRulesModal } from "./MailRulesModal";
import { MailSettingsModal } from "./MailSettingsModal";

const FLAG_DOT_CLASS: Record<MailFlagColor, string> = {
  red: "bg-[#ef4444]",
  orange: "bg-[#f97316]",
  yellow: "bg-[#eab308]",
  green: "bg-[#22c55e]",
  blue: "bg-[#3b82f6]",
  purple: "bg-[#a855f7]",
  gray: "bg-[#6b7280]",
};

function formatMailDate(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function MailPane(props: {
  onOpenCompose?: (draftId: string) => void;
  onQuoteToChat?: (markdown: string) => void;
  onOpenSettings?: () => void;
}) {
  /** On a glass card (`glass.ts`) this leaves its ground to the card. */
  const glassCard = onGlassCard();
  const seamBorder = () => (glassCard() ? SEAM_BORDER : "border-line");
  const seamLine = () => (glassCard() ? SEAM_LINE : "bg-line");
  const sunken = () => (glassCard() ? SUNKEN_GLASS : "bg-sidebar-bg");

  const m = () => copy().mail;
  const rulesModal = signal<null | "rules" | "smart">(null);
  const settingsOpen = signal(false);
  const flagPickerOpen = signal(false);
  /** In dark mode, message id explicitly switched to original light HTML appearance. */
  const lightBodyMsgId = signal<string | null>(null);

  const openMailSettings = () => {
    settingsOpen.set(true);
  };

  const splitWidth = signal(Number.POSITIVE_INFINITY);
  const sidebarPreferred = signal(loadMailSidebarWidth());
  const listPreferred = signal(loadMailListWidth());
  const columns = computed(() => resolveMailColumns(sidebarPreferred(), listPreferred(), splitWidth()));
  let dragOriginSidebar = 0;
  let dragOriginList = 0;

  effect(() => {
    void mailStore.ensureLoaded(runtime.client);
  });

  async function openNewCompose(init?: {
    replyMode?: "new" | "reply" | "reply_all" | "forward";
    source?: MailMessageDetail;
  }): Promise<void> {
    const api = runtime.client;
    const accounts = mailStore.accounts();
    if (!api || accounts.length === 0) {
      openMailSettings();
      return;
    }
    const src = init?.source;
    const acc = (src ? accounts.find((a) => a.id === src.account_id) : null) ?? accounts[0]!;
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
    const draft = await api.createMailDraft({
      account_id: acc.id,
      to,
      cc,
      subject,
      text_body: quoted,
      in_reply_to: src?.message_id ?? null,
      reply_mode: mode,
      source_message_id: src?.id ?? null,
    });
    props.onOpenCompose?.(draft.id);
  }

  function quoteMessageIntoChat(msg: MailMessageDetail): void {
    const fromLabel = msg.from[0] ? `${msg.from[0].name ? `${msg.from[0].name} ` : ""}<${msg.from[0].address}>` : "Unknown";
    const excerpt = msg.text_body.trim().slice(0, 1800);
    const md = [
      `> **Email**: ${msg.subject || "(No subject)"}`,
      `> **From**: ${fromLabel}`,
      `> **Date**: ${new Date(msg.date_ms).toISOString()}`,
      `>`,
      ...excerpt.split("\n").slice(0, 30).map((line) => `> ${line}`),
    ].join("\n");
    if (props.onQuoteToChat) {
      props.onQuoteToChat(md);
    }
    showToast(m().quotedToast);
  }

  async function addRemindLater(msg: MailMessageDetail, hours = 3): Promise<void> {
    const api = runtime.client;
    if (!api) return;
    const remindAt = new Date(Date.now() + hours * 3_600_000).toISOString();
    await api.createMailReminder({
      account_id: msg.account_id,
      message_id: msg.id,
      thread_id: msg.thread_id,
      subject: msg.subject,
      from_label: msg.from[0]?.name || msg.from[0]?.address || "",
      remind_at: remindAt,
    });
    showToast(`${m().remindMe} (+${hours}h)`);
  }

  const pendingUndo = () => mailStore.outbox().filter((o) => o.state === "undo_wait");
  const troubledOutbox = () =>
    mailStore.outbox().filter((o) => o.state === "failed_retryable" || o.state === "failed_permanent" || o.state === "ambiguous_verify");
  const isLocalDraftsView = () => {
    const sel = mailStore.selection();
    return sel.kind === "unified" && sel.view === "unified:drafts";
  };
  const isLocalScheduledView = () => {
    const sel = mailStore.selection();
    return sel.kind === "unified" && sel.view === "unified:scheduled";
  };
  const localOutboxRows = () => {
    if (isLocalDraftsView()) {
      return mailStore.outbox().filter((o) => o.state === "draft" || o.state === "failed_retryable" || o.state === "failed_permanent" || o.state === "ambiguous_verify");
    }
    if (isLocalScheduledView()) {
      return mailStore.outbox().filter((o) => o.state === "scheduled" || o.state === "undo_wait");
    }
    return [];
  };
  const latestActiveMessage = () => {
    const list = mailStore.activeMessages();
    return list.length ? list[list.length - 1]! : null;
  };
  /** Messages in the active thread that belong to the currently viewed folder/role (so Archive/Trash never touches Sent copies). */
  const folderActionableMessageIds = (fallbackId: string): string[] => {
    const msgs = mailStore.activeMessages();
    const sel = mailStore.selection();
    let filtered = msgs;
    if (sel.kind === "folder") {
      filtered = msgs.filter((x) => x.folder_id === sel.folderId);
    } else if (sel.kind === "unified") {
      if (sel.view === "unified:inbox") filtered = msgs.filter((x) => x.folder_role === "inbox");
      else if (sel.view === "unified:junk") filtered = msgs.filter((x) => x.folder_role === "junk");
      else if (sel.view === "unified:trash") filtered = msgs.filter((x) => x.folder_role === "trash");
      else if (sel.view === "unified:sent") filtered = msgs.filter((x) => x.folder_role === "sent");
      else filtered = msgs.filter((x) => x.folder_role !== "sent");
    }
    const ids = filtered.map((x) => x.id);
    return ids.length ? ids : [fallbackId];
  };

  const unifiedRows: Array<{ view: string; label: () => string; icon: "mail" | "star" | "flag" | "clock" | "send" | "archive" | "trash" | "shield" }> = [
    { view: "unified:inbox", label: () => m().viewInbox, icon: "mail" },
    { view: "unified:vip", label: () => m().viewVip, icon: "star" },
    { view: "unified:flagged", label: () => m().viewFlagged, icon: "flag" },
    { view: "unified:reminders", label: () => m().viewReminders, icon: "clock" },
    { view: "unified:scheduled", label: () => m().viewScheduled, icon: "clock" },
    { view: "unified:drafts", label: () => m().viewDrafts, icon: "mail" },
    { view: "unified:sent", label: () => m().viewSent, icon: "send" },
    { view: "unified:junk", label: () => m().viewJunk, icon: "shield" },
    { view: "unified:trash", label: () => m().viewTrash, icon: "trash" },
    { view: "unified:all", label: () => m().viewAll, icon: "archive" },
  ];

  return (
    <View testID="mail-pane" class={`flex-1 min-h-0 flex-col ${glassCard() ? "" : "bg-pane"}`}>
      {/* Top toolbar */}
      <View class={`flex-row items-center justify-between gap-2 px-3 py-2 border-b ${seamBorder()}`}>
        <View class="flex-row items-center gap-2">
          <Button testID="mail-compose-btn" size="sm" variant="primary" onPress={() => void openNewCompose()}>
            {m().newMail}
          </Button>
          <Button
            testID="mail-sync-btn"
            size="sm"
            variant="secondary"
            disabled={mailStore.syncing()}
            onPress={() => void mailStore.syncAll(runtime.client)}
          >
            {mailStore.syncing() ? m().syncing : m().syncNow}
          </Button>
          <Button testID="mail-rules-btn" size="sm" variant="ghost" onPress={() => rulesModal.set("rules")}>
            {m().rulesTitle}
          </Button>
          <Button testID="mail-smartbox-btn" size="sm" variant="ghost" onPress={() => rulesModal.set("smart")}>
            {m().smartBoxTitle}
          </Button>
        </View>
        <View class="flex-row items-center gap-2 flex-1 max-w-[420px]">
          <Input
            testID="mail-search-input"
            value={mailStore.searchQuery()}
            onChange={(e) => {
              mailStore.searchQuery.set(e.value);
              void mailStore.refreshThreads(runtime.client);
            }}
            placeholder={m().searchPlaceholder}
            class={`flex-1 h-7 px-2.5 text-[12px] ${sunken()} border ${seamBorder()} rounded-(--radius-control-sm) text-ink`}
          />
          <Button
            testID="mail-settings-btn"
            size="sm"
            variant="ghost"
            icon="settings"
            onPress={openMailSettings}
          >
            {m().mailSettingsButton}
          </Button>
        </View>
      </View>

      {/* Undo-send banner */}
      <If when={pendingUndo().length > 0}>
        <Each of={pendingUndo()} key={(item) => item.id}>
          {(item) => (
            <View testID="mail-undo-banner" class={`flex-row items-center justify-between px-4 py-2 bg-accent-tint border-b ${seamBorder()}`}>
              <Text class="text-[12px] font-medium text-brand">
                {m().undoSendBanner}: {item().subject || "(No subject)"}
              </Text>
              <Button
                testID="mail-undo-send-btn"
                size="sm"
                variant="secondary"
                onPress={() => void runtime.client?.undoMailSend(item().id)}
              >
                {m().undoSend}
              </Button>
            </View>
          )}
        </Each>
      </If>

      {/* Failed / Ambiguous send alert banner */}
      <If when={troubledOutbox().length > 0}>
        <Each of={troubledOutbox()} key={(item) => item.id}>
          {(item) => (
            <View testID={`mail-outbox-alert-${item().id}`} class="flex-row items-center justify-between gap-2 px-4 py-2 bg-warn-bg border-b border-warn-line">
              <Text class="text-[12px] font-medium text-warn-text min-w-0 shrink line-clamp-1">
                [{item().state}] {item().subject || "(No subject)"} — {item().last_error ?? ""}
              </Text>
              <View class="flex-row items-center gap-1.5 shrink-0">
                <If when={item().state !== "ambiguous_verify"}>
                  <Button size="sm" variant="ghost" onPress={() => props.onOpenCompose?.(item().id)}>
                    {m().composeTitle}
                  </Button>
                </If>
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() => void runtime.client?.retryMailOutbox(item().id)}
                >
                  {m().send}
                </Button>
              </View>
            </View>
          )}
        </Each>
      </If>

      {/* Empty state if no accounts configured */}
      <If
        when={mailStore.accounts().length > 0}
        else={
          <View class="flex-1 items-center justify-center p-8">
            <EmptyState
              badge={<Icon name="mail" size={16} class="tint-brand" />}
              title={m().emptyAccountsTitle}
              hint={m().emptyAccountsDesc}
            >
              <Button testID="mail-empty-open-settings" variant="primary" onPress={openMailSettings}>
                {m().openSettings}
              </Button>
            </EmptyState>
          </View>
        }
      >
        {/* Main 3-column split */}
        <View
          class="flex-1 min-h-0 flex-row"
          onLayout={(e) => splitWidth.set(e.bounds.size.width || Number.POSITIVE_INFINITY)}
        >
          {/* Column 1: Mailboxes & Smart Mailboxes */}
          <Scroll
            testID="mail-sidebar"
            class={`shrink-0 px-2 py-2 ${sunken()}`}
            style={{ width: columns().sidebar }}
          >
            <View class="flex-col gap-0.5">
              <Text class="px-2 py-1 text-[11px] font-semibold text-ink-muted uppercase">{m().viewUnified}</Text>
              {unifiedRows.map((row) => {
                const active = () =>
                  mailStore.selection().kind === "unified" &&
                  (mailStore.selection() as { kind: "unified"; view: string }).view === row.view;
                return (
                  <View
                    role="button"
                    testID={`mail-nav-${row.view}`}
                    onPress={() => void mailStore.select(runtime.client, { kind: "unified", view: row.view })}
                    class={`cursor-pointer flex-row items-center gap-2 px-2.5 py-1.5 rounded-(--radius-control-sm) ${
                      active() ? "bg-accent-tint" : "hover:bg-row-hover"
                    }`}
                  >
                    <Icon name={row.icon} size={16} class={active() ? "tint-brand" : "tint-ink-secondary"} />
                    <Text class={`text-[13px] min-w-0 shrink line-clamp-1 ${active() ? "font-semibold text-brand" : "text-ink"}`}>
                      {row.label()}
                    </Text>
                  </View>
                );
              })}

              {/* Smart Mailboxes */}
              <If when={mailStore.smartMailboxes().length > 0}>
                <Text class="px-2 pt-3 pb-1 text-[11px] font-semibold text-ink-muted uppercase">{m().smartMailboxes}</Text>
                <Each of={mailStore.smartMailboxes()} key={(b) => b.id}>
                  {(box) => {
                    const active = () =>
                      mailStore.selection().kind === "smart" &&
                      (mailStore.selection() as { kind: "smart"; smartMailboxId: string }).smartMailboxId === box().id;
                    return (
                      <View
                        role="button"
                        onPress={() => void mailStore.select(runtime.client, { kind: "smart", smartMailboxId: box().id })}
                        class={`cursor-pointer flex-row items-center gap-2 px-2.5 py-1.5 rounded-(--radius-control-sm) ${
                          active() ? "bg-accent-tint" : "hover:bg-row-hover"
                        }`}
                      >
                        <Icon name="filter" size={16} class={active() ? "tint-brand" : "tint-ink-secondary"} />
                        <Text class={`text-[13px] min-w-0 shrink line-clamp-1 ${active() ? "font-semibold text-brand" : "text-ink"}`}>
                          {box().name}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </If>

              {/* Accounts & Folders */}
              <Text class="px-2 pt-3 pb-1 text-[11px] font-semibold text-ink-muted uppercase">{m().accountsSection}</Text>
              <Each of={mailStore.accounts()} key={(a) => a.id}>
                {(acc) => {
                  const accFolders = () => mailStore.folders().filter((f) => f.account_id === acc().id);
                  return (
                    <View class="flex-col gap-0.5 mb-2">
                      <View class="flex-row items-center justify-between gap-2 px-2 py-1">
                        <View class="flex-row items-center gap-1.5 min-w-0 shrink">
                          <MailProviderLogo preset={acc().provider_preset} size={16} />
                          <Text class="text-[12px] font-semibold text-ink-secondary min-w-0 shrink line-clamp-1">{acc().label}</Text>
                        </View>
                        <If when={acc().status === "auth_required" || acc().status === "error"}>
                          <View class="w-2 h-2 rounded-full bg-danger shrink-0" />
                        </If>
                      </View>
                      <Each of={accFolders()} key={(f) => f.id}>
                        {(folder) => {
                          const active = () =>
                            mailStore.selection().kind === "folder" &&
                            (mailStore.selection() as { kind: "folder"; folderId: string }).folderId === folder().id;
                          return (
                            <View
                              role="button"
                              onPress={() =>
                                void mailStore.select(runtime.client, {
                                  kind: "folder",
                                  accountId: acc().id,
                                  folderId: folder().id,
                                })
                              }
                              class={`cursor-pointer flex-row items-center justify-between gap-2 pl-4 pr-2 py-1 rounded-(--radius-control-sm) ${
                                active() ? "bg-accent-tint" : "hover:bg-row-hover"
                              }`}
                            >
                              <Text class={`text-[12px] min-w-0 shrink line-clamp-1 ${active() ? "font-semibold text-brand" : "text-ink"}`}>
                                {folder().name}
                              </Text>
                              <If when={folder().unread_count > 0}>
                                <Text class="text-[11px] font-semibold text-brand">{String(folder().unread_count)}</Text>
                              </If>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  );
                }}
              </Each>
            </View>
          </Scroll>

          <GitSplitHandle
            axis="vertical"
            testID="mail-sidebar-split"
            label={m().resizeSidebar}
            lineClass={seamLine()}
            onDragStart={() => {
              dragOriginSidebar = columns().sidebar;
            }}
            onDragDelta={(dx) => {
              sidebarPreferred.set(clampMailSidebarDrag(dragOriginSidebar + dx, columns().list, splitWidth()));
            }}
            onDragEnd={() => saveMailSidebarWidth(sidebarPreferred())}
          />

          {/* Column 2: Thread List */}
          <View
            testID="mail-thread-list"
            class="shrink-0 flex-col min-h-0"
            style={{ width: columns().list }}
          >
            <View class={`flex-row items-center gap-1.5 px-2.5 py-1.5 border-b ${seamBorder()}`}>
              <Button
                size="sm"
                variant={mailStore.filterUnread() ? "primary" : "ghost"}
                onPress={() => {
                  mailStore.filterUnread.set(!mailStore.filterUnread());
                  void mailStore.refreshThreads(runtime.client);
                }}
              >
                {m().markUnread}
              </Button>
              <Button
                size="sm"
                variant={mailStore.filterFlagged() ? "primary" : "ghost"}
                onPress={() => {
                  mailStore.filterFlagged.set(!mailStore.filterFlagged());
                  void mailStore.refreshThreads(runtime.client);
                }}
              >
                {m().flag}
              </Button>
            </View>

            <Scroll class="flex-1 min-h-0">
              {/* Local Outbox rows for Drafts & Scheduled views */}
              <If when={localOutboxRows().length > 0}>
                <Each of={localOutboxRows()} key={(o) => o.id}>
                  {(item) => (
                    <View
                      role="button"
                      testID={`mail-outbox-row-${item().id}`}
                      onPress={() => {
                        if (item().state === "draft" || item().state === "failed_permanent" || item().state === "failed_retryable") {
                          props.onOpenCompose?.(item().id);
                        }
                      }}
                      class={`cursor-pointer flex-col gap-1 px-3 py-2.5 border-b ${seamBorder()} hover:bg-row-hover`}
                    >
                      <View class="flex-row items-center justify-between gap-2">
                        <Text class="text-[12px] font-semibold text-brand">[{item().state}]</Text>
                        <Text class="text-[11px] text-ink-muted">
                          {item().scheduled_at ? new Date(item().scheduled_at!).toLocaleString() : new Date(item().updated_at).toLocaleTimeString()}
                        </Text>
                      </View>
                      <Text class="text-[13px] font-medium text-ink line-clamp-1">{item().subject || "(No subject)"}</Text>
                      <Text class="text-[12px] text-ink-muted line-clamp-1">
                        {m().to}: {item().to.map((a) => a.address).join(", ") || "—"}
                      </Text>
                      <If when={item().last_error}>
                        {(err) => <Text class="text-[11px] text-danger-text line-clamp-1">{err()}</Text>}
                      </If>
                      <View class="flex-row items-center gap-1.5 pt-0.5">
                        <If when={item().state === "scheduled" || item().state === "undo_wait"}>
                          <Button size="sm" variant="secondary" onPress={() => void runtime.client?.undoMailSend(item().id)}>
                            {m().undoSend}
                          </Button>
                        </If>
                        <If when={item().state === "failed_retryable" || item().state === "failed_permanent" || item().state === "ambiguous_verify"}>
                          <Button size="sm" variant="secondary" onPress={() => void runtime.client?.retryMailOutbox(item().id)}>
                            {m().send}
                          </Button>
                        </If>
                        <If when={item().state === "draft" || item().state === "failed_permanent"}>
                          <Button size="sm" variant="ghost" onPress={() => void runtime.client?.deleteMailDraft(item().id)}>
                            {m().delete}
                          </Button>
                        </If>
                      </View>
                    </View>
                  )}
                </Each>
              </If>
              <If
                when={mailStore.threads().length > 0}
                else={
                  <If when={localOutboxRows().length === 0}>
                    <View class="p-6 items-center">
                      <Text class="text-[13px] text-ink-muted">{m().emptyList}</Text>
                    </View>
                  </If>
                }
              >
                <Each of={mailStore.threads()} key={(t) => t.thread_id}>
                  {(thread) => {
                    const selected = () => mailStore.activeThreadId() === thread().thread_id;
                    const sender = () => thread().participants[0]?.name || thread().participants[0]?.address || "Unknown";
                    return (
                      <View
                        role="button"
                        testID={`mail-thread-row-${thread().thread_id}`}
                        onPress={() => void mailStore.openThread(runtime.client, thread().thread_id)}
                        class={`cursor-pointer flex-col gap-0.5 px-3 py-2.5 border-b ${seamBorder()} ${
                          selected() ? "bg-accent-tint" : "hover:bg-row-hover"
                        }`}
                      >
                        <View class="flex-row items-center justify-between gap-2">
                          <View class="flex-row items-center gap-1.5 min-w-0 shrink">
                            <If when={thread().unread_count > 0}>
                              <View class="w-2 h-2 rounded-full bg-brand shrink-0" />
                            </If>
                            <If when={thread().is_vip}>
                              <Icon name="star" size={12} class="tint-warn-text shrink-0" />
                            </If>
                            <Text class={`text-[13px] min-w-0 shrink line-clamp-1 ${thread().unread_count > 0 ? "font-semibold text-ink" : "font-medium text-ink"}`}>
                              {sender()}
                            </Text>
                          </View>
                          <View class="flex-row items-center gap-1.5 shrink-0">
                            <If when={thread().flag_color}>
                              {(c) => <View class={`w-2 h-2 rounded-full ${FLAG_DOT_CLASS[c()]}`} />}
                            </If>
                            <Text class="text-[11px] text-ink-muted">{formatMailDate(thread().latest_date_ms)}</Text>
                          </View>
                        </View>
                        <Text class="text-[12px] font-medium text-ink line-clamp-1">{thread().subject || "(No subject)"}</Text>
                        <Text class="text-[12px] text-ink-muted line-clamp-2">{thread().snippet}</Text>
                      </View>
                    );
                  }}
                </Each>
              </If>
            </Scroll>
          </View>

          <GitSplitHandle
            axis="vertical"
            testID="mail-list-split"
            label={m().resizeList}
            lineClass={seamLine()}
            onDragStart={() => {
              dragOriginList = columns().list;
            }}
            onDragDelta={(dx) => {
              listPreferred.set(clampMailListDrag(dragOriginList + dx, columns().sidebar, splitWidth()));
            }}
            onDragEnd={() => saveMailListWidth(listPreferred())}
          />

          {/* Column 3: Thread Detail Reader */}
          <View testID="mail-reader" class="flex-1 min-w-0 min-h-0 flex-col">
            <If
              when={latestActiveMessage()}
              else={
                <View class="flex-1 items-center justify-center p-8">
                  <Text class="text-[13px] text-ink-muted">{m().selectThread}</Text>
                </View>
              }
            >
              {(msg) => {
                const threadMsgIds = () => mailStore.activeMessages().map((x) => x.id);
                const senderEmail = () => msg().from[0]?.address ?? "";
                const isVip = () => mailStore.vips().some((v) => v.email.toLowerCase() === senderEmail().toLowerCase());
                return (
                  <View class="flex-1 min-h-0 flex-col">
                    {/* Reader Action Bar */}
                    <View class={`shrink-0 flex-row flex-wrap items-center gap-1.5 px-4 py-2 border-b ${seamBorder()}`}>
                      <Button size="sm" variant="secondary" onPress={() => void openNewCompose({ replyMode: "reply", source: msg() })}>
                        {m().reply}
                      </Button>
                      <Button size="sm" variant="ghost" onPress={() => void openNewCompose({ replyMode: "reply_all", source: msg() })}>
                        {m().replyAll}
                      </Button>
                      <Button size="sm" variant="ghost" onPress={() => void openNewCompose({ replyMode: "forward", source: msg() })}>
                        {m().forward}
                      </Button>
                      <Button size="sm" variant="ghost" onPress={() => void mailStore.batchOp(runtime.client, folderActionableMessageIds(msg().id), { op: "archive" })}>
                        {m().archive}
                      </Button>
                      <Button size="sm" variant="ghost" onPress={() => void mailStore.batchOp(runtime.client, folderActionableMessageIds(msg().id), { op: "move_trash" })}>
                        {m().trash}
                      </Button>
                      <Button size="sm" variant="ghost" onPress={() => flagPickerOpen.set(!flagPickerOpen())}>
                        {m().flag}
                      </Button>
                      <Button size="sm" variant="ghost" onPress={() => void addRemindLater(msg(), 3)}>
                        {m().remindMe}
                      </Button>
                      <If when={senderEmail()}>
                        <Button
                          size="sm"
                          variant="ghost"
                          onPress={() => {
                            if (isVip()) void runtime.client?.deleteMailVip(senderEmail());
                            else void runtime.client?.addMailVip(senderEmail(), msg().from[0]?.name ?? "");
                          }}
                        >
                          {isVip() ? m().removeVip : m().addVip}
                        </Button>
                      </If>
                      <Button
                        testID="mail-quote-to-chat-btn"
                        size="sm"
                        variant="secondary"
                        onPress={() => quoteMessageIntoChat(msg())}
                      >
                        {m().quoteToChat}
                      </Button>
                      <If when={colorScheme() === "dark" && Boolean(msg().html_body)}>
                        <Button
                          testID="mail-toggle-body-theme"
                          size="sm"
                          variant="ghost"
                          icon={lightBodyMsgId() === msg().id ? "moon" : "sun"}
                          onPress={() =>
                            lightBodyMsgId.set(lightBodyMsgId() === msg().id ? null : msg().id)
                          }
                        >
                          {lightBodyMsgId() === msg().id ? m().viewInDark : m().viewInLight}
                        </Button>
                      </If>
                    </View>

                    {/* 7-Color Apple Mail Flag Picker */}
                    <If when={flagPickerOpen()}>
                      <View class={`shrink-0 flex-row items-center gap-2 px-4 py-1.5 ${sunken()} border-b ${seamBorder()}`}>
                        {MAIL_FLAG_COLORS.map((color) => (
                          <View
                            role="button"
                            onPress={() => {
                              flagPickerOpen.set(false);
                              void mailStore.batchOp(runtime.client, threadMsgIds(), { op: "set_flag", color });
                            }}
                            class="cursor-pointer flex-row items-center gap-1 px-2 py-0.5 rounded-full hover:bg-row-hover"
                          >
                            <View class={`w-2.5 h-2.5 rounded-full ${FLAG_DOT_CLASS[color]}`} />
                            <Text class="text-[11px] text-ink">{m().flagColors[color]}</Text>
                          </View>
                        ))}
                        <Button
                          size="sm"
                          variant="ghost"
                          onPress={() => {
                            flagPickerOpen.set(false);
                            void mailStore.batchOp(runtime.client, threadMsgIds(), { op: "clear_flag" });
                          }}
                        >
                          {m().clearFlag}
                        </Button>
                      </View>
                    </If>

                    {/* Subject & S/MIME Header */}
                    <View class={`shrink-0 px-4 py-3 border-b ${seamBorder()} flex-col gap-1`}>
                      <View class="flex-row items-center justify-between gap-2">
                        <Text class="text-[16px] font-semibold text-ink">{msg().subject || "(No subject)"}</Text>
                        <If when={msg().smime_state !== "none"}>
                          <View class={`flex-row items-center gap-1 px-2 py-0.5 rounded-full ${sunken()} border ${seamBorder()}`}>
                            <Icon
                              name={msg().smime_state === "signed_valid" || msg().smime_state === "signed_and_encrypted" ? "shield-check" : "lock"}
                              size={12}
                              class="tint-brand"
                            />
                            <Text class="text-[11px] text-ink-secondary">{msg().smime_state}</Text>
                          </View>
                        </If>
                      </View>
                      <Text class="text-[12px] text-ink-secondary">
                        {m().from}: {msg().from.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(", ")}
                      </Text>
                      <Text class="text-[12px] text-ink-muted">
                        {m().to}: {msg().to.map((a) => a.address).join(", ")} · {new Date(msg().date_ms).toLocaleString()}
                      </Text>
                    </View>

                    {/* Isolated HTML / Plain Body */}
                    <MailHtmlFrame
                      message={msg()}
                      forceLight={lightBodyMsgId() === msg().id}
                      onLoadRemoteImages={async () => {
                        const res = await runtime.client?.mailLoadRemoteImages(msg().id);
                        if (res?.html) {
                          mailStore.activeMessages.set(
                            mailStore.activeMessages().map((item) =>
                              item.id === msg().id ? { ...item, html_body: res.html, remote_images_allowed: true } : item,
                            ),
                          );
                        }
                      }}
                      onTrustSender={(email) => {
                        void runtime.client?.addMailTrustedImageSender(email).then(async () => {
                          const res = await runtime.client?.mailLoadRemoteImages(msg().id);
                          if (res?.html) {
                            mailStore.activeMessages.set(
                              mailStore.activeMessages().map((item) =>
                                item.id === msg().id ? { ...item, html_body: res.html, remote_images_allowed: true } : item,
                              ),
                            );
                          }
                        });
                      }}
                    />
                  </View>
                );
              }}
            </If>
          </View>
        </View>
      </If>

      <MailRulesModal
        open={rulesModal() !== null}
        mode={rulesModal() ?? "rules"}
        onClose={() => rulesModal.set(null)}
      />
      <MailSettingsModal
        open={settingsOpen()}
        onClose={() => settingsOpen.set(false)}
      />
    </View>
  );
}
