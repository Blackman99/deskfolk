/**
 * Touch-first, full-featured mobile Mail experience for phones and narrow windows (ADR 0125).
 * Uses `holdLevels` + `stepIn` so browser/system Back steps cleanly:
 *   Compose (if open) -> Thread Reader (if open) -> Thread List -> exit Mail.
 */
import { cleanup, Clipboard, colorScheme, effect, safeArea, Scroll, signal, Text, untracked, View } from "nsh";
import { Input } from "nsh/base";
import { MAIL_FLAG_COLORS, type MailFlagColor, type MailMessageDetail } from "@real-bot/protocol";
import { mailStore } from "../../m/mail/mail-store.svelte.ts";
import { saveFile } from "../../m/save-file.ts";
import { showToast } from "../../m/toast.svelte.ts";
import { holdLevels } from "../../platform/page-levels";
import { stepIn } from "../../platform/page-route";
import { copy, runtime } from "../../runtime";
import { BottomSheet, SheetItem, SheetSeparator } from "../BottomSheet";
import { Button } from "../Button";
import { EmptyState } from "../EmptyState";
import { Icon } from "../Icon";
import { IconButton } from "../IconButton";
import { MailAttachmentsBar } from "./MailAttachmentsBar";
import { MailComposePane } from "./MailComposePane";
import { MailHtmlFrame } from "./MailHtmlFrame";
import { MailMailboxPickerSheet } from "./MailMailboxPickerSheet";
import { MailRulesModal } from "./MailRulesModal";
import { MailSettingsModal } from "./MailSettingsModal";
import {
  buildReplyDraftInput,
  FLAG_DOT_CLASS,
  folderActionableMessageIds,
  formatMailDate,
  formatQuoteToChatMarkdown,
  mailSelectionTitle,
  markAllReadScopeForSelection,
  nextMorningNineIso,
} from "./mail-helpers";

