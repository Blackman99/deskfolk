/**
 * Right-click / long-press context menu for mailboxes and folders in the Mail sidebar (ADR 0125).
 * Desktop renders an anchored `Overlay` matching `SessionContextMenu`; narrow windows use `BottomSheet`.
 */
import { Overlay, Text, View } from "nsh";
import type { MailMarkAllReadScope } from "../../m/mail/mail-store.svelte.ts";
import { copy } from "../../runtime";
import { BottomSheet, SheetItem } from "../BottomSheet";
import { Icon, type IconName } from "../Icon";
import { narrowWindow } from "../Modal";
import { MENU_ITEM, MENU_SURFACE, shadow } from "../styles";

export type MailMailboxMenuTarget = {
  x: number;
  y: number;
  label: string;
  scope: MailMarkAllReadScope;
  /** Cached unread count when known; undefined for dynamic views (VIP, Smart Mailboxes, etc.). */
  knownUnread?: number;
  /** Account id to offer per-account sync, or "all" for unified Inbox. */
  syncAccountId?: string | "all";
};

function MenuAction(props: {
  sheet: boolean;
  testID: string;
  icon: IconName;
  label: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  if (props.sheet) {
    return (
      <SheetItem
        testID={props.testID}
        icon={props.icon}
        label={props.label}
        disabled={props.disabled}
        onPress={props.onPress}
      />
    );
  }
  return (
    <View
      role="menuitem"
      testID={props.testID}
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      onPress={() => {
        if (props.disabled) return;
        props.onPress();
      }}
      class={`cursor-pointer select-none disabled:cursor-default ${MENU_ITEM} group`}
    >
      <Icon
        name={props.icon}
        size={16}
        class={props.disabled ? "tint-ink-muted" : "tint-ink opacity-75 group-hover:tint-brand group-focus:tint-brand"}
      />
      <Text
        class={`text-[13px] font-medium ${
          props.disabled ? "text-ink-muted" : "text-ink group-hover:text-brand group-focus:text-brand"
        }`}
      >
        {props.label}
      </Text>
    </View>
  );
}

export function MailMailboxContextMenu(props: {
  target: MailMailboxMenuTarget;
  onClose: () => void;
  onMarkAllRead: (scope: MailMarkAllReadScope) => void;
  onSync?: (accountId: string | "all") => void;
}) {
  const m = () => copy().mail;
  const markDisabled = () => props.target.knownUnread === 0;

  const items = (sheet: boolean) => (
    <>
      <MenuAction
        sheet={sheet}
        testID="mail-context-mark-all-read"
        icon="check-circle"
        label={m().markAllRead}
        disabled={markDisabled()}
        onPress={() => {
          const scope = props.target.scope;
          props.onClose();
          props.onMarkAllRead(scope);
        }}
      />
      <If when={props.target.syncAccountId && props.onSync}>
        <MenuAction
          sheet={sheet}
          testID="mail-context-sync"
          icon="refresh"
          label={props.target.syncAccountId === "all" ? m().syncNow : m().syncAccount}
          onPress={() => {
            const targetSync = props.target.syncAccountId!;
            props.onClose();
            props.onSync?.(targetSync);
          }}
        />
      </If>
    </>
  );

  return (
    <If
      when={narrowWindow()}
      else={
        <Overlay
          anchor={{ x: props.target.x, y: props.target.y }}
          placement="bottom"
          align="start"
          margin={8}
          onPressOutside={() => props.onClose()}
          onCancel={() => props.onClose()}
        >
          <View
            role="menu"
            testID="mail-mailbox-context-menu"
            accessibilityLabel={props.target.label}
            class={`min-w-[172px] gap-[2px] ${MENU_SURFACE}`}
            style={{ boxShadow: shadow("menu") }}
          >
            {items(false)}
          </View>
        </Overlay>
      }
    >
      <BottomSheet title={props.target.label} closeLabel={copy().common.close} onClose={props.onClose}>
        <View role="menu" testID="mail-mailbox-context-menu" accessibilityLabel={props.target.label}>
          {items(true)}
        </View>
      </BottomSheet>
    </If>
  );
}
