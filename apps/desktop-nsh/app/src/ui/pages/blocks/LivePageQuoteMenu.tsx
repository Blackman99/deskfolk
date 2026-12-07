/**
 * The menu a right click (or, on a phone, a long press) on a live page's block or row opens
 * (ADR 0120, addendum 2): quote it in the composer, so the next thing the user types is "make this
 * …" and the Agent knows exactly which block or row is meant. A menu at the pointer on a wide
 * window, a sheet from the bottom on a narrow one (as the file tree's menu).
 */
import { Overlay, Text, View } from "nsh";
import { copy } from "../../../runtime";
import { BottomSheet, SheetItem } from "../../BottomSheet";
import { narrowWindow } from "../../Modal";
import { shadow } from "../../styles";

export type QuoteMenuEntry = { id: string; label: string; run: () => void };

export function LivePageQuoteMenu(props: { x: number; y: number; title: string; entries: QuoteMenuEntry[]; onClose: () => void }) {
  const pick = (run: () => void) => () => {
    run();
    props.onClose();
  };
  return (
    <If
      when={narrowWindow()}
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
            testID="livepage-quote-menu"
            accessibilityLabel={props.title}
            class="min-w-[180px] p-[5px] gap-[2px] bg-pane border border-line rounded-(--radius-md)"
            style={{ boxShadow: shadow("menu") }}
          >
            {props.entries.map((entry) => (
              <View
                role="menuitem"
                testID={`livepage-quote-menu-${entry.id}`}
                accessibilityLabel={entry.label}
                onPress={pick(entry.run)}
                class="cursor-pointer select-none flex-row items-center w-full px-[10px] py-[6px] rounded-(--radius-sm) hover:bg-line-subtle focus:bg-line-subtle group"
              >
                <Text class="text-[13px] font-medium text-ink group-hover:text-brand">{entry.label}</Text>
              </View>
            ))}
          </View>
        </Overlay>
      }
    >
      <BottomSheet title={props.title} closeLabel={copy().common.close} onClose={props.onClose}>
        <View role="menu" testID="livepage-quote-menu" accessibilityLabel={props.title}>
          {props.entries.map((entry) => (
            <SheetItem role="menuitem" testID={`livepage-quote-menu-${entry.id}`} label={entry.label} icon="message" onPress={pick(entry.run)} />
          ))}
        </View>
      </BottomSheet>
    </If>
  );
}
