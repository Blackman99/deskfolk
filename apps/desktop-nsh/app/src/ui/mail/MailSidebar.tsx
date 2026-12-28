/**
 * Apple Mail-style left mailbox rail for the desktop Mail workbench (ADR 0125).
 * - Top unified section starts with an expandable `All Inboxes` entry whose disclosure chevron
 *   reveals each enabled account's Inbox underneath with its own unread badge.
 * - Smart Mailboxes and collapsible per-account folder trees follow below.
 * - Right-clicking All Inboxes, any nested account Inbox, unified/smart mailbox, account header,
 *   or individual account folder opens `MailMailboxContextMenu` ("Mark All as Read", etc.).
 */
import { Scroll, signal, Text, View, type ContextMenuEvent } from "nsh";
import { mailStore, type MailMarkAllReadScope, type MailSelection } from "../../m/mail/mail-store.svelte.ts";
import { mailAccountInboxUnreadCount } from "../../m/mail/mail-unread.ts";
import { unreadBadge } from "../../m/sidebar/unread";
import { readStored, writeStored } from "../../m/storage.ts";
import { showToast } from "../../m/toast.svelte.ts";
import { copy, runtime } from "../../runtime";
import { Icon } from "../Icon";
import { MailMailboxContextMenu, type MailMailboxMenuTarget } from "./MailMailboxContextMenu";
import { MailProviderLogo } from "./MailProviderLogo";
import { UNIFIED_MAIL_VIEWS } from "./mail-helpers";

const INBOX_EXPANDED_KEY = "real-bot-mail-inbox-expanded";

function loadInboxExpanded(): boolean {
  const raw = readStored(INBOX_EXPANDED_KEY);
  return raw === null ? true : raw !== "0";
}