export function MailMobilePage(props: {
  threadId?: string | null;
  onSelectThread?: (threadId: string | null) => void;
  onClose?: () => void;
  onOpenCompose?: (draftId: string) => void;
  onCloseCompose?: () => void;
  composeDraftId?: string | null;
  onQuoteToChat?: (markdown: string) => void;
}) {
  const m = () => copy().mail;
  const mailboxSheetOpen = signal(false);
  const rulesModal = signal<null | "rules" | "smart">(null);
  const settingsOpen = signal(false);
  const readerActionsOpen = signal(false);
  const flagSheetOpen = signal(false);
  const remindSheetOpen = signal(false);
  const lightBodyMsgId = signal<string | null>(null);
  const plainBodyMsgId = signal<string | null>(null);
  const selectedMsgId = signal<string | null>(null);
  const fetchingBody = signal(false);
  const readerOpen = signal(Boolean(props.onSelectThread ? props.threadId : mailStore.activeThreadId()));

  // Keep readerOpen synced when an external trigger (URL deep-link, Back, or notification tap) opens or closes a thread.
  effect(() => {
    const tid = props.onSelectThread ? (props.threadId ?? null) : mailStore.activeThreadId();
    untracked(() => readerOpen.set(Boolean(tid)));
  });

  effect(() => {
    void mailStore.ensureLoaded(runtime.client);
  });

  // Reset per-thread message pick when switching threads.
  effect(() => {
    const msgs = mailStore.activeMessages();
    untracked(() => {
      const cur = selectedMsgId();
      if (!msgs.length) selectedMsgId.set(null);
      else if (!cur || !msgs.some((item) => item.id === cur)) {
        selectedMsgId.set(msgs[msgs.length - 1]!.id);
      }
    });
  });

  const composeId = () => props.composeDraftId ?? runtime.mailComposeDraftId;

  function stepInto(apply: () => void): void {
    if (runtime.hosted) stepIn(apply);
    else apply();
  }

  function stepOut(): void {
    if (composeId()) {
      if (props.onCloseCompose) props.onCloseCompose();
      else runtime.closeMailCompose();
      return;
    }
    if (readerOpen()) {
      readerOpen.set(false);
      mailStore.activeThreadId.set(null);
      mailStore.activeMessages.set([]);
    }
  }

  cleanup(
    holdLevels({
      name: "mail-mobile",
      // When `onSelectThread` is provided (page host), the open thread is carried in the URL
      // (`?o=mail&k=<threadId>`) rather than as a `#l1` fragment level; only Compose uses a level.
      depth: () => (props.onSelectThread ? 0 : readerOpen() ? 1 : 0) + (composeId() ? 1 : 0),
      inModal: false,
      stepOut,
    }),
  );

  function openComposeDraft(draftId: string): void {
    stepInto(() => {
      if (props.onOpenCompose) props.onOpenCompose(draftId);
      else runtime.openMailCompose(draftId);
    });
  }

  async function startCompose(init?: {
    replyMode?: "new" | "reply" | "reply_all" | "forward";
    source?: MailMessageDetail;
  }): Promise<void> {
    const api = runtime.client;
    const accounts = mailStore.accounts();
    if (!api || accounts.length === 0) {
      settingsOpen.set(true);
      return;
    }
    const src = init?.source;
    const acc = (src ? accounts.find((a) => a.id === src.account_id) : null) ?? accounts[0]!;
    const draft = await api.createMailDraft(buildReplyDraftInput(acc.id, init));
    openComposeDraft(draft.id);
  }

  function openThread(threadId: string): void {
    if (props.onSelectThread) {
      props.onSelectThread(threadId);
      readerOpen.set(true);
      return;
    }
    stepInto(() => {
      readerOpen.set(true);
      void mailStore.openThread(runtime.client, threadId).catch(() => undefined);
    });
  }

  function closeReader(): void {
    if (props.onSelectThread) props.onSelectThread(null);
    readerOpen.set(false);
    mailStore.activeThreadId.set(null);
    mailStore.activeMessages.set([]);
  }

  function quoteMessageIntoChat(msg: MailMessageDetail): void {
    const md = formatQuoteToChatMarkdown(msg);
    if (props.onQuoteToChat) {
      props.onQuoteToChat(md);
    } else if (runtime.selectedId) {
      const cur = runtime.draft;
      runtime.draft = cur ? `${cur}\n\n${md}` : md;
      showToast(m().quotedToast);
      props.onClose?.();
    } else {
      void Clipboard.writeText(md).catch(() => undefined);
      showToast(m().quotedCopiedToast);
    }
  }

  async function addRemind(msg: MailMessageDetail, remindAtIso: string, label: string): Promise<void> {
    const api = runtime.client;
    if (!api) return;
    await api.createMailReminder({
      account_id: msg.account_id,
      message_id: msg.id,
      thread_id: msg.thread_id,
      subject: msg.subject,
      from_label: msg.from[0]?.name || msg.from[0]?.address || "",
      remind_at: remindAtIso,
    });
    showToast(label);
  }

  async function fetchFullBody(msg: MailMessageDetail): Promise<void> {
    const api = runtime.client;
    if (!api || fetchingBody()) return;
    fetchingBody.set(true);
    try {
      const full = await api.mailFetchMessageBody(msg.id);
      mailStore.activeMessages.set(mailStore.activeMessages().map((x) => (x.id === msg.id ? full : x)));
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { tone: "error" });
    } finally {
      fetchingBody.set(false);
    }
  }

  async function exportMessageEml(msg: MailMessageDetail): Promise<void> {
    const api = runtime.client;
    if (!api) return;
    try {
      const blob = await api.exportMailMessageBlob(msg.id);
      const safeName = (msg.subject || msg.id).replace(/[/\\:*?"<>|]+/g, "_").slice(0, 80);
      await saveFile(blob, `${safeName}.eml`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : m().downloadFailed, { tone: "error" });
    }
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
  const currentTitle = () =>
    mailSelectionTitle(mailStore.selection(), m(), mailStore.folders(), mailStore.smartMailboxes(), mailStore.accounts());
  const currentMarkAllScope = () => markAllReadScopeForSelection(mailStore.selection());

  async function markCurrentViewAllRead(): Promise<void> {
    const scope = currentMarkAllScope();
    if (!scope) return;
    try {
      const res = await mailStore.markAllRead(runtime.client, scope);
      showToast(res.count > 0 ? m().markedAllReadToast(res.count) : m().noUnreadToMarkToast);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { tone: "error" });
    }
  }
  const activeMessage = (): MailMessageDetail | null => {
    const list = mailStore.activeMessages();
    if (!list.length) return null;
    const picked = selectedMsgId();
    return (picked ? list.find((x) => x.id === picked) : null) ?? list[list.length - 1]!;
  };

  return (
    <View testID="mail-mobile-page" class="flex-1 min-h-0 flex-col bg-pane">
      <If
        when={composeId()}
        else={
          <If
            when={readerOpen()}
            else={
              /* Level 0: Mailbox Thread List */
              <View testID="mail-mobile-list" class="flex-1 min-h-0 flex-col">
                {/* Header */}
                <View
                  class="flex-row items-center justify-between gap-1 px-2 border-b border-line bg-pane shrink-0"
                  style={{ paddingTop: safeArea().top, height: 52 + safeArea().top }}
                >
                  <View class="flex-row items-center gap-0.5 min-w-0 shrink">
                    <IconButton
                      testID="mail-page-back"
                      icon="chevron-left"
                      size="lg"
                      label={copy().common.back}
                      onPress={() => props.onClose?.()}
                    />
                    <View
                      role="button"
                      testID="mail-mailbox-picker-btn"
                      accessibilityLabel={m().mailboxes}
                      onPress={() => mailboxSheetOpen.set(true)}
                      class="cursor-pointer select-none flex-row items-center gap-1 px-2 h-10 rounded-(--radius-control-sm) active:bg-row-hover min-w-0 shrink"
                    >
                      <Text class="text-[16px] font-semibold text-ink min-w-0 shrink line-clamp-1">{currentTitle()}</Text>
                      <Icon name="chevron-down" size={16} class="tint-ink-muted shrink-0" />
                    </View>
                  </View>
                  <View class="flex-row items-center gap-0.5 shrink-0">
                    <IconButton
                      testID="mail-sync-btn"
                      icon={mailStore.syncing() ? "spinner" : "refresh"}
                      size="lg"
                      label={mailStore.syncing() ? m().syncing : m().syncNow}
                      disabled={mailStore.syncing()}
                      onPress={() => void mailStore.syncAll(runtime.client)}
                    />
                    <IconButton
                      testID="mail-compose-btn"
                      icon="edit"
                      size="lg"
                      label={m().newMail}
                      onPress={() => void startCompose()}
                    />
                    <IconButton
                      testID="mail-settings-btn"
                      icon="settings"
                      size="lg"
                      label={m().mailSettingsTitle}
                      onPress={() => settingsOpen.set(true)}
                    />
                  </View>
                </View>

                {/* Undo-send banner */}
                <If when={pendingUndo().length > 0}>
                  <Each of={pendingUndo()} key={(item) => item.id}>
                    {(item) => (
                      <View testID="mail-undo-banner" class="flex-row items-center justify-between gap-2 px-3 py-2 bg-accent-tint border-b border-line">
                        <Text class="text-[12px] font-medium text-brand min-w-0 shrink line-clamp-1">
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

                {/* Failed / Ambiguous outbox alerts */}
                <If when={troubledOutbox().length > 0}>
                  <Each of={troubledOutbox()} key={(item) => item.id}>
                    {(item) => (
                      <View testID={`mail-outbox-alert-${item().id}`} class="flex-row items-center justify-between gap-2 px-3 py-2 bg-warn-bg border-b border-warn-line">
                        <Text class="text-[12px] font-medium text-warn-text min-w-0 shrink line-clamp-1">
                          [{item().state}] {item().subject || "(No subject)"}
                        </Text>
                        <View class="flex-row items-center gap-1.5 shrink-0">
                          <If when={item().state !== "ambiguous_verify"}>
                            <Button size="sm" variant="ghost" onPress={() => openComposeDraft(item().id)}>
                              {m().composeTitle}
                            </Button>
                          </If>
                          <Button size="sm" variant="secondary" onPress={() => void runtime.client?.retryMailOutbox(item().id)}>
                            {m().send}
                          </Button>
                        </View>
                      </View>
                    )}
                  </Each>
                </If>

                <If
                  when={mailStore.accounts().length > 0}
                  else={
                    <View class="flex-1 items-center justify-center p-6">
                      <EmptyState
                        badge={<Icon name="mail" size={16} class="tint-brand" />}
                        title={m().emptyAccountsTitle}
                        hint={m().emptyAccountsDesc}
                      >
                        <Button testID="mail-empty-open-settings" variant="primary" onPress={() => settingsOpen.set(true)}>
                          {m().openSettings}
                        </Button>
                      </EmptyState>
                    </View>
                  }
                >
                  {/* Search & Filter strip */}
                  <View class="shrink-0 flex-col gap-2 px-3 py-2 border-b border-line bg-sidebar-bg">
                    <View class="flex-row items-center gap-1.5">
                      <Input
                        testID="mail-search-input"
                        value={mailStore.searchQuery()}
                        onChange={(e) => {
                          mailStore.searchQuery.set(e.value);
                          void mailStore.refreshThreads(runtime.client);
                        }}
                        placeholder={m().searchPlaceholder}
                        class="flex-1 h-9 px-3 text-[13px] bg-pane border border-line rounded-(--radius-control-sm) text-ink"
                      />
                      <If when={mailStore.searchQuery().trim().length > 0}>
                        <Button
                          testID="mail-search-clear"
                          size="sm"
                          variant="ghost"
                          onPress={() => {
                            mailStore.searchQuery.set("");
                            void mailStore.refreshThreads(runtime.client);
                          }}
                        >
                          {m().clearSearch}
                        </Button>
                      </If>
                    </View>
                    <View class="flex-row items-center justify-between gap-1.5">
                      <View class="flex-row items-center gap-1.5">
                        <Button
                          testID="mail-filter-unread"
                          size="sm"
                          variant={mailStore.filterUnread() ? "primary" : "secondary"}
                          onPress={() => {
                            mailStore.filterUnread.set(!mailStore.filterUnread());
                            void mailStore.refreshThreads(runtime.client);
                          }}
                        >
                          {m().unreadOnly}
                        </Button>
                        <Button
                          testID="mail-filter-flagged"
                          size="sm"
                          variant={mailStore.filterFlagged() ? "primary" : "secondary"}
                          onPress={() => {
                            mailStore.filterFlagged.set(!mailStore.filterFlagged());
                            void mailStore.refreshThreads(runtime.client);
                          }}
                        >
                          {m().flaggedOnly}
                        </Button>
                        <Button
                          testID="mail-filter-attachment"
                          size="sm"
                          variant={mailStore.filterAttachment() ? "primary" : "secondary"}
                          onPress={() => {
                            mailStore.filterAttachment.set(!mailStore.filterAttachment());
                            void mailStore.refreshThreads(runtime.client);
                          }}
                        >
                          {m().hasAttachmentOnly}
                        </Button>
                      </View>
                      <If when={currentMarkAllScope() !== null}>
                        <Button
                          testID="mail-mobile-mark-all-read"
                          size="sm"
                          variant="ghost"
                          onPress={() => void markCurrentViewAllRead()}
                        >
                          {m().markAllRead}
                        </Button>
                      </If>
                    </View>
                  </View>

                  {/* Outbox + Thread List */}
                  <Scroll testID="mail-thread-list" class="flex-1 min-h-0" style={{ paddingBottom: safeArea().bottom }}>
                    <If when={localOutboxRows().length > 0}>
                      <Each of={localOutboxRows()} key={(o) => o.id}>
                        {(item) => (
                          <View
                            role="button"
                            testID={`mail-outbox-row-${item().id}`}
                            onPress={() => {
                              if (item().state === "draft" || item().state === "failed_permanent" || item().state === "failed_retryable") {
                                openComposeDraft(item().id);
                              }
                            }}
                            class="cursor-pointer flex-col gap-1 px-4 py-3 border-b border-line active:bg-row-hover"
                          >
                            <View class="flex-row items-center justify-between gap-2">
                              <Text class="text-[12px] font-semibold text-brand">[{item().state}]</Text>
                              <Text class="text-[11px] text-ink-muted">
                                {item().scheduled_at ? new Date(item().scheduled_at!).toLocaleString() : new Date(item().updated_at).toLocaleTimeString()}
                              </Text>
                            </View>
                            <Text class="text-[14px] font-medium text-ink line-clamp-1">{item().subject || "(No subject)"}</Text>
                            <Text class="text-[12px] text-ink-muted line-clamp-1">
                              {m().to}: {item().to.map((a) => a.address).join(", ") || "—"}
                            </Text>
                            <If when={item().last_error}>
                              {(err) => <Text class="text-[11px] text-danger-text line-clamp-1">{err()}</Text>}
                            </If>
                            <View class="flex-row items-center gap-2 pt-1">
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
                          <View class="p-8 items-center">
                            <Text class="text-[13px] text-ink-muted">{m().emptyList}</Text>
                          </View>
                        </If>
                      }
                    >
                      <Each of={mailStore.threads()} key={(t) => t.thread_id}>
                        {(thread) => {
                          const sender = () => thread().participants[0]?.name || thread().participants[0]?.address || "Unknown";
                          return (
                            <View
                              role="button"
                              testID={`mail-thread-row-${thread().thread_id}`}
                              onPress={() => openThread(thread().thread_id)}
                              class="cursor-pointer select-none flex-col gap-1 px-4 py-3 border-b border-line active:bg-row-hover"
                            >
                              <View class="flex-row items-center justify-between gap-2">
                                <View class="flex-row items-center gap-1.5 min-w-0 shrink">
                                  <If when={thread().unread_count > 0}>
                                    <View class="w-2 h-2 rounded-full bg-brand shrink-0" />
                                  </If>
                                  <If when={thread().is_vip}>
                                    <Icon name="star" size={12} class="tint-warn-text shrink-0" />
                                  </If>
                                  <Text class={`text-[14px] min-w-0 shrink line-clamp-1 ${thread().unread_count > 0 ? "font-semibold text-ink" : "font-medium text-ink"}`}>
                                    {sender()}
                                  </Text>
                                  <If when={thread().message_count > 1}>
                                    <View class="px-1.5 py-0.5 rounded-full bg-line-subtle shrink-0">
                                      <Text class="text-[10px] font-semibold text-ink-muted">{String(thread().message_count)}</Text>
                                    </View>
                                  </If>
                                </View>
                                <View class="flex-row items-center gap-1.5 shrink-0">
                                  <If when={thread().has_attachments}>
                                    <Icon name="paperclip" size={12} class="tint-ink-muted shrink-0" />
                                  </If>
                                  <If when={thread().flag_color}>
                                    {(c) => <View class={`w-2 h-2 rounded-full ${FLAG_DOT_CLASS[c()]}`} />}
                                  </If>
                                  <Text class="text-[11px] text-ink-muted">{formatMailDate(thread().latest_date_ms)}</Text>
                                </View>
                              </View>
                              <Text class={`text-[13px] line-clamp-1 ${thread().unread_count > 0 ? "font-semibold text-ink" : "font-medium text-ink-secondary"}`}>
                                {thread().subject || "(No subject)"}
                              </Text>
                              <Text class="text-[12px] text-ink-muted line-clamp-2">{thread().snippet}</Text>
                            </View>
                          );
                        }}
                      </Each>
                    </If>
                  </Scroll>
                </If>
              </View>
            }
          >
            {/* Level 1: Thread Reader */}
            <View testID="mail-reader" class="flex-1 min-h-0 flex-col bg-pane">
              <View
                class="flex-row items-center justify-between gap-1 px-2 border-b border-line bg-pane shrink-0"
                style={{ paddingTop: safeArea().top, height: 52 + safeArea().top }}
              >
                <View class="flex-row items-center gap-1 min-w-0 shrink">
                  <IconButton
                    testID="mail-reader-back"
                    icon="chevron-left"
                    size="lg"
                    label={copy().common.back}
                    onPress={closeReader}
                  />
                  <Text class="text-[15px] font-semibold text-ink min-w-0 shrink line-clamp-1">
                    {activeMessage()?.subject || m().title}
                  </Text>
                </View>
                <If when={activeMessage()}>
                  {(msg) => (
                    <View class="flex-row items-center gap-0.5 shrink-0">
                      <IconButton
                        testID="mail-reader-archive"
                        icon="archive"
                        size="lg"
                        label={m().archive}
                        onPress={() => {
                          void mailStore.batchOp(
                            runtime.client,
                            folderActionableMessageIds(mailStore.activeMessages(), mailStore.selection(), msg().id),
                            { op: "archive" },
                          );
                          closeReader();
                        }}
                      />
                      <IconButton
                        testID="mail-reader-trash"
                        icon="trash"
                        size="lg"
                        label={m().trash}
                        onPress={() => {
                          void mailStore.batchOp(
                            runtime.client,
                            folderActionableMessageIds(mailStore.activeMessages(), mailStore.selection(), msg().id),
                            { op: "move_trash" },
                          );
                          closeReader();
                        }}
                      />
                      <IconButton
                        testID="mail-reader-more"
                        icon="more"
                        size="lg"
                        label={m().moreActions}
                        onPress={() => readerActionsOpen.set(true)}
                      />
                    </View>
                  )}
                </If>
              </View>

              <If
                when={activeMessage()}
                else={
                  <View class="flex-1 items-center justify-center p-8">
                    <Text class="text-[13px] text-ink-muted">
                      {mailStore.loadingThread() ? m().syncing : m().selectThread}
                    </Text>
                  </View>
                }
              >
                {(msg) => {
                  const threadMsgs = () => mailStore.activeMessages();
                  const threadMsgIds = () => threadMsgs().map((x) => x.id);
                  const senderEmail = () => msg().from[0]?.address ?? "";
                  const isVip = () => mailStore.vips().some((v) => v.email.toLowerCase() === senderEmail().toLowerCase());
                  return (
                    <View class="flex-1 min-h-0 flex-col">
                      {/* Multi-message thread switcher */}
                      <If when={threadMsgs().length > 1}>
                        <View class="shrink-0 px-3 py-1.5 bg-sidebar-bg border-b border-line">
                          <Scroll horizontal class="w-full">
                            <View class="flex-row items-center gap-1.5">
                              <Text class="text-[11px] font-semibold text-ink-muted pr-1">
                                {m().threadMessagesCount(threadMsgs().length)}
                              </Text>
                              <Each of={threadMsgs()} key={(item) => item.id}>
                                {(item, idx) => {
                                  const selected = () => item().id === msg().id;
                                  const who = () => item().from[0]?.name || item().from[0]?.address || `#${idx() + 1}`;
                                  return (
                                    <View
                                      role="button"
                                      testID={`mail-thread-msg-${item().id}`}
                                      onPress={() => selectedMsgId.set(item().id)}
                                      class={`cursor-pointer select-none px-2.5 py-1 rounded-full border ${
                                        selected() ? "bg-accent-tint border-accent-border" : "bg-pane border-line"
                                      }`}
                                    >
                                      <Text class={`text-[11px] ${selected() ? "font-semibold text-brand" : "text-ink-secondary"}`}>
                                        {who()} · {formatMailDate(item().date_ms)}
                                      </Text>
                                    </View>
                                  );
                                }}
                              </Each>
                            </View>
                          </Scroll>
                        </View>
                      </If>

                      {/* Header metadata */}
                      <View class="shrink-0 px-4 py-3 border-b border-line flex-col gap-1">
                        <View class="flex-row items-start justify-between gap-2">
                          <Text class="text-[16px] font-semibold text-ink min-w-0 shrink">
                            {msg().subject || "(No subject)"}
                          </Text>
                          <If when={msg().smime_state !== "none"}>
                            <View class="flex-row items-center gap-1 px-2 py-0.5 rounded-full bg-sidebar-bg border border-line shrink-0">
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
                        <If when={msg().cc.length > 0}>
                          <Text class="text-[12px] text-ink-muted">
                            {m().cc}: {msg().cc.map((a) => a.address).join(", ")}
                          </Text>
                        </If>
                        <If when={!msg().body_fetched}>
                          <View class="pt-1">
                            <Button
                              testID="mail-fetch-body-btn"
                              size="sm"
                              variant="secondary"
                              disabled={fetchingBody()}
                              onPress={() => void fetchFullBody(msg())}
                            >
                              {fetchingBody() ? m().syncing : m().fetchFullBody}
                            </Button>
                          </View>
                        </If>
                      </View>

                      {/* Attachments */}
                      <MailAttachmentsBar attachments={msg().attachments} />

                      {/* Isolated HTML / Plain Body */}
                      <MailHtmlFrame
                        message={msg()}
                        forceLight={lightBodyMsgId() === msg().id}
                        forcePlain={plainBodyMsgId() === msg().id}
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

                      {/* Bottom Reply / Action Bar */}
                      <View
                        class="shrink-0 flex-row items-center justify-around gap-1 px-2 pt-2 border-t border-line bg-pane"
                        style={{ paddingBottom: Math.max(8, safeArea().bottom) }}
                      >
                        <Button testID="mail-reply-btn" size="sm" variant="primary" onPress={() => void startCompose({ replyMode: "reply", source: msg() })}>
                          {m().reply}
                        </Button>
                        <Button testID="mail-reply-all-btn" size="sm" variant="secondary" onPress={() => void startCompose({ replyMode: "reply_all", source: msg() })}>
                          {m().replyAll}
                        </Button>
                        <Button testID="mail-forward-btn" size="sm" variant="ghost" onPress={() => void startCompose({ replyMode: "forward", source: msg() })}>
                          {m().forward}
                        </Button>
                        <Button testID="mail-flag-btn" size="sm" variant="ghost" onPress={() => flagSheetOpen.set(true)}>
                          {m().flag}
                        </Button>
                        <Button testID="mail-quote-to-chat-btn" size="sm" variant="secondary" onPress={() => quoteMessageIntoChat(msg())}>
                          {m().quoteToChat}
                        </Button>
                      </View>

                      {/* Reader More Actions Sheet */}
                      <If when={readerActionsOpen()}>
                        <BottomSheet
                          testID="mail-reader-actions-sheet"
                          title={m().moreActions}
                          closeLabel={copy().common.close}
                          onClose={() => readerActionsOpen.set(false)}
                        >
                          <View class="flex-col">
                            <SheetItem
                              icon="flag"
                              label={m().flag}
                              onPress={() => {
                                readerActionsOpen.set(false);
                                flagSheetOpen.set(true);
                              }}
                            />
                            <SheetItem
                              icon="clock"
                              label={m().remindMe}
                              onPress={() => {
                                readerActionsOpen.set(false);
                                remindSheetOpen.set(true);
                              }}
                            />
                            <SheetItem
                              icon="mail"
                              label={m().markUnread}
                              onPress={() => {
                                readerActionsOpen.set(false);
                                void mailStore.batchOp(runtime.client, [msg().id], { op: "mark_unread" });
                                closeReader();
                              }}
                            />
                            <SheetItem
                              icon="shield"
                              label={m().junk}
                              onPress={() => {
                                readerActionsOpen.set(false);
                                void mailStore.batchOp(
                                  runtime.client,
                                  folderActionableMessageIds(threadMsgs(), mailStore.selection(), msg().id),
                                  { op: "mark_junk" },
                                );
                                closeReader();
                              }}
                            />
                            <SheetItem
                              icon="ban"
                              label={msg().is_muted ? m().unmuteThread : m().muteThread}
                              onPress={() => {
                                readerActionsOpen.set(false);
                                void mailStore.batchOp(runtime.client, threadMsgIds(), { op: "mute_thread", muted: !msg().is_muted });
                              }}
                            />
                            <If when={senderEmail()}>
                              <SheetItem
                                icon="star"
                                label={isVip() ? m().removeVip : m().addVip}
                                onPress={() => {
                                  readerActionsOpen.set(false);
                                  if (isVip()) void runtime.client?.deleteMailVip(senderEmail());
                                  else void runtime.client?.addMailVip(senderEmail(), msg().from[0]?.name ?? "");
                                }}
                              />
                              <SheetItem
                                icon="ban"
                                label={m().blockSender}
                                onPress={() => {
                                  readerActionsOpen.set(false);
                                  void runtime.client?.addMailBlockedSender(senderEmail(), "junk").then(() => showToast(m().blockedSenderToast));
                                }}
                              />
                            </If>
                            <SheetSeparator />
                            <If when={Boolean(msg().html_body)}>
                              <If when={colorScheme() === "dark"}>
                                <SheetItem
                                  icon={lightBodyMsgId() === msg().id ? "moon" : "sun"}
                                  label={lightBodyMsgId() === msg().id ? m().viewInDark : m().viewInLight}
                                  onPress={() => {
                                    readerActionsOpen.set(false);
                                    lightBodyMsgId.set(lightBodyMsgId() === msg().id ? null : msg().id);
                                  }}
                                />
                              </If>
                              <SheetItem
                                icon="lines"
                                label={plainBodyMsgId() === msg().id ? m().viewRichHtml : m().viewPlainText}
                                onPress={() => {
                                  readerActionsOpen.set(false);
                                  plainBodyMsgId.set(plainBodyMsgId() === msg().id ? null : msg().id);
                                }}
                              />
                            </If>
                            <SheetItem
                              icon="download"
                              label={m().exportEml}
                              onPress={() => {
                                readerActionsOpen.set(false);
                                void exportMessageEml(msg());
                              }}
                            />
                          </View>
                        </BottomSheet>
                      </If>

                      {/* 7-Color Flag Picker Sheet */}
                      <If when={flagSheetOpen()}>
                        <BottomSheet
                          testID="mail-flag-sheet"
                          title={m().flag}
                          closeLabel={copy().common.close}
                          onClose={() => flagSheetOpen.set(false)}
                        >
                          <View class="flex-col">
                            {MAIL_FLAG_COLORS.map((color: MailFlagColor) => (
                              <SheetItem
                                testID={`mail-flag-color-${color}`}
                                label={m().flagColors[color]}
                                active={msg().flag_color === color}
                                trailing={<View class={`w-3 h-3 rounded-full ${FLAG_DOT_CLASS[color]}`} />}
                                onPress={() => {
                                  flagSheetOpen.set(false);
                                  void mailStore.batchOp(runtime.client, threadMsgIds(), { op: "set_flag", color });
                                }}
                              />
                            ))}
                            <SheetSeparator />
                            <SheetItem
                              testID="mail-flag-clear"
                              icon="x"
                              label={m().clearFlag}
                              onPress={() => {
                                flagSheetOpen.set(false);
                                void mailStore.batchOp(runtime.client, threadMsgIds(), { op: "clear_flag" });
                              }}
                            />
                          </View>
                        </BottomSheet>
                      </If>

                      {/* Remind Me Sheet */}
                      <If when={remindSheetOpen()}>
                        <BottomSheet
                          testID="mail-remind-sheet"
                          title={m().remindMe}
                          closeLabel={copy().common.close}
                          onClose={() => remindSheetOpen.set(false)}
                        >
                          <View class="flex-col">
                            <SheetItem
                              icon="clock"
                              label={m().remindIn1h}
                              onPress={() => {
                                remindSheetOpen.set(false);
                                void addRemind(msg(), new Date(Date.now() + 3_600_000).toISOString(), m().remindIn1h);
                              }}
                            />
                            <SheetItem
                              icon="clock"
                              label={m().remindIn3h}
                              onPress={() => {
                                remindSheetOpen.set(false);
                                void addRemind(msg(), new Date(Date.now() + 3 * 3_600_000).toISOString(), m().remindIn3h);
                              }}
                            />
                            <SheetItem
                              icon="calendar"
                              label={m().remindTomorrow}
                              onPress={() => {
                                remindSheetOpen.set(false);
                                void addRemind(msg(), nextMorningNineIso(), m().remindTomorrow);
                              }}
                            />
                          </View>
                        </BottomSheet>
                      </If>
                    </View>
                  );
                }}
              </If>
            </View>
          </If>
        }
      >
        {(draftId) => (
          <MailComposePane
            draftId={draftId()}
            page
            onClose={() => {
              if (props.onCloseCompose) props.onCloseCompose();
              else runtime.closeMailCompose();
            }}
          />
        )}
      </If>

      <MailMailboxPickerSheet
        open={mailboxSheetOpen()}
        onClose={() => mailboxSheetOpen.set(false)}
        onSelect={(next) => {
          closeReader();
          void mailStore.select(runtime.client, next);
        }}
        onOpenRules={() => rulesModal.set("rules")}
        onOpenSmartBoxes={() => rulesModal.set("smart")}
        onOpenSettings={() => settingsOpen.set(true)}
      />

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
