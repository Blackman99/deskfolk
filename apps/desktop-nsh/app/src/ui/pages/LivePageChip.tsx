/**
 * Compact entry chip under a Bot or project-session reply for each live page presented via
 * `show_page` (ADR 0120). Clicking opens the independent `livepage` workbench tab (or full-screen
 * page on phone/narrow windows).
 */
import { Text, View } from "nsh";
import { isLivePageHtmlFilename, type LivePageRecord } from "@real-bot/protocol";
import { baseName } from "../../m/paths.ts";
import { copy } from "../../runtime";
import { Icon } from "../Icon";
import { tip } from "../tip";

export function LivePageChip(props: {
  pages: readonly LivePageRecord[];
  onOpen: (page: LivePageRecord) => void;
}) {
  const lp = () => copy().livepage;
  return (
    <If when={props.pages.length > 0}>
      <View testID="livepage-chips" class="flex-row flex-wrap items-center gap-[6px] mt-[6px] min-w-0 max-w-full">
        <Each of={props.pages} key={(row) => row.id}>
          {(row) => {
            const isHtml = () => isLivePageHtmlFilename(row().path);
            const displayTitle = () => (isHtml() ? baseName(row().path) || row().path : row().title || baseName(row().path) || lp().title);
            return (
              <View
                role="button"
                testID={`livepage-chip-${row().id}`}
                tooltip={tip(`${displayTitle()}\n${row().path}`)}
                onPress={() => props.onOpen(row())}
                class="cursor-pointer select-none flex-row items-center gap-[6px] max-w-full px-[10px] py-[5px] rounded-(--radius-control-sm) border border-accent-border bg-accent-tint/70 hover:bg-accent-tint"
              >
                <Icon name="layout" size={12} class="tint-brand shrink-0" />
                <Text class="text-[12px] font-medium text-brand line-clamp-1 min-w-0 shrink">
                  {displayTitle()}
                </Text>
                <If when={isHtml()} else={<Text class="text-[11px] text-ink-muted shrink-0">{lp().title}</Text>}>
                  <View class="px-[5px] py-[1px] rounded-full border border-line bg-pane shrink-0">
                    <Text class="text-[10px] font-semibold text-ink-secondary">{lp().htmlChipBadge}</Text>
                  </View>
                </If>
                <Icon name="chevron-right" size={12} class="tint-brand shrink-0" />
              </View>
            );
          }}
        </Each>
      </View>
    </If>
  );
}
