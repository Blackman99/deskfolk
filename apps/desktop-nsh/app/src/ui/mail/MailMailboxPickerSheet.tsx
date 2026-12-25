/**
 * Mobile mailbox, smart mailbox, and account folder switcher (`BottomSheet`, ADR 0125).
 */
import { Text, View } from "nsh";
import { mailStore, type MailSelection } from "../../m/mail/mail-store.svelte.ts";
import { unreadBadge } from "../../m/sidebar/unread";
import { copy } from "../../runtime";
import { BottomSheet, SheetItem, SheetSeparator } from "../BottomSheet";
import { MailProviderLogo } from "./MailProviderLogo";
import { UNIFIED_MAIL_VIEWS } from "./mail-helpers";

export function MailMailboxPickerSheet(props: {
  open: boolean;
  onClose: () => void;
  onSelect: (next: MailSelection) => void;
  onOpenRules: () => void;
  onOpenSmartBoxes: () => void;
  onOpenSettings: () => void;
}) {
  const m = () => copy().mail;

  function pick(next: MailSelection): void {
    props.onClose();
    props.onSelect(next);
  }

  return (
    <If when={props.open}>
      <BottomSheet testID="mail-mailbox-sheet" title={m().mailboxes} closeLabel={copy().common.close} onClose={props.onClose}>
        <View class="flex-col">
          {/* Unified Views */}
          <Text class="px-3 pt-1 pb-1 text-[11px] font-semibold text-ink-muted uppercase">{m().viewUnified}</Text>
          {UNIFIED_MAIL_VIEWS.map((row) => {
            const active = () =>
              mailStore.selection().kind === "unified" &&
              (mailStore.selection() as { kind: "unified"; view: string }).view === row.view;
            return (
              <SheetItem
                testID={`mail-nav-${row.view}`}
                icon={row.icon}
                label={row.label(m())}
                active={active()}
                trailing={
                  row.view === "unified:inbox" && mailStore.inboxUnread() > 0 ? (
                    <View testID="mail-nav-inbox-unread" class="px-2 py-0.5 rounded-full bg-accent-tint">
                      <Text class="text-[11px] font-semibold text-brand">{unreadBadge(mailStore.inboxUnread())}</Text>
                    </View>
                  ) : undefined
                }
                onPress={() => pick({ kind: "unified", view: row.view })}
              />
            );
          })}

          {/* Smart Mailboxes */}
          <If when={mailStore.smartMailboxes().length > 0}>
            <SheetSeparator />
            <Text class="px-3 pt-1 pb-1 text-[11px] font-semibold text-ink-muted uppercase">{m().smartMailboxes}</Text>
            <Each of={mailStore.smartMailboxes()} key={(b) => b.id}>
              {(box) => {
                const active = () =>
                  mailStore.selection().kind === "smart" &&
                  (mailStore.selection() as { kind: "smart"; smartMailboxId: string }).smartMailboxId === box().id;
                return (
                  <SheetItem
                    testID={`mail-smart-${box().id}`}
                    icon="filter"
                    label={box().name}
                    active={active()}
                    onPress={() => pick({ kind: "smart", smartMailboxId: box().id })}
                  />
                );
              }}
            </Each>
          </If>

          {/* Accounts & Folders */}
          <If when={mailStore.accounts().length > 0}>
            <SheetSeparator />
            <Text class="px-3 pt-1 pb-1 text-[11px] font-semibold text-ink-muted uppercase">{m().accountsSection}</Text>
            <Each of={mailStore.accounts()} key={(a) => a.id}>
              {(acc) => {
                const accFolders = () => mailStore.folders().filter((f) => f.account_id === acc().id);
                return (
                  <View class="flex-col mb-1.5">
                    <View class="flex-row items-center justify-between gap-2 px-3 py-1.5">
                      <View class="flex-row items-center gap-2 min-w-0 shrink">
                        <MailProviderLogo preset={acc().provider_preset} size={18} />
                        <Text class="text-[13px] font-semibold text-ink-secondary min-w-0 shrink line-clamp-1">
                          {acc().label}
                        </Text>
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
                          <SheetItem
                            testID={`mail-folder-${folder().id}`}
                            icon="folder"
                            label={folder().name}
                            active={active()}
                            trailing={
                              folder().unread_count > 0 ? (
                                <View class="px-2 py-0.5 rounded-full bg-accent-tint">
                                  <Text class="text-[11px] font-semibold text-brand">{String(folder().unread_count)}</Text>
                                </View>
                              ) : undefined
                            }
                            onPress={() => pick({ kind: "folder", accountId: acc().id, folderId: folder().id })}
                          />
                        );
                      }}
                    </Each>
                  </View>
                );
              }}
            </Each>
          </If>

          {/* Management Shortcuts */}
          <SheetSeparator />
          <SheetItem
            testID="mail-sheet-rules"
            icon="sliders"
            label={m().rulesTitle}
            onPress={() => {
              props.onClose();
              props.onOpenRules();
            }}
          />
          <SheetItem
            testID="mail-sheet-smartboxes"
            icon="filter"
            label={m().smartBoxTitle}
            onPress={() => {
              props.onClose();
              props.onOpenSmartBoxes();
            }}
          />
          <SheetItem
            testID="mail-sheet-settings"
            icon="settings"
            label={m().mailSettingsTitle}
            onPress={() => {
              props.onClose();
              props.onOpenSettings();
            }}
          />
        </View>
      </BottomSheet>
    </If>
  );
}
