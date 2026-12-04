/**
 * The menu of a right click on an external `http(s)` link in `MarkdownBody`: open it in the
 * system default browser (regardless of the WebView setting) or copy the link URL.
 *
 * On a desktop a small menu at the pointer (`x`, `y` in the window), kept inside the window by
 * `Overlay`, closed by a press outside, Escape, or Tab, with Up/Down moving between entries; on a
 * narrow window a `BottomSheet`. Mount it while it is open. Every entry runs, then closes the menu.
 * Entries' test ids: `external-link-menu-{open-browser,copy}`.
 */
import { Clipboard, Overlay, Text, View } from "nsh";
import { showToast } from "../m/toast.svelte.ts";
import { webUrlLabel } from "../m/workbench/external-link-open.ts";
import { copy } from "../runtime";
import { BottomSheet, SheetItem } from "./BottomSheet";
import type { IconName } from "./Icon";
import { Icon } from "./Icon";
import { narrowWindow } from "./Modal";
import { openWebLinkInBrowser } from "./open-web-link";
import { rovingMenu } from "./sidebar/menu-roving";
import { MENU_ITEM, MENU_SURFACE, shadow } from "./styles";

type Entry = { id: string; icon: IconName; label: () => string; run: () => void };

export function ExternalLinkMenu(props: { url: string; x: number; y: number; onClose: () => void }) {
  const t = () => copy().pane;

  const act = (run: () => void) => () => {
    run();
    props.onClose();
  };

  function openInBrowser(): void {
    openWebLinkInBrowser(props.url);
  }

  function copyLink(): void {
    const url = props.url.trim();
    if (!url) return;
    void Clipboard.writeText(url).catch(() => undefined);
    showToast(t().webUrlCopied, { tone: "info" });
  }

  const entries: Entry[] = [
    { id: "open-browser", icon: "external", label: () => t().webOpenBrowser, run: openInBrowser },
    { id: "copy", icon: "copy", label: () => t().webCopyUrl, run: copyLink },
  ];

  const roving = rovingMenu({
    open: () => !narrowWindow(),
    keys: () => entries.map((e) => e.id),
    onTab: () => props.onClose(),
  });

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
            testID="external-link-menu"
            accessibilityLabel={webUrlLabel(props.url)}
            onContextMenu={() => {}}
            class={`min-w-[196px] max-w-[280px] gap-[2px] ${MENU_SURFACE}`}
            style={{ boxShadow: shadow("menu") }}
          >
            <Each of={entries} key={(entry) => entry.id}>
              {(entry) => (
                <View
                  role="menuitem"
                  testID={`external-link-menu-${entry().id}`}
                  ref={roving.ref(entry().id)}
                  accessibilityLabel={entry().label()}
                  onFocus={() => roving.focused(entry().id)}
                  onBlur={() => roving.blurred(entry().id)}
                  onPress={act(entry().run)}
                  class={`cursor-pointer select-none ${MENU_ITEM} group`}
                >
                  <Icon
                    name={entry().icon}
                    size={16}
                    class="tint-ink opacity-75 group-hover:tint-brand group-hover:opacity-100 group-focus:tint-brand group-focus:opacity-100"
                  />
                  <Text class="text-[13px] font-medium text-ink group-hover:text-brand group-focus:text-brand">
                    {entry().label()}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        </Overlay>
      }
    >
      <BottomSheet
        title={webUrlLabel(props.url)}
        label={webUrlLabel(props.url)}
        closeLabel={copy().common.close}
        onClose={props.onClose}
      >
        <View role="menu" testID="external-link-menu" accessibilityLabel={webUrlLabel(props.url)} class="gap-1 px-1">
          <Each of={entries} key={(entry) => entry.id}>
            {(entry) => (
              <SheetItem
                role="menuitem"
                testID={`external-link-menu-${entry().id}`}
                icon={entry().icon}
                label={entry().label()}
                onPress={act(entry().run)}
              />
            )}
          </Each>
        </View>
      </BottomSheet>
    </If>
  );
}
