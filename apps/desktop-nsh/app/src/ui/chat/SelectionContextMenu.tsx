/**
 * The right-click (or mobile long-press) menu for selected words or a streaming reply that has no
 * message row of its own yet: Copy (selected words, or the streaming text so far) and, when words
 * are selected and translation is offered (ADR 0121), Translate.
 *
 * Matches `project-line-menu` and `MessageContextMenu`: an `Overlay` at the pointer on desktop with
 * `rovingMenu` keyboard navigation, or a `BottomSheet` on narrow/touch viewports.
 */
import { Clipboard, Overlay, Text, View } from "nsh";
import { copy } from "../../runtime";
import { BottomSheet, SheetItem } from "../BottomSheet";
import { Icon } from "../Icon";
import { narrowWindow } from "../Modal";
import { rovingMenu } from "../sidebar/menu-roving";
import { MENU_ITEM, MENU_SURFACE, shadow } from "../styles";

export function SelectionContextMenu(props: {
  /** What Copy writes to the clipboard (selected words, or the streaming text so far). */
  text: string;
  /** Trimmed selected words, when words are selected (enables Translate). */
  selected?: string | null;
  x: number;
  y: number;
  /** Opened by touch: drawn as a bottom sheet. Narrow windows also use the sheet. */
  sheet?: boolean;
  onCopy: (text: string) => void;
  /** Present when words are selected and translation is offered. */
  onTranslate?: () => void;
  onClose: () => void;
}) {
  const t = () => copy();
  const useSheet = () => Boolean(props.sheet) || narrowWindow();
  const canCopy = () => Boolean(props.text.trim());
  const canTranslate = () => Boolean(props.selected && props.onTranslate);

  const doCopy = () => {
    void Clipboard.writeText(props.text).catch(() => {});
    props.onCopy(props.text);
    props.onClose();
  };

  const doTranslate = () => {
    props.onTranslate?.();
    props.onClose();
  };

  const roving = rovingMenu({
    open: () => !useSheet(),
    keys: () => [
      ...(canCopy() ? ["copy"] : []),
      ...(canTranslate() ? ["translate"] : []),
    ],
    onTab: () => props.onClose(),
  });

  return (
    <If
      when={useSheet()}
      else={
        <Overlay
          anchor={{ x: props.x, y: props.y }}
          placement="bottom"
          align="start"
          margin={8}
          onPressOutside={() => props.onClose()}
          onCancel={() => props.onClose()}
        >
          <View
            role="menu"
            testID="selection-context-menu"
            accessibilityLabel={t().chat.copyMessage}
            class={`min-w-[168px] gap-[2px] ${MENU_SURFACE}`}
            style={{ boxShadow: shadow("menu") }}
          >
            <View
              role="menuitem"
              testID="selection-menu-copy"
              ref={roving.ref("copy")}
              accessibilityLabel={t().chat.copyMessage}
              disabled={!canCopy()}
              onFocus={() => roving.focused("copy")}
              onBlur={() => roving.blurred("copy")}
              onPress={doCopy}
              class={`cursor-pointer select-none disabled:cursor-default ${MENU_ITEM} group`}
            >
              <Icon name="copy" size={16} class="tint-ink opacity-75 group-hover:tint-brand group-hover:opacity-100 group-focus:tint-brand group-focus:opacity-100" />
              <Text class="text-[13px] font-medium text-ink group-hover:text-brand group-focus:text-brand">{t().chat.copyMessage}</Text>
            </View>
            <If when={canTranslate()}>
              <View
                role="menuitem"
                testID="selection-menu-translate"
                ref={roving.ref("translate")}
                accessibilityLabel={t().translate.action}
                onFocus={() => roving.focused("translate")}
                onBlur={() => roving.blurred("translate")}
                onPress={doTranslate}
                class={`cursor-pointer select-none ${MENU_ITEM} group`}
              >
                <Icon name="languages" size={16} class="tint-ink opacity-75 group-hover:tint-brand group-hover:opacity-100 group-focus:tint-brand group-focus:opacity-100" />
                <Text class="text-[13px] font-medium text-ink group-hover:text-brand group-focus:text-brand">{t().translate.action}</Text>
              </View>
            </If>
          </View>
        </Overlay>
      }
    >
      <BottomSheet label={t().chat.copyMessage} closeLabel={t().common.close} onClose={props.onClose}>
        <View role="menu" testID="selection-context-menu" accessibilityLabel={t().chat.copyMessage} class="gap-1 px-1">
          <SheetItem
            role="menuitem"
            testID="selection-menu-copy"
            icon="copy"
            label={t().chat.copyMessage}
            disabled={!canCopy()}
            onPress={doCopy}
          />
          <If when={canTranslate()}>
            <SheetItem
              role="menuitem"
              testID="selection-menu-translate"
              icon="languages"
              label={t().translate.action}
              onPress={doTranslate}
            />
          </If>
        </View>
      </BottomSheet>
    </If>
  );
}