export function MailSidebar(props: {
  width: number;
  surfaceClass: string;
  onSelectMailbox?: () => void;
}) {
  const m = () => copy().mail;
  const inboxExpanded = signal(loadInboxExpanded());
  const collapsedAccounts = signal<ReadonlySet<string>>(new Set());
  const contextMenu = signal<MailMailboxMenuTarget | null>(null);

  function selectMailbox(next: MailSelection): void {
    props.onSelectMailbox?.();
    void mailStore.select(runtime.client, next);
  }

  const enabledAccounts = () => mailStore.accounts().filter((a) => a.enabled);
  const hasSubInboxes = () => enabledAccounts().length > 0;
  const otherUnifiedViews = UNIFIED_MAIL_VIEWS.slice(1);

  function toggleInboxExpanded(): void {
    const next = !inboxExpanded();
    inboxExpanded.set(next);
    writeStored(INBOX_EXPANDED_KEY, next ? "1" : "0");
  }

  function toggleAccountCollapsed(accountId: string): void {
    const next = new Set(collapsedAccounts());
    if (next.has(accountId)) next.delete(accountId);
    else next.add(accountId);
    collapsedAccounts.set(next);
  }

  function openMenu(
    e: ContextMenuEvent,
    target: Omit<MailMailboxMenuTarget, "x" | "y">,
  ): void {
    contextMenu.set({
      x: e.pagePosition.x,
      y: e.pagePosition.y,
      ...target,
    });
  }

  async function handleMarkAllRead(scope: MailMarkAllReadScope): Promise<void> {
    try {
      const res = await mailStore.markAllRead(runtime.client, scope);
      showToast(res.count > 0 ? m().markedAllReadToast(res.count) : m().noUnreadToMarkToast);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { tone: "error" });
    }
  }

  function handleSync(accountId: string | "all"): void {
    if (accountId === "all") void mailStore.syncAll(runtime.client);
    else void mailStore.syncAccount(runtime.client, accountId);
  }

  const inboxActive = () => {
    const s = mailStore.selection();
    return s.kind === "unified" && s.view === "unified:inbox" && !s.accountId;
  };

  return (
    <>
      <Scroll
        testID="mail-sidebar"
        class={`shrink-0 px-2 py-2 ${props.surfaceClass}`}
        style={{ width: props.width }}
      >
        <View class="flex-col gap-0.5">
          <Text class="px-2 py-1 text-[11px] font-semibold text-ink-muted uppercase">{m().viewUnified}</Text>

          {/* Primary INBOX entry with Apple Mail-style per-account disclosure */}
          <View
            onContextMenu={(e) =>
              openMenu(e, {
                label: m().viewInbox,
                scope: { view: "unified:inbox" },
                knownUnread: mailStore.inboxUnread(),
                syncAccountId: "all",
              })
            }
            class={`flex-row items-center rounded-(--radius-control-sm) ${
              inboxActive() ? "bg-accent-tint" : "hover:bg-row-hover"
            }`}
          >
            <If when={hasSubInboxes()}>
              <View
                role="button"
                testID="mail-inbox-toggle"
                accessibilityLabel={inboxExpanded() ? m().collapseInboxAccounts : m().expandInboxAccounts}
                onPress={toggleInboxExpanded}
                class="cursor-pointer select-none pl-1.5 pr-0.5 py-1.5 items-center justify-center shrink-0"
              >
                <Icon
                  name={inboxExpanded() ? "chevron-down" : "chevron-right"}
                  size={12}
                  class={inboxActive() ? "tint-brand" : "tint-ink-muted"}
                />
              </View>
            </If>
            <View
              role="button"
              testID="mail-nav-unified:inbox"
              onPress={() => selectMailbox({ kind: "unified", view: "unified:inbox" })}
              class={`cursor-pointer select-none flex-1 min-w-0 flex-row items-center justify-between gap-2 ${
                hasSubInboxes() ? "pl-1" : "pl-2.5"
              } pr-2.5 py-1.5`}
            >
              <View class="flex-row items-center gap-2 min-w-0 shrink">
                <Icon name="mail" size={16} class={inboxActive() ? "tint-brand" : "tint-ink-secondary"} />
                <Text class={`text-[13px] min-w-0 shrink line-clamp-1 ${inboxActive() ? "font-semibold text-brand" : "text-ink"}`}>
                  {m().viewInbox}
                </Text>
              </View>
              <If when={mailStore.inboxUnread() > 0}>
                <Text testID="mail-nav-inbox-unread" class="text-[11px] font-semibold text-brand shrink-0">
                  {unreadBadge(mailStore.inboxUnread())}
                </Text>
              </If>
            </View>
          </View>

          {/* Nested per-account Inboxes directly under All Inboxes */}
          <If when={hasSubInboxes() && inboxExpanded()}>
            <Each of={enabledAccounts()} key={(a) => a.id}>
              {(acc) => {
                const unread = () => mailAccountInboxUnreadCount(mailStore.folders(), acc().id);
                const active = () => {
                  const s = mailStore.selection();
                  return s.kind === "unified" && s.view === "unified:inbox" && s.accountId === acc().id;
                };
                return (
                  <View
                    role="button"
                    testID={`mail-nav-inbox-account-${acc().id}`}
                    onPress={() =>
                      selectMailbox({
                        kind: "unified",
                        view: "unified:inbox",
                        accountId: acc().id,
                      })
                    }
                    onContextMenu={(e) =>
                      openMenu(e, {
                        label: `${m().inboxShort} · ${acc().label}`,
                        scope: { view: "unified:inbox", accountId: acc().id },
                        knownUnread: unread(),
                        syncAccountId: acc().id,
                      })
                    }
                    class={`cursor-pointer select-none flex-row items-center justify-between gap-2 pl-7 pr-2.5 py-1.5 rounded-(--radius-control-sm) ${
                      active() ? "bg-accent-tint" : "hover:bg-row-hover"
                    }`}
                  >
                    <View class="flex-row items-center gap-1.5 min-w-0 shrink">
                      <MailProviderLogo preset={acc().provider_preset} size={14} />
                      <Text class={`text-[12px] min-w-0 shrink line-clamp-1 ${active() ? "font-semibold text-brand" : "text-ink"}`}>
                        {acc().label}
                      </Text>
                    </View>
                    <View class="flex-row items-center gap-1.5 shrink-0">
                      <If when={acc().status === "auth_required" || acc().status === "error"}>
                        <View class="w-1.5 h-1.5 rounded-full bg-danger shrink-0" />
                      </If>
                      <If when={unread() > 0}>
                        <Text
                          testID={`mail-nav-inbox-account-unread-${acc().id}`}
                          class="text-[11px] font-semibold text-brand shrink-0"
                        >
                          {unreadBadge(unread())}
                        </Text>
                      </If>
                    </View>
                  </View>
                );
              }}
            </Each>
          </If>

          {/* Remaining unified views */}
          {otherUnifiedViews.map((row) => {
            const active = () => {
              const s = mailStore.selection();
              return s.kind === "unified" && s.view === row.view && !s.accountId;
            };
            const supportsMarkAll = row.view !== "unified:scheduled";
            return (
              <View
                role="button"
                testID={`mail-nav-${row.view}`}
                onPress={() => selectMailbox({ kind: "unified", view: row.view })}
                onContextMenu={
                  supportsMarkAll
                    ? (e) =>
                        openMenu(e, {
                          label: row.label(m()),
                          scope: { view: row.view },
                        })
                    : undefined
                }
                class={`cursor-pointer select-none flex-row items-center justify-between gap-2 px-2.5 py-1.5 rounded-(--radius-control-sm) ${
                  active() ? "bg-accent-tint" : "hover:bg-row-hover"
                }`}
              >
                <View class="flex-row items-center gap-2 min-w-0 shrink">
                  <Icon name={row.icon} size={16} class={active() ? "tint-brand" : "tint-ink-secondary"} />
                  <Text class={`text-[13px] min-w-0 shrink line-clamp-1 ${active() ? "font-semibold text-brand" : "text-ink"}`}>
                    {row.label(m())}
                  </Text>
                </View>
              </View>
            );
          })}

          {/* Smart Mailboxes */}
          <If when={mailStore.smartMailboxes().length > 0}>
            <Text class="px-2 pt-3 pb-1 text-[11px] font-semibold text-ink-muted uppercase">{m().smartMailboxes}</Text>
            <Each of={mailStore.smartMailboxes()} key={(b) => b.id}>
              {(box) => {
                const active = () => {
                  const s = mailStore.selection();
                  return s.kind === "smart" && s.smartMailboxId === box().id;
                };
                return (
                  <View
                    role="button"
                    testID={`mail-smart-${box().id}`}
                    onPress={() => selectMailbox({ kind: "smart", smartMailboxId: box().id })}
                    onContextMenu={(e) =>
                      openMenu(e, {
                        label: box().name,
                        scope: { smartMailboxId: box().id },
                      })
                    }
                    class={`cursor-pointer select-none flex-row items-center gap-2 px-2.5 py-1.5 rounded-(--radius-control-sm) ${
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
              const collapsed = () => collapsedAccounts().has(acc().id);
              const accountUnread = () =>
                accFolders().reduce((sum, f) => sum + (f.unread_count > 0 ? f.unread_count : 0), 0);
              return (
                <View class="flex-col gap-0.5 mb-2">
                  <View
                    role="button"
                    testID={`mail-account-toggle-${acc().id}`}
                    onPress={() => toggleAccountCollapsed(acc().id)}
                    onContextMenu={(e) =>
                      openMenu(e, {
                        label: acc().label,
                        scope: { accountId: acc().id },
                        knownUnread: accFolders().length > 0 ? accountUnread() : undefined,
                        syncAccountId: acc().id,
                      })
                    }
                    class="cursor-pointer select-none flex-row items-center justify-between gap-1.5 px-1.5 py-1 rounded-(--radius-control-sm) hover:bg-row-hover"
                  >
                    <View class="flex-row items-center gap-1.5 min-w-0 shrink">
                      <Icon
                        name={collapsed() ? "chevron-right" : "chevron-down"}
                        size={12}
                        class="tint-ink-muted shrink-0"
                      />
                      <MailProviderLogo preset={acc().provider_preset} size={16} />
                      <Text class="text-[12px] font-semibold text-ink-secondary min-w-0 shrink line-clamp-1">
                        {acc().label}
                      </Text>
                    </View>
                    <If when={acc().status === "auth_required" || acc().status === "error"}>
                      <View class="w-2 h-2 rounded-full bg-danger shrink-0" />
                    </If>
                  </View>
                  <If when={!collapsed()}>
                    <Each of={accFolders()} key={(f) => f.id}>
                      {(folder) => {
                        const active = () => {
                          const s = mailStore.selection();
                          return s.kind === "folder" && s.folderId === folder().id;
                        };
                        return (
                          <View
                            role="button"
                            testID={`mail-folder-${folder().id}`}
                            onPress={() =>
                              selectMailbox({
                                kind: "folder",
                                accountId: acc().id,
                                folderId: folder().id,
                              })
                            }
                            onContextMenu={(e) =>
                              openMenu(e, {
                                label: folder().name,
                                scope: { accountId: acc().id, folderId: folder().id },
                                knownUnread: folder().unread_count,
                                syncAccountId: acc().id,
                              })
                            }
                            class={`cursor-pointer select-none flex-row items-center justify-between gap-2 pl-6 pr-2 py-1 rounded-(--radius-control-sm) ${
                              active() ? "bg-accent-tint" : "hover:bg-row-hover"
                            }`}
                          >
                            <Text class={`text-[12px] min-w-0 shrink line-clamp-1 ${active() ? "font-semibold text-brand" : "text-ink"}`}>
                              {folder().name}
                            </Text>
                            <If when={folder().unread_count > 0}>
                              <Text testID={`mail-folder-unread-${folder().id}`} class="text-[11px] font-semibold text-brand shrink-0">
                                {String(folder().unread_count)}
                              </Text>
                            </If>
                          </View>
                        );
                      }}
                    </Each>
                  </If>
                </View>
              );
            }}
          </Each>
        </View>
      </Scroll>

      <If when={contextMenu()}>
        {(target) => (
          <MailMailboxContextMenu
            target={target()}
            onClose={() => contextMenu.set(null)}
            onMarkAllRead={(scope) => void handleMarkAllRead(scope)}
            onSync={handleSync}
          />
        )}
      </If>
    </>
  );
}
